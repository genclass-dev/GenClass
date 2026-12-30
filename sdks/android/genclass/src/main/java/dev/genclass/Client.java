// The running client: what is recorded waits here, is written to a file, and is sent.
//
// Invariants:
// - Files and the network are used on `q`, a thread of our own. The app's threads only hand records over (`waiting`,
//   under its lock for a moment). Two exceptions: a crash is written by the thread that crashed, because no other one
//   will run again; and when the last run crashed within 10 seconds of its start, `start` waits up to 2 seconds for
//   that report to leave, because an app that crashes while it starts would otherwise never get to send it.
// - The handler that was there before ours is always called, whatever happens in ours.
// - Records are written to a file before they are sent and the file goes when the collector has them.

package dev.genclass;

import android.app.Application;
import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Debug;
import android.os.Process;
import android.os.StrictMode;
import android.util.Log;
import java.io.File;
import java.io.IOException;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class Client {
  static final String VERSION = "0.1.0";
  private static final Pattern KEY = Pattern.compile("gc_[A-Za-z0-9]{22}");
  private static final int ERRORS_MAX = 20, MANY = 500;

  static volatile Client shared;
  private static volatile boolean debug;

  final Application app;
  final GenClass.Options options;
  final boolean debuggable;
  final Run run = new Run();
  final Transport transport;
  private final File dir, runDir, early;
  private final ScheduledThreadPoolExecutor q;
  private final Thread.UncaughtExceptionHandler old, mine;
  private final Lifecycle lifecycle;
  private final Freezes freezes;
  private volatile String service;
  /** Folders of runs this very process began: `stop` and `start` can be called many times. */
  private static final Set<String> OURS = Collections.synchronizedSet(new HashSet<>());

  private static JSONObject clean(JSONObject values) throws JSONException {
    JSONObject o = new JSONObject();
    for (java.util.Iterator<String> i = values.keys(); i.hasNext(); ) {
      String k = i.next();
      Object v = values.get(k);
      o.put(Scrub.text(k, 60), Scrub.value(k, v));
    }
    return o;
  }

  /** Records not yet in a file. Guarded by itself. */
  private final class Waiting {
    JSONArray errors = new JSONArray(), spans = new JSONArray(), logs = new JSONArray(), sessions = new JSONArray();
    Map<String, JSONObject> metrics = new HashMap<>();

    /** Everything, as a body to send, and nothing is waiting any more; null when nothing was. */
    JSONObject take() throws JSONException {
      JSONObject b = head(run.release, run.environment);
      JSONArray said;
      Map<String, JSONObject> counted;
      synchronized (this) {
        if (errors.length() + spans.length() + logs.length() + sessions.length() + metrics.size() == 0) return null;
        if (errors.length() > 0) b.put("errors", errors);
        if (spans.length() > 0) b.put("spans", spans);
        if (sessions.length() > 0) b.put("sessions", sessions);
        said = logs;
        counted = metrics;
        errors = new JSONArray();
        spans = new JSONArray();
        logs = new JSONArray();
        sessions = new JSONArray();
        metrics = new HashMap<>();
      }
      // cleaned here, on no thread of the app's and with nothing locked: an app may count in the middle of its busiest work
      for (int i = 0; i < said.length(); i++) {
        JSONObject l = said.getJSONObject(i);
        l.put("body", Scrub.text(l.optString("body"), 1000));
        if (l.has("attrs")) l.put("attrs", clean(l.getJSONObject("attrs")));
      }
      for (JSONObject m : counted.values()) m.put("name", Scrub.text(m.optString("name"), 100)).put("tags", clean(m.getJSONObject("tags")));
      if (said.length() > 0) b.put("logs", said);
      if (!counted.isEmpty()) b.put("metrics", new JSONArray(counted.values()));
      return b;
    }

    synchronized void session(String status, long ts) throws JSONException {
      if (sessions.length() < 50) sessions.put(new JSONObject().put("sid", run.sid).put("status", status).put("ts", ts));
    }
  }

  private final Waiting waiting = new Waiting();
  private final Map<String, Long> failed = new HashMap<>();
  private final Object timer = new Object();
  private ScheduledFuture<?> next;
  private boolean visited;
  private long leftAt;

  // ---- starting and stopping

  static synchronized void start(Context context, String key, GenClass.Options options) {
    if (key == null || !KEY.matcher(key).matches()) {
      Log.w("GenClass", "no project key, so nothing is recorded. It starts with gc_ and is on genclass.dev under Get started.");
      return;
    }
    if (shared != null || context == null) return;
    long from = System.nanoTime(), work = Debug.threadCpuTimeNanos();
    // an app's own tests on a computer
    if ("robolectric".equals(Build.FINGERPRINT)) return;
    Context c = context.getApplicationContext();
    // a provider runs before the application has said who it is
    Application app = (Application) (c instanceof Application ? c : context instanceof Application ? context : null);
    if (app == null) return;
    debug = options.debug;
    Client client = new Client(app, key, options);
    shared = client;
    client.begin();
    client.say("started in " + (System.nanoTime() - from) / 1000 + " us, " + (Debug.threadCpuTimeNanos() - work) / 1000 + " us of it work");
  }

  static synchronized void stop() {
    Client c = shared;
    shared = null;
    if (c != null) c.end();
  }

  private Client(Application app, String key, GenClass.Options options) {
    this.app = app;
    this.options = options;
    debuggable = (app.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    // where Android's own rule is that nothing is copied to a backup or another phone
    StrictMode.ThreadPolicy was = StrictMode.allowThreadDiskWrites();
    try {
      dir = new File(app.getNoBackupFilesDir(), "dev.genclass/" + key.substring(key.length() - 8));
    } finally {
      StrictMode.setThreadPolicy(was);
    }
    early = new File(dir, "early");
    run.pid = Process.myPid();
    run.started = run.beat = System.currentTimeMillis();
    run.debugged = Debug.isDebuggerConnected();
    run.environment = options.environment != null ? options.environment : debuggable ? "development" : "production";
    run.os = "android " + Build.VERSION.RELEASE + ", " + Build.MANUFACTURER + " " + Build.MODEL;
    runDir = new File(dir, "runs/" + run.started + "-" + run.pid);
    OURS.add(runDir.getName());
    Frames.own = Frames.own(app.getPackageName());
    transport = new Transport(options.endpoint, key, new File(dir, "queue"));
    // not a HandlerThread: the app would wait for that one to be up, which takes long on a busy phone
    q = new ScheduledThreadPoolExecutor(1, work -> {
      Thread t = new Thread(() -> {
        Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND);
        work.run();
      }, "GenClass");
      t.setDaemon(true);
      return t;
    }, new ThreadPoolExecutor.DiscardPolicy());
    q.setExecuteExistingDelayedTasksAfterShutdownPolicy(false);
    q.setRemoveOnCancelPolicy(true);
    old = Thread.getDefaultUncaughtExceptionHandler();
    mine = this::uncaught;
    lifecycle = new Lifecycle(this);
    freezes = options.freezeSeconds > 0 ? new Freezes(this, options.freezeSeconds, new File(runDir, "freeze")) : null;
  }

  private void begin() {
    if (options.crashes) Thread.setDefaultUncaughtExceptionHandler(mine);
    lifecycle.install();
    boolean hurry;
    StrictMode.ThreadPolicy was = StrictMode.allowThreadDiskReads();
    try {
      hurry = early.exists();
    } finally {
      StrictMode.setThreadPolicy(was);
    }
    CountDownLatch sent = new CountDownLatch(1);
    q.execute(() -> {
      try {
        early.delete();
        name();
        try {
          if (!runDir.isDirectory() && !runDir.mkdirs()) throw new IOException("no folder for this run");
          run.open(new File(runDir, "run"));
        } catch (Exception e) {
          lost("this run's file", e);
        }
        if (hurry) transport.send(true);
        sent.countDown();
        Frames.findBuild(app.getApplicationInfo().sourceDir);
        run.build = Frames.build == null ? "" : Frames.build;
        run.save();
        collectEnded(false);
        flush();
      } catch (Throwable t) {
        lost("start", t);
      } finally {
        sent.countDown();
      }
    });
    if (hurry) {
      try {
        sent.await(2, TimeUnit.SECONDS);
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
      }
    }
  }

  private void end() {
    if (Thread.getDefaultUncaughtExceptionHandler() == mine) Thread.setDefaultUncaughtExceptionHandler(old);
    lifecycle.uninstall();
    if (freezes != null) freezes.stop();
    q.execute(() -> {
      run.ended = true;
      run.save();
      flush();
      run.close();
      delete(runDir);
      q.shutdown();
    });
  }

  /** What this app and version are called. Asks the system, so not on the app's threads unless it is crashing. */
  private synchronized void name() {
    if (service != null) return;
    String name = app.getPackageName(), version = "0";
    try {
      // the name in the app's own default language, so that one version has one name everywhere
      ApplicationInfo i = app.getApplicationInfo();
      Configuration plain = new Configuration(app.getResources().getConfiguration());
      plain.setLocale(Locale.ROOT);
      String label = i.labelRes != 0 ? app.createConfigurationContext(plain).getString(i.labelRes) : i.nonLocalizedLabel != null ? i.nonLocalizedLabel.toString() : "";
      if (!label.trim().isEmpty()) name = label.trim();
      PackageInfo p = app.getPackageManager().getPackageInfo(app.getPackageName(), 0);
      long code = Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode;
      version = p.versionName + "+" + code;
    } catch (Exception e) {
      lost("name", e);
    }
    // the same product can be an app for the iPhone too, with the same name and version
    run.release = options.release != null ? options.release : name + " Android@" + version;
    run.save();
    service = options.service != null ? options.service : name;
  }

  static void say(String s) {
    if (debug) Log.i("GenClass", s);
  }

  /** Something of ours went wrong. The app never hears of it. */
  static void lost(String where, Throwable t) {
    if (debug) Log.w("GenClass", where + " failed", t);
  }

  static void delete(File f) {
    File[] in = f.listFiles();
    if (in != null) for (File x : in) delete(x);
    f.delete();
  }

  // ---- a crash

  /** Not null from the first uncaught exception on: a crash that comes with it waits here until that one is written. */
  private CountDownLatch crashing;
  /** Let go of when the app crashes, so that a crash for want of memory can still be written down. */
  private volatile byte[] spare = new byte[128 * 1024];

  private void uncaught(Thread thread, Throwable e) {
    boolean first = false;
    try {
      if (shared == this) first = crash(thread, e);
    } catch (Throwable t) {
      lost("crash", t);
    } finally {
      if (old != null) old.uncaughtException(thread, e);
      else {
        Process.killProcess(Process.myPid());
        System.exit(10);
      }
    }
    if (first) survived();
  }

  /** The app's own handler let it live: the next crash is a crash again. */
  private synchronized void survived() {
    crashing = null;
    spare = new byte[128 * 1024];
    run.crashed = run.ended = false;
    run.save();
  }

  /** Whether this is the one that was written down, or tried to be. */
  private boolean crash(Thread thread, Throwable e) throws InterruptedException {
    CountDownLatch other, written = new CountDownLatch(1);
    synchronized (this) {
      other = crashing;
      if (other == null) crashing = written;
    }
    if (other != null) {
      // it has nothing to add, but what comes after us ends the process: not before the first one is written
      other.await(2, TimeUnit.SECONDS);
      return false;
    }
    spare = null;
    StrictMode.ThreadPolicy was = StrictMode.allowThreadDiskWrites();
    try {
      name();
      // known by now, but for a crash right at the start of an app whose rules hide it from its frames
      Frames.findBuild(app.getApplicationInfo().sourceDir);
      long ts = System.currentTimeMillis();
      JSONObject x = describe(e).put("level", "fatal").put("handled", false).put("ts", ts).put("first", true);
      place(x);
      // by itself, before anything else: what else waits may be too much for the memory there is, or for one report
      JSONObject alone = head(run.release, run.environment).put("errors", new JSONArray().put(x));
      if (run.visit) alone.put("sessions", new JSONArray().put(new JSONObject().put("sid", run.sid).put("status", "crashed").put("ts", ts)));
      transport.keep(alone, true);
      run.crashed = run.ended = true;
      run.save();
      if (ts - run.started < 10_000) early.createNewFile();
      JSONObject b = waiting.take();
      if (b != null) transport.keep(b);
    } catch (Throwable t) {
      lost("crash", t);
    } finally {
      written.countDown();
      StrictMode.setThreadPolicy(was);
    }
    return true;
  }

  // ---- runs that are over

  private void collectEnded(boolean again) throws Exception {
    File[] all = new File(dir, "runs").listFiles();
    if (all == null) return;
    java.util.Arrays.sort(all, (a, b) -> b.getName().compareTo(a.getName()));
    boolean later = false;
    int n = 0;
    for (File d : all) {
      // `<when it began>-<its process>`, and the process that is reading it, if one is
      String[] is = d.getName().split("\\.");
      if (OURS.contains(is[0])) continue;
      try {
        if (Run.alive(Integer.parseInt(is[0].substring(is[0].indexOf('-') + 1))) || (is.length > 1 && Run.alive(Integer.parseInt(is[1])))) continue;
        File mine = new File(d.getParentFile(), is[0] + "." + Process.myPid());
        if (!d.equals(mine) && !d.renameTo(mine)) continue;
        d = mine;
        Run r = n++ < 10 ? Run.read(new File(d, "run")) : null;
        if (r != null && !r.crashed && ended(r, d, again)) {
          later = true;
          continue;
        }
      } catch (Transport.Full e) {
        // no room to write it down: it stays as it is, for the next start
        lost("a run that is over", e);
        continue;
      } catch (Throwable t) {
        // one that cannot be read must not stand before the others for ever
        lost("a run that is over", t);
      }
      delete(d);
    }
    if (later) {
      q.schedule(() -> {
        try {
          collectEnded(true);
          flush();
        } catch (Throwable t) {
          lost("runs", t);
        }
      }, 4, TimeUnit.SECONDS);
    }
  }

  /** Reports how a run ended. True when Android has yet to say, which it does a moment later. */
  private boolean ended(Run r, File d, boolean again) throws Exception {
    Exits.End how = Exits.of(this, r, new File(d, "freeze"));
    if (how.wait && !again) return true;
    // a push message or a job that failed is an error, but nobody had opened the app
    if (!r.visit) how.status = null;
    JSONObject b = head(r.release, r.environment);
    if (how.error != null) b.put("errors", new JSONArray().put(how.error));
    if (how.status != null) b.put("sessions", new JSONArray().put(new JSONObject().put("sid", r.sid).put("status", how.status).put("ts", how.ts)));
    if (how.error != null || how.status != null) transport.keep(b, how.error != null);
    if (how.error != null) say("the last run ended with: " + how.error.optString("type") + ", " + how.error.optString("message"));
    return false;
  }

  // ---- what is recorded

  private final Map<String, long[]> told = new HashMap<>();

  /** The same error for the eleventh time this minute, or more than can wait: looked at no further. */
  private boolean enough(Throwable e) {
    synchronized (waiting) {
      if (waiting.errors.length() >= ERRORS_MAX) return true;
    }
    StackTraceElement[] s = e.getStackTrace();
    String kind = e.getClass().getName() + (s.length > 0 ? s[0] : "");
    long minute = System.nanoTime() / 60_000_000_000L;
    synchronized (told) {
      long[] n = told.get(kind);
      if (n == null || n[0] != minute) {
        if (told.size() > 200) told.clear();
        told.put(kind, n = new long[] {minute, 0});
      }
      return ++n[1] > 10;
    }
  }

  JSONObject head(String release, String environment) throws JSONException {
    return new JSONObject()
        .put("schema", "genclass-ingest/1").put("source", "other").put("sdk", "genclass-android/" + VERSION).put("platform", "android")
        .put("service", service == null ? app.getPackageName() : service).put("release", release).put("environment", environment);
  }

  void crumb(String kind, String label, int status, long ms) {
    run.crumb(kind, Scrub.text(label, 110), status, ms, System.currentTimeMillis());
  }

  void screen(String name) {
    String n = Scrub.text(name, 60);
    if (n.isEmpty() || n.equals(run.screen)) return;
    run.screen = n;
    run.save();
    crumb("nav", n, 0, -1);
  }

  /** Where the app was: the screen, the steps before, the measurement it was inside of. */
  void place(JSONObject e) throws JSONException {
    long ts = e.optLong("ts", System.currentTimeMillis());
    if (!run.screen.isEmpty()) e.put("route", run.screen);
    JSONArray c = run.crumbs(ts);
    if (c.length() > 0) e.put("crumbs", c);
    Timing t = Timing.now();
    if (t != null && !e.has("traceId")) e.put("traceId", t.traceId).put("spanId", t.spanId);
  }

  private static final Pattern NOTHING = Pattern.compile(".*'java\\.lang\\.Class java\\.lang\\.Object\\.getClass\\(\\)' on a null object reference.*");

  /** An error's name, words and stack. Of an error Android or Java only wrapped, the one inside. */
  static JSONObject describe(Throwable e) throws JSONException {
    Map<Throwable, Boolean> seen = new IdentityHashMap<>();
    while (e.getCause() != null && seen.put(e, true) == null) {
      StackTraceElement[] s = e.getStackTrace();
      if (s.length > 0 && !Frames.system(s[0].getClassName())) break;
      e = e.getCause();
    }
    String cls = e.getClass().getName(), said = e.getMessage();
    // a renamed class is named in full, for the collector to give it its own name back
    String type = Frames.RENAMED && !Frames.system(cls) ? cls : cls.substring(Math.max(cls.lastIndexOf('.'), cls.lastIndexOf('$')) + 1);
    String message = said == null ? "" : said;
    // what a missing value looks like: Kotlin's `!!` says nothing, and R8 turns its checks into a call on nothing
    if (e instanceof NullPointerException && (message.isEmpty() || NOTHING.matcher(message).matches())) message = "A value was null where the code needs one";
    if (e instanceof StackOverflowError) message = "A function kept calling itself until the memory for calls ran out";
    JSONObject o = new JSONObject().put("type", type.isEmpty() ? "Error" : Scrub.text(type, 100));
    if (!message.isEmpty()) o.put("message", Scrub.message(message));
    Frames.put(o, e.getStackTrace());
    return o;
  }

  void report(Throwable error, GenClass.Level level) throws JSONException {
    if (enough(error)) return;
    JSONObject e = describe(error).put("level", level.word).put("handled", true).put("ts", System.currentTimeMillis());
    place(e);
    add(e);
    crumb("error", e.optString("type"), 0, -1);
  }

  /** Queues an error that has everything but its session. */
  void add(JSONObject e) throws JSONException {
    synchronized (waiting) {
      if (waiting.errors.length() >= ERRORS_MAX) return;
      if (!run.errored) {
        run.errored = true;
        run.save();
        e.put("first", true);
        if (run.visit) waiting.session("errored", e.optLong("ts"));
      }
      waiting.errors.put(e);
    }
    flushWithin(1000);
  }

  void log(String message, GenClass.Level level, Map<String, ?> values) throws JSONException {
    synchronized (waiting) {
      if (waiting.logs.length() >= MANY) return;
    }
    JSONObject o = new JSONObject().put("ts", System.currentTimeMillis()).put("level", level.word).put("body", Scrub.cut(message, 2000));
    if (values != null && !values.isEmpty()) {
      JSONObject a = new JSONObject();
      for (Map.Entry<String, ?> v : values.entrySet()) {
        if (a.length() >= 16) break;
        Object x = v.getValue();
        boolean plain = x instanceof Boolean || x instanceof Integer || x instanceof Long || (x instanceof Number && !Double.isNaN(((Number) x).doubleValue()) && !Double.isInfinite(((Number) x).doubleValue()));
        a.put(String.valueOf(v.getKey()), plain ? x : Scrub.cut(String.valueOf(x), 2000));
      }
      o.put("attrs", a);
    }
    Timing t = Timing.now();
    if (t != null) o.put("traceId", t.traceId).put("spanId", t.spanId);
    if (level.compareTo(GenClass.Level.WARNING) >= 0) crumb("log", message, 0, -1);
    synchronized (waiting) {
      if (waiting.logs.length() < MANY) waiting.logs.put(o);
    }
    flushWithin(30_000);
  }

  void metric(String name, String type, double value, String unit, Map<String, String> tags) throws JSONException {
    if (Double.isNaN(value) || Double.isInfinite(value)) return;
    Map<String, String> sorted = tags == null ? new TreeMap<>() : new TreeMap<>(tags);
    String key = type + " " + name + " " + unit + " " + sorted;
    synchronized (waiting) {
      JSONObject m = waiting.metrics.get(key);
      if (m == null) {
        if (waiting.metrics.size() >= MANY) return;
        m = new JSONObject().put("name", name).put("type", type).put("value", 0).put("tags", new JSONObject(sorted));
        if (unit != null) m.put("unit", unit);
        waiting.metrics.put(key, m);
      }
      m.put("value", type.equals("counter") ? m.optDouble("value") + value : value).put("ts", System.currentTimeMillis());
    }
    flushWithin(30_000);
  }

  void span(Timing t, boolean ok, String kind, String op, JSONObject attrs, JSONObject link, long start, double ms) throws JSONException {
    if (!t.sampled) return;
    JSONObject o = new JSONObject()
        .put("traceId", t.traceId).put("spanId", t.spanId).put("name", Scrub.text(t.name, 100)).put("kind", kind).put("op", op)
        .put("start", start).put("ms", Math.max(0, ms)).put("status", ok ? "ok" : "error").put("service", service == null ? app.getPackageName() : service);
    if (t.parentId != null) o.put("parentId", t.parentId);
    if (attrs != null) o.put("attrs", attrs);
    if (link != null) o.put("link", link);
    synchronized (waiting) {
      if (waiting.spans.length() < MANY) waiting.spans.put(o);
    }
    flushWithin(30_000);
  }

  private static final Pattern SERVER = Pattern.compile("traceparent;\\s*desc=\"?00-([0-9a-f]{32})-([0-9a-f]{16})-");

  /** A request that is over. `timing`: the answer's Server-Timing, where a server with GenClass names its own trace. */
  void request(String method, String host, String path, int status, long ms, String timing) throws JSONException {
    String route = Scrub.route(path), what = Scrub.cut(method.toUpperCase(Locale.ROOT), 10) + " " + route;
    crumb("request", what, status, ms);
    Matcher m = timing == null ? null : SERVER.matcher(timing);
    JSONObject server = m != null && m.find() ? new JSONObject().put("traceId", m.group(1)).put("spanId", m.group(2)) : null;
    Timing t = new Timing(null, what) ;
    if (sampled(t)) {
      JSONObject a = new JSONObject().put("method", method).put("route", route).put("host", Scrub.host(host));
      if (status > 0) a.put("status", status);
      span(t, status > 0 && status < 500, "client", "http", a, server, System.currentTimeMillis() - ms, ms);
    }
    if (status < 500) return;
    long now = System.currentTimeMillis();
    synchronized (failed) {
      // one a minute for each kind of request
      Long last = failed.get(what);
      if (last != null && now - last < 60_000) return;
      if (failed.size() > 200) failed.clear();
      failed.put(what, now);
    }
    JSONObject e = new JSONObject()
        .put("type", "RequestFailed").put("message", what + " answered " + status).put("level", "error").put("handled", true).put("ts", now)
        .put("fingerprint", new JSONArray().put("RequestFailed").put(what).put(Scrub.host(host)))
        // the place it failed is the request itself
        .put("frames", new JSONArray().put(new JSONObject().put("fn", what).put("app", true)));
    // the server's own error is in this trace, when it runs GenClass too: the two are shown as one story
    if (server != null) e.put("traceId", server.getString("traceId")).put("spanId", server.getString("spanId"));
    place(e);
    add(e);
  }

  private boolean sampled(Timing t) {
    return t.sampled || (t.parentId == null && t.chosen(options.sampleRate));
  }

  // ---- the app comes and goes (on its main thread)

  /** Its process was started for a screen: an end before that one is there is a visit's too. */
  void opening() {
    run.visit = true;
  }

  void active() {
    run.active = run.visit = true;
    run.beat = System.currentTimeMillis();
    run.save();
    if (freezes != null) freezes.set(true);
    q.execute(() -> {
      try {
        // a start for a push message or a job in the background is no visit
        if (!visited) waiting.session(run.errored ? "errored" : "ok", run.started);
        visited = true;
        // back after half an hour is a new session
        if (leftAt > 0 && System.currentTimeMillis() - leftAt > 30 * 60_000) {
          synchronized (waiting) {
            run.sid = Timing.hex(16);
            run.errored = false;
            run.save();
            waiting.session("ok", System.currentTimeMillis());
          }
        }
        leftAt = 0;
        transport.opened();
        flushWithin(1000);
      } catch (Throwable t) {
        lost("active", t);
      }
    });
  }

  void background() {
    run.active = false;
    run.beat = System.currentTimeMillis();
    run.save();
    if (freezes != null) freezes.set(false);
    // the process may be stopped any moment from here: what waits goes now
    q.execute(() -> {
      leftAt = System.currentTimeMillis();
      flush();
    });
  }

  void lowMemory() {
    run.memory = System.currentTimeMillis();
    run.save();
    crumb("other", "memory warning", 0, -1);
  }

  /** From the start of the process to the first screen, once, when the person opened the app. */
  void opened(long started, long ms) throws JSONException {
    Timing t = new Timing(null, "Opening the app");
    t.chosen(1);
    span(t, true, "internal", "app.start", null, null, started, ms);
  }

  // ---- sending (on q)

  private void flushWithin(long ms) {
    // held for a moment only: the app's threads come here
    synchronized (timer) {
      if (next != null && !next.isDone()) {
        if (next.getDelay(TimeUnit.MILLISECONDS) <= ms) return;
        next.cancel(false);
      }
      next = q.schedule(this::flush, ms, TimeUnit.MILLISECONDS);
    }
  }

  /** What could not be written down for want of room. On q. */
  private JSONObject unkept;

  private void flush() {
    synchronized (timer) {
      if (next != null) next.cancel(false);
      next = null;
    }
    try {
      name();
      if (unkept == null) unkept = waiting.take();
      if (unkept != null) transport.keep(unkept);
      unkept = null;
    } catch (Throwable t) {
      // no room for one more: what is there already still goes, and makes some
      lost("keep", t);
    }
    try {
      long again = transport.send();
      if (unkept != null) {
        // never written down, so it goes from memory; not again and again when there is no network either
        if (again == 0) again = transport.send(unkept);
        if (again == 0) unkept = null;
      }
      // while nobody uses the app, what could not be sent waits in its file: trying costs the phone's battery
      if (again > 0 && run.active) flushWithin(Math.max(1000, again));
    } catch (Throwable t) {
      lost("send", t);
    }
  }
}

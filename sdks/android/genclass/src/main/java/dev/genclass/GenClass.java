// GenClass for Android: what an app calls. One line in the manifest starts it; everything else is optional.
//
// Invariants:
// - It never changes what the app does and never throws into it. A request, an answer or a screen is looked at, never
//   held, changed or added to. A crash stays the crash it was: the handler that was there before is called after ours.
// - Without a valid project key it does nothing at all: no handler, no thread, no file.
// - Nothing is sent but what docs/platform/PROTOCOL.md lists, cut down on the device first (Scrub.java): no text from
//   a screen, no typed text, no header, no body, no address, no user.

package dev.genclass;

import android.content.Context;
import android.util.Log;
import java.util.Map;
import java.util.concurrent.Callable;

/** Crashes, freezes, failed requests and caught errors of this app, in your GenClass project. */
public final class GenClass {
  private GenClass() {}

  /** How serious a report or a log line is. */
  public enum Level {
    DEBUG, INFO, WARNING, ERROR, FATAL;

    final String word = name().toLowerCase(java.util.Locale.ROOT);
  }

  /** Every option has a default that is right for most apps. */
  public static final class Options {
    /** Started by the manifest's key, which is before any screen. */
    boolean manifest;
    /** Where reports go. */
    public String endpoint = "https://genclass.dev/api";
    /** The version, as {@code name@version+build}. From the app's manifest when null. */
    public String release;
    /** {@code production} or {@code development}, told from how the app was built when null. */
    public String environment;
    /** What this part of your product is called. The app's own name when null. */
    public String service;
    /** Crashes, with the reason and the line. */
    public boolean crashes = true;
    /** Moments when the screen froze for longer than this many seconds; 0 turns it off. */
    public double freezeSeconds = 2;
    /** Which activities were shown, as names from your code. */
    public boolean screens = true;
    /** The share of requests and measurements sent for the Speed view, 0 to 1. */
    public double sampleRate = 0.2;
    /** Says in Logcat what is sent and what went wrong. */
    public boolean debug;
  }

  /**
   * Starts GenClass from code. Not needed when the manifest names the project key:
   *
   * <pre>{@code <meta-data android:name="dev.genclass.key" android:value="gc_..." />}</pre>
   */
  public static void start(Context context, String key) {
    start(context, key, new Options());
  }

  /** Starts GenClass from code, with options. Call it once, first thing in {@code Application.onCreate}. */
  public static void start(Context context, String key, Options options) {
    try {
      Client.start(context, key, options == null ? new Options() : options);
    } catch (Throwable t) {
      Client.lost("start", t);
    }
  }

  /** Stops recording and sending until {@code start} is called again. */
  public static void stop() {
    try {
      Client.stop();
    } catch (Throwable t) {
      Client.lost("stop", t);
    }
  }

  /** Reports an error your code caught. */
  public static void report(Throwable error) {
    report(error, Level.ERROR);
  }

  public static void report(Throwable error, Level level) {
    Client c = Client.shared;
    if (c == null || error == null) return;
    try {
      c.report(error, level == null ? Level.ERROR : level);
    } catch (Throwable t) {
      Client.lost("report", t);
    }
  }

  /** Writes one line to the Logs view. */
  public static void log(String message) {
    log(message, Level.INFO, null);
  }

  public static void log(String message, Level level) {
    log(message, level, null);
  }

  /** Writes one line to the Logs view, with up to 16 short values. */
  public static void log(String message, Level level, Map<String, ?> values) {
    Client c = Client.shared;
    if (c == null || message == null) return;
    try {
      c.log(message, level == null ? Level.INFO : level, values);
    } catch (Throwable t) {
      Client.lost("log", t);
    }
  }

  /** Names the screen the person is on. Activities name themselves; in Compose, call this for each screen. */
  public static void screen(String name) {
    Client c = Client.shared;
    if (c == null || name == null) return;
    try {
      c.screen(name);
    } catch (Throwable t) {
      Client.lost("screen", t);
    }
  }

  /** Adds 1 to a number you want to follow, such as orders placed. */
  public static void count(String name) {
    count(name, 1, null);
  }

  public static void count(String name, double by) {
    count(name, by, null);
  }

  public static void count(String name, double by, Map<String, String> tags) {
    metric(name, "counter", by, null, tags);
  }

  /** Records a value as it is now, such as the length of a queue. */
  public static void gauge(String name, double value) {
    gauge(name, value, null, null);
  }

  public static void gauge(String name, double value, String unit, Map<String, String> tags) {
    metric(name, "gauge", value, unit, tags);
  }

  private static void metric(String name, String type, double value, String unit, Map<String, String> tags) {
    Client c = Client.shared;
    if (c == null || name == null) return;
    try {
      c.metric(name, type, value, unit, tags);
    } catch (Throwable t) {
      Client.lost("metric", t);
    }
  }

  /** Times a piece of work for the Speed view. An error it throws passes through unchanged. */
  public static <T> T measure(String name, Callable<T> work) throws Exception {
    Timing t = begin(name);
    try {
      return work.call();
    } catch (Throwable e) {
      t.failed();
      throw e;
    } finally {
      t.close();
    }
  }

  /**
   * Starts timing a piece of work that does not fit in {@link #measure}, such as one that suspends. In Kotlin:
   *
   * <pre>{@code
   * val t = GenClass.begin("Find a time")
   * try { clinic.times() } catch (e: Throwable) { t.failed(); throw e } finally { t.close() }
   * }</pre>
   */
  public static Timing begin(String name) {
    return new Timing(Client.shared, name == null ? "" : name);
  }

  /**
   * Records a request made with something other than OkHttp, when it is over. {@code status} is 0 when no answer came.
   * For OkHttp, add {@link GenClassRequests} to the client instead.
   */
  public static void request(String method, String url, int status, long ms) {
    Client c = Client.shared;
    if (c == null || method == null || url == null) return;
    try {
      java.net.URI u = java.net.URI.create(url);
      c.request(method, u.getHost(), u.getRawPath(), status, ms, null);
    } catch (Throwable t) {
      Client.lost("request", t);
    }
  }

  /** Crashes the app, to see a crash arrive. Does nothing in a release build, or before GenClass has started. */
  public static void testCrash() {
    testCrash(false);
  }

  /** The same, also in a release build when {@code inRelease} is true: to see that its names were sent. */
  public static void testCrash(boolean inRelease) {
    Client c = Client.shared;
    if (c == null) {
      Log.w("GenClass", "no test crash: GenClass has not started");
      return;
    }
    if (!c.debuggable && !inRelease) {
      Log.w("GenClass", "no test crash in a release build: call testCrash(true) if you mean it");
      return;
    }
    throw new IllegalStateException("A test crash from GenClass.testCrash()");
  }
}

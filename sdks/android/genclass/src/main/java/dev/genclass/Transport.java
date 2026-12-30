// Files waiting to be sent, and sending them, one at a time, on the client's own thread.
//
// 2xx and any refusal but 408 and 429 end a file: a body the collector does not take will not be taken later. 429, 5xx
// and no answer leave it for the next time, later each time, and not before the time the collector named, an hour at
// most. A file older than 7 days goes unsent, and so do the oldest past 40, those that say how a run ended last of all.

package dev.genclass;

import android.os.Process;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.GZIPOutputStream;
import org.json.JSONObject;

final class Transport {
  private static final int FILES_MAX = 40, BYTES_MAX = 1_000_000;
  private static final long AGE_MAX = 7 * 86_400_000L;
  private static final String END = "-end.gz";
  private static final AtomicInteger seq = new AtomicInteger();

  private final String url, key;
  private final File dir;
  /** When to try again, on a clock that nobody sets; how often it failed in a row; nobody answered at all. */
  private long notBefore = now();
  private int failures;
  private boolean unreachable;

  Transport(String endpoint, String key, File dir) {
    url = endpoint.replaceAll("/+$", "") + "/v1/ingest";
    this.key = key;
    this.dir = dir;
  }

  /** Writes a body to its file: called before anything is sent, so what is in it is not lost with the process. */
  void keep(JSONObject body) throws IOException {
    keep(body, false);
  }

  /** A report could not be written down: most likely the phone is full. */
  static final class Full extends IOException {
    Full(String s, Throwable t) {
      super(s, t);
    }
  }

  private static byte[] pack(JSONObject body) throws IOException {
    ByteArrayOutputStream b = new ByteArrayOutputStream(8192);
    try (OutputStream z = new GZIPOutputStream(b)) {
      z.write(body.toString().getBytes(StandardCharsets.UTF_8));
    }
    return b.toByteArray();
  }

  /** `end`: how a run ended is in it. It is sent before anything else, and kept when others have to go. */
  void keep(JSONObject body, boolean end) throws IOException {
    byte[] b = pack(body);
    if (b.length > BYTES_MAX) return;
    if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) throw new Full("no folder for reports", null);
    String name = String.format(Locale.ROOT, "%013d-%04d-%s", System.currentTimeMillis(), seq.incrementAndGet() % 10_000, Timing.hex(3));
    File part = new File(dir, name + ".part");
    try (FileOutputStream f = new FileOutputStream(part)) {
      f.write(b);
    } catch (IOException e) {
      part.delete();
      throw new Full("a report could not be written", e);
    }
    if (!part.renameTo(new File(dir, name + (end ? END : ".gz")))) {
      part.delete();
      throw new Full("a report could not be named", null);
    }
  }

  /**
   * What is waiting, without what is too old or too many: how runs ended first, then the oldest. A file another process
   * of the app is sending has that process's number at its end.
   */
  private List<File> files() {
    File[] all = dir.listFiles();
    if (all == null) return new ArrayList<>();
    Arrays.sort(all);
    List<File> keep = new ArrayList<>();
    long now = System.currentTimeMillis();
    for (File f : all) {
      long ts;
      try {
        ts = Long.parseLong(f.getName().substring(0, 13));
      } catch (RuntimeException e) {
        ts = 0;
      }
      Matcher m = TAKEN.matcher(f.getName());
      boolean taken = m.find();
      if (taken && now - ts <= AGE_MAX) {
        if (SENDING.contains(f.getName()) || Run.alive(Integer.parseInt(m.group(1)))) continue;
        // whoever took it is gone, and may not have sent it
        File free = new File(dir, f.getName().substring(0, m.start()));
        if (f.renameTo(free)) f = free;
      }
      boolean whole = f.getName().endsWith(".gz");
      if (now - ts > (whole || taken ? AGE_MAX : 60_000)) f.delete();
      else if (whole) keep.add(f);
    }
    Collections.sort(keep, (a, b) -> {
      int last = Boolean.compare(b.getName().endsWith(END), a.getName().endsWith(END));
      return last != 0 ? last : a.getName().compareTo(b.getName());
    });
    int ends = 0;
    for (File f : keep) if (f.getName().endsWith(END)) ends++;
    while (keep.size() > FILES_MAX) keep.remove(ends < keep.size() ? ends : 0).delete();
    return keep;
  }

  private static final Pattern TAKEN = Pattern.compile("\\.(\\d{1,9})$");
  /** What this process is sending: after `stop` and `start` there are two of us for a moment. */
  private static final Set<String> SENDING = Collections.synchronizedSet(new HashSet<>());

  private static long now() {
    return System.nanoTime() / 1_000_000;
  }

  /** The app was opened: a phone that had no network may have one now. What a server asked for still holds. */
  void opened() {
    if (unreachable) notBefore = now();
  }

  long send() {
    return send(false);
  }

  /**
   * Sends every file there is, or only those that say how a run `ended`. Returns how long to wait before the next try, 0
   * when nothing is left.
   */
  long send(boolean ended) {
    List<File> all = files();
    if (now() < notBefore) return all.isEmpty() ? 0 : notBefore - now();
    for (File free : all) {
      if (ended && !free.getName().endsWith(END)) break;
      File f = new File(free.getPath() + "." + Process.myPid());
      if (!SENDING.add(f.getName())) continue;
      try {
        if (!free.renameTo(f)) continue;
        long wait = post(read(f));
        if (wait > 0) {
          f.renameTo(free);
          return wait;
        }
        f.delete();
      } catch (IOException e) {
        // gone, or not to be read: the next ones are not
        f.renameTo(free);
        Client.say("not read: " + e);
      } finally {
        SENDING.remove(f.getName());
      }
    }
    return 0;
  }

  /** Sends one that is in no file. Returns how long to wait before the next try, 0 when it is done with. */
  long send(JSONObject body) throws IOException {
    return now() < notBefore ? notBefore - now() : post(pack(body));
  }

  /** One request. Returns 0 when the server took it or never will, else how long to wait before the next try. */
  private long post(byte[] body) {
    int status = 0;
    // half a minute, then twice as long each time, up to an hour
    long wait = 30L << Math.min(failures, 7);
    try {
      // apps can ask Android to complain about traffic nobody claims
      android.net.TrafficStats.setThreadStatsTag(0x6763);
      HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
      try {
        c.setConnectTimeout(10_000);
        c.setReadTimeout(15_000);
        c.setUseCaches(false);
        c.setInstanceFollowRedirects(false);
        c.setRequestMethod("POST");
        c.setDoOutput(true);
        c.setFixedLengthStreamingMode(body.length);
        c.setRequestProperty("content-type", "application/json");
        c.setRequestProperty("content-encoding", "gzip");
        c.setRequestProperty("authorization", "Bearer " + key);
        try (OutputStream o = c.getOutputStream()) {
          o.write(body);
        }
        status = c.getResponseCode();
        String after = c.getHeaderField("retry-after");
        if (after != null && after.matches("\\d{1,6}")) wait = Math.max(wait, Long.parseLong(after));
        // read to its end and closed: the connection is used again for the next file, and nothing is left open
        try (InputStream in = status < 400 ? c.getInputStream() : c.getErrorStream()) {
          if (in != null) read(in, 65_536);
        }
      } catch (IOException e) {
        c.disconnect();
        if (status == 0) throw e;
      } finally {
        android.net.TrafficStats.clearThreadStatsTag();
      }
      Client.say("sent " + body.length + " bytes, answered " + status);
    } catch (Exception e) {
      Client.say("not sent, will try again: " + e);
    }
    if ((status >= 200 && status < 300) || (status >= 400 && status < 500 && status != 429 && status != 408)) {
      failures = 0;
      return 0;
    }
    failures++;
    unreachable = status == 0;
    // not every phone at the same moment
    wait = Math.min(Math.max(wait, 5), 3600) * 1000 + Timing.chance.nextInt(5000);
    notBefore = now() + wait;
    return wait;
  }

  static byte[] read(File f) throws IOException {
    try (InputStream in = new FileInputStream(f)) {
      return read(in, BYTES_MAX * 2);
    }
  }

  /** What a stream holds, at most `max` bytes of it. */
  static byte[] read(InputStream in, int max) throws IOException {
    ByteArrayOutputStream b = new ByteArrayOutputStream(8192);
    byte[] part = new byte[8192];
    for (int n; b.size() < max && (n = in.read(part)) > 0; ) b.write(part, 0, n);
    return b.toByteArray();
  }
}

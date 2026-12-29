// Files waiting to be sent, and sending them, one at a time, on the client's own thread.
//
// 2xx and any refusal but 408 and 429 end a file: a body the collector does not take will not be taken later. 429, 5xx
// and no answer leave it for the next time, and nothing is tried again before the time the collector named. A file older
// than 7 days, or past the newest 40, goes unsent.

package dev.genclass;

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
import java.util.List;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.GZIPOutputStream;
import org.json.JSONObject;

final class Transport {
  private static final int FILES_MAX = 40, BYTES_MAX = 1_000_000;
  private static final long AGE_MAX = 7 * 86_400_000L;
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
    ByteArrayOutputStream b = new ByteArrayOutputStream(8192);
    try (OutputStream z = new GZIPOutputStream(b)) {
      z.write(body.toString().getBytes(StandardCharsets.UTF_8));
    }
    if (b.size() > BYTES_MAX) return;
    if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) throw new IOException("no folder for reports");
    String name = String.format(Locale.ROOT, "%013d-%04d-%s", System.currentTimeMillis(), seq.incrementAndGet() % 10_000, Timing.hex(3));
    File part = new File(dir, name + ".part");
    try (FileOutputStream f = new FileOutputStream(part)) {
      b.writeTo(f);
    }
    if (!part.renameTo(new File(dir, name + ".gz"))) throw new IOException("a report could not be named");
  }

  /** What is waiting, the oldest first, without what is too old or too many. */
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
      boolean whole = f.getName().endsWith(".gz");
      if (now - ts > (whole ? AGE_MAX : 60_000)) f.delete();
      else if (whole) keep.add(f);
    }
    while (keep.size() > FILES_MAX) keep.remove(0).delete();
    return keep;
  }

  private static long now() {
    return System.nanoTime() / 1_000_000;
  }

  /** The app was opened: a phone that had no network may have one now. What a server asked for still holds. */
  void opened() {
    if (unreachable) notBefore = now();
  }

  /** Sends every file there is. Returns how long to wait before the next try, 0 when nothing is left. */
  long send() {
    if (now() < notBefore) return files().isEmpty() ? 0 : notBefore - now();
    for (File f : files()) {
      int status = 0;
      // half a minute, then twice as long each time, up to an hour
      long wait = 30L << Math.min(failures, 7);
      try {
        byte[] body = read(f);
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
          if (after != null && after.matches("\\d{1,6}")) wait = Long.parseLong(after);
        } finally {
          c.disconnect();
          android.net.TrafficStats.clearThreadStatsTag();
        }
        Client.say("sent " + body.length + " bytes, answered " + status);
      } catch (Exception e) {
        Client.say("not sent, will try again: " + e);
      }
      if ((status >= 200 && status < 300) || (status >= 400 && status < 500 && status != 429 && status != 408)) {
        f.delete();
        failures = 0;
      } else {
        failures++;
        unreachable = status == 0;
        wait = Math.min(Math.max(wait, 5), 3600) * 1000;
        notBefore = now() + wait;
        return wait;
      }
    }
    return 0;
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

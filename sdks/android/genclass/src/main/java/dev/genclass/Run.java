// One run of the app: when it began, whether it is on screen, the steps before now. It lives in memory and is copied as
// it changes into a small file mapped into memory, which the system keeps when the process is gone, however it went.
// The next start reads it to say what a run that never got to speak was doing (Exits.java).
//
// Invariants: every method can be called from any thread. Until `open` the file does not exist and nothing is lost: it
// is written whole then. A file that cannot be made leaves everything else working.

package dev.genclass;

import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.channels.FileLock;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class Run {
  private static final int MAGIC = 0x47434131, SIZE = 8192, CRUMBS = 30, CRUMB = 200, FIRST = 1024;
  private static final int SID = 64, RELEASE = 128, ENVIRONMENT = 256, OS = 320, SCREEN = 448;

  private static final class Crumb {
    long ts;
    String kind, label;
    int status;
    long ms;
  }

  private static final String[] KINDS = {"nav", "click", "input", "request", "log", "error", "other"};

  String sid = Timing.hex(16), release = "", environment = "", os = "", screen = "";
  int pid;
  long started, beat, memory;
  boolean active, ended, crashed, errored, debugged;
  private final Crumb[] crumbs = new Crumb[CRUMBS];
  private int next;
  private ByteBuffer to;
  private RandomAccessFile file;
  private FileLock lock;

  // ---- writing

  synchronized void open(File at) throws IOException {
    file = new RandomAccessFile(at, "rw");
    lock = file.getChannel().tryLock();
    file.setLength(SIZE);
    to = file.getChannel().map(FileChannel.MapMode.READ_WRITE, 0, SIZE);
    save();
    for (int i = 0; i < CRUMBS; i++) save(i);
    to.putInt(0, MAGIC);
  }

  synchronized void close() {
    to = null;
    try {
      if (lock != null) lock.release();
      if (file != null) file.close();
    } catch (IOException e) {
      // the process keeps nothing of it either way
    }
    lock = null;
    file = null;
  }

  /** After changing any field but the steps. */
  synchronized void save() {
    if (to == null) return;
    to.putInt(4, pid);
    to.putLong(8, started);
    to.putLong(16, beat);
    to.putLong(24, memory);
    to.put(32, (byte) ((active ? 1 : 0) | (ended ? 2 : 0) | (crashed ? 4 : 0) | (errored ? 8 : 0) | (debugged ? 16 : 0)));
    string(SID, 64, sid);
    string(RELEASE, 128, release);
    string(ENVIRONMENT, 64, environment);
    string(OS, 128, os);
    string(SCREEN, 256, screen);
  }

  synchronized void beat(long now) {
    beat = now;
    if (to != null) to.putLong(16, now);
  }

  synchronized void crumb(String kind, String label, int status, long ms, long now) {
    Crumb c = new Crumb();
    c.kind = kind;
    c.label = Scrub.cut(label, 110);
    c.status = status;
    c.ms = ms;
    c.ts = now;
    crumbs[next] = c;
    save(next);
    next = (next + 1) % CRUMBS;
  }

  private void save(int i) {
    Crumb c = crumbs[i];
    if (to == null || c == null) return;
    int at = FIRST + i * CRUMB, kind = 0;
    while (kind < KINDS.length - 1 && !KINDS[kind].equals(c.kind)) kind++;
    to.putLong(at, 0);
    to.put(at + 8, (byte) kind);
    to.putShort(at + 10, (short) c.status);
    to.putInt(at + 12, (int) Math.min(c.ms, Integer.MAX_VALUE));
    string(at + 16, CRUMB - 16, c.label);
    to.putLong(at, c.ts);
  }

  private void string(int at, int size, String s) {
    byte[] b = s.getBytes(StandardCharsets.UTF_8);
    int n = Math.min(b.length, size - 2);
    // never half a character
    while (n > 0 && n < b.length && (b[n] & 0xC0) == 0x80) n--;
    to.putShort(at, (short) 0);
    for (int i = 0; i < n; i++) to.put(at + 2 + i, b[i]);
    to.putShort(at, (short) n);
  }

  // ---- reading

  /** The steps so far, the oldest first, counted back from `ts`. */
  synchronized JSONArray crumbs(long ts) throws JSONException {
    JSONArray out = new JSONArray();
    for (int i = 0; i < CRUMBS; i++) {
      Crumb c = crumbs[(next + i) % CRUMBS];
      if (c == null || c.label.isEmpty()) continue;
      JSONObject o = new JSONObject().put("ago", Math.max(0, ts - c.ts)).put("kind", c.kind).put("label", c.label);
      if (c.status > 0) o.put("status", c.status);
      if (c.ms >= 0) o.put("ms", c.ms);
      out.put(o);
    }
    return out;
  }

  /** A run that is over, from its file; null when that run still lives, or the file is not one. */
  static Run read(File at) {
    try (RandomAccessFile f = new RandomAccessFile(at, "rw")) {
      if (f.length() != SIZE) return null;
      FileLock l = f.getChannel().tryLock();
      if (l == null) return null;
      try {
        byte[] all = new byte[SIZE];
        f.readFully(all);
        return read(ByteBuffer.wrap(all));
      } finally {
        l.release();
      }
    } catch (Exception e) {
      return null;
    }
  }

  /** The run's process is alive: its file is locked, by this process or another. */
  static boolean alive(File at) {
    try (RandomAccessFile f = new RandomAccessFile(at, "rw")) {
      FileLock l = f.getChannel().tryLock();
      if (l == null) return true;
      l.release();
      return false;
    } catch (Exception e) {
      return e instanceof java.nio.channels.OverlappingFileLockException;
    }
  }

  static Run read(ByteBuffer b) {
    if (b.getInt(0) != MAGIC) return null;
    Run r = new Run();
    r.pid = b.getInt(4);
    r.started = b.getLong(8);
    r.beat = b.getLong(16);
    r.memory = b.getLong(24);
    int is = b.get(32);
    r.active = (is & 1) != 0;
    r.ended = (is & 2) != 0;
    r.crashed = (is & 4) != 0;
    r.errored = (is & 8) != 0;
    r.debugged = (is & 16) != 0;
    r.sid = string(b, SID, 64);
    r.release = string(b, RELEASE, 128);
    r.environment = string(b, ENVIRONMENT, 64);
    r.os = string(b, OS, 128);
    r.screen = string(b, SCREEN, 256);
    java.util.ArrayList<Crumb> all = new java.util.ArrayList<>();
    for (int i = 0; i < CRUMBS; i++) {
      int at = FIRST + i * CRUMB, kind = b.get(at + 8);
      Crumb c = new Crumb();
      c.ts = b.getLong(at);
      if (c.ts <= 0 || kind < 0 || kind >= KINDS.length) continue;
      c.kind = KINDS[kind];
      c.status = b.getShort(at + 10);
      c.ms = b.getInt(at + 12);
      c.label = string(b, at + 16, CRUMB - 16);
      all.add(c);
    }
    java.util.Collections.sort(all, (x, y) -> Long.compare(x.ts, y.ts));
    for (Crumb c : all) r.crumbs[r.next++ % CRUMBS] = c;
    r.next %= CRUMBS;
    return r;
  }

  private static String string(ByteBuffer b, int at, int size) {
    int n = b.getShort(at);
    if (n <= 0 || n > size - 2) return "";
    byte[] s = new byte[n];
    for (int i = 0; i < n; i++) s[i] = b.get(at + 2 + i);
    return new String(s, StandardCharsets.UTF_8);
  }
}

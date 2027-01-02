// One run of the app: when it began, whether it is on screen, the steps before now. It lives in memory and is copied as
// it changes into a small file mapped into memory, which the system keeps when the process is gone, however it went.
// The next start reads it to say what a run that never got to speak was doing (Exits.java).
//
// Invariants: every method can be called from any thread. Until `open` the file does not exist and nothing is lost: it
// is written whole then. A file that cannot be made leaves everything else working.

package dev.genclass;

import android.os.Process;
import android.system.ErrnoException;
import android.system.Os;
import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class Run {
  private static final int MAGIC = 0x47434131, SIZE = 8192, CRUMBS = 30, CRUMB = 200, FIRST = 1024;
  private static final int SID = 64, RELEASE = 128, ENVIRONMENT = 256, OS = 320, SCREEN = 448, BUILD = 704;

  private static final class Crumb {
    long ts;
    String kind, label;
    int status;
    long ms;
  }

  private static final String[] KINDS = {"nav", "click", "input", "request", "log", "error", "other"};

  String sid = Timing.hex(16), release = "", environment = "", os = "", screen = "", build = "";
  int pid;
  long started, beat, memory;
  boolean active, ended, crashed, errored, debugged;
  /** Somebody opened the app: only then does its end count for a session. */
  volatile boolean visit;
  private final Crumb[] crumbs = new Crumb[CRUMBS];
  private int next;
  private ByteBuffer to;

  // ---- writing

  void open(File at) throws IOException {
    ByteBuffer b;
    try (RandomAccessFile f = new RandomAccessFile(at, "rw")) {
      // written, not only made longer: a page without room of its own on the disk ends the app, and not with an
      // exception, when it is first written to and the phone is full
      f.write(new byte[SIZE]);
      b = f.getChannel().map(FileChannel.MapMode.READ_WRITE, 0, SIZE);
    }
    // the file is made before the lock is taken: the app's main thread may be waiting for it
    synchronized (this) {
      to = b;
      save();
      for (int i = 0; i < CRUMBS; i++) save(i);
      to.putInt(0, MAGIC);
    }
  }

  synchronized void close() {
    to = null;
  }

  /** After changing any field but the steps. */
  synchronized void save() {
    if (to == null) return;
    to.putInt(4, pid);
    to.putLong(8, started);
    to.putLong(16, beat);
    to.putLong(24, memory);
    to.put(32, (byte) ((active ? 1 : 0) | (ended ? 2 : 0) | (crashed ? 4 : 0) | (errored ? 8 : 0) | (debugged ? 16 : 0) | (visit ? 32 : 0)));
    string(SID, 64, sid);
    string(RELEASE, 128, release);
    string(ENVIRONMENT, 64, environment);
    string(OS, 128, os);
    string(SCREEN, 256, screen);
    string(BUILD, 80, build);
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

  /** A run from its file; null when the file is not one. */
  static Run read(File at) {
    try {
      byte[] all = Transport.read(at);
      return all.length == SIZE ? read(ByteBuffer.wrap(all)) : null;
    } catch (Exception e) {
      return null;
    }
  }

  /**
   * Another process of this app has this number. Asked of the system and not with a lock on a file: Android 12 does not
   * let an app rest in the background while it holds one.
   */
  static boolean alive(int pid) {
    if (pid <= 0 || pid == Process.myPid()) return false;
    try {
      Os.kill(pid, 0);
      return true;
    } catch (ErrnoException e) {
      return false;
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
    r.visit = (is & 32) != 0;
    r.sid = string(b, SID, 64);
    r.release = string(b, RELEASE, 128);
    r.environment = string(b, ENVIRONMENT, 64);
    r.os = string(b, OS, 128);
    r.screen = string(b, SCREEN, 256);
    r.build = string(b, BUILD, 80);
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

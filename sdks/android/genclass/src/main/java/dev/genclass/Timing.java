// A piece of work being timed. The one a measurement is started inside of, on the same thread, is its parent.

package dev.genclass;

import android.os.Process;
import java.util.Random;

/** A running measurement: close it when the work is done, and call {@link #failed()} first when it did not work. */
public final class Timing implements AutoCloseable {
  /**
   * Made in this process. Java's shared ones are made once, before Android copies the process every app starts as: from
   * Android 7.1 to 13 they give each start of an app the same numbers.
   */
  static final Random chance = new Random(System.nanoTime() ^ ((long) Process.myPid() << 40) ^ System.currentTimeMillis() * 0x9E3779B97F4A7C15L);
  private static final ThreadLocal<Timing> current = new ThreadLocal<>();

  /** The one this thread is inside of. One that a coroutine ended on another thread is still here, and over. */
  static Timing now() {
    Timing t = current.get(), is = t;
    while (is != null && is.over) is = is.outer;
    if (is != t) {
      if (is == null) current.remove();
      else current.set(is);
    }
    return is;
  }

  private final Client client;
  final String name;
  final String traceId;
  final String spanId;
  final String parentId;
  boolean sampled;
  final long start = System.currentTimeMillis();
  private final long from = System.nanoTime();
  private final Timing outer;
  private boolean ok = true;
  private volatile boolean over;

  Timing(Client client, String name) {
    this.client = client;
    this.name = name;
    outer = now();
    traceId = outer != null ? outer.traceId : hex(16);
    spanId = hex(8);
    parentId = outer != null ? outer.spanId : null;
    if (outer != null) sampled = outer.sampled;
    else if (client != null) chosen(client.options.sampleRate);
    if (client != null) current.set(this);
  }

  /** Chosen for the Speed view, by the app's share. */
  boolean chosen(double share) {
    return sampled = chance.nextDouble() < share;
  }

  /** The work did not end well. */
  public void failed() {
    ok = false;
  }

  @Override
  public void close() {
    if (over) return;
    over = true;
    // lets go of this one, when it is this thread's
    now();
    if (client == null || client != Client.shared) return;
    try {
      client.span(this, ok, "internal", "function", null, null, start, (System.nanoTime() - from) / 1e6);
    } catch (Throwable t) {
      Client.lost("measure", t);
    }
  }

  static String hex(int bytes) {
    StringBuilder s = new StringBuilder(bytes * 2);
    for (int i = 0; i < bytes * 2; i++) s.append(Character.forDigit(chance.nextInt(16), 16));
    return s.toString();
  }
}

// A piece of work being timed. The one a measurement is started inside of, on the same thread, is its parent.

package dev.genclass;

import java.util.concurrent.ThreadLocalRandom;

/** A running measurement: close it when the work is done, and call {@link #failed()} first when it did not work. */
public final class Timing implements AutoCloseable {
  static final ThreadLocal<Timing> current = new ThreadLocal<>();

  private final Client client;
  final String name;
  final String traceId;
  final String spanId;
  final String parentId;
  boolean sampled;
  final long start = System.currentTimeMillis();
  private final long from = System.nanoTime();
  private final Timing outer;
  private final Thread thread = Thread.currentThread();
  private boolean ok = true;
  private boolean over;

  Timing(Client client, String name) {
    this.client = client;
    this.name = name;
    outer = current.get();
    traceId = outer != null ? outer.traceId : hex(16);
    spanId = hex(8);
    parentId = outer != null ? outer.spanId : null;
    if (outer != null) sampled = outer.sampled;
    else if (client != null) chosen(client.options.sampleRate);
    if (client != null) current.set(this);
  }

  /** Chosen for the Speed view, by the app's share. */
  boolean chosen(double share) {
    return sampled = ThreadLocalRandom.current().nextDouble() < share;
  }

  /** The work did not end well. */
  public void failed() {
    ok = false;
  }

  @Override
  public void close() {
    if (over) return;
    over = true;
    // a coroutine can end on another thread than it began on: only the thread that has this one as its own lets go of it
    if (Thread.currentThread() == thread && current.get() == this) {
      if (outer != null) current.set(outer);
      else current.remove();
    }
    if (client == null || client != Client.shared) return;
    try {
      client.span(this, ok, "internal", "function", null, null, start, (System.nanoTime() - from) / 1e6);
    } catch (Throwable t) {
      Client.lost("measure", t);
    }
  }

  static String hex(int bytes) {
    StringBuilder s = new StringBuilder(bytes * 2);
    ThreadLocalRandom r = ThreadLocalRandom.current();
    for (int i = 0; i < bytes * 2; i++) s.append(Character.forDigit(r.nextInt(16), 16));
    return s.toString();
  }
}

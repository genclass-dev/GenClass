// The screen freezes when the main thread is busy for too long. While the app is on screen, a thread of our own asks
// the main thread to answer twice a second. When it has not answered for longer than the limit, its stack is read once:
// that is what it is busy with. It is written to a file too: if Android closes the app before the freeze ends, the next
// start reports it.

package dev.genclass;

import android.os.Debug;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import org.json.JSONObject;

final class Freezes implements Runnable {
  private static final long EVERY = 500;
  private final Client client;
  private final long limit;
  private final File file;
  private final Handler main = new Handler(Looper.getMainLooper());
  private final Object gate = new Object();
  private boolean on, stopped;
  /** When the question still waiting for its answer was asked; 0 when the last one was answered. */
  private volatile long asked;

  Freezes(Client client, double seconds, File file) {
    this.client = client;
    this.file = file;
    limit = (long) (Math.max(0.5, seconds) * 1000);
    Thread t = new Thread(this, "GenClass freezes");
    t.setDaemon(true);
    t.start();
  }

  void set(boolean on) {
    synchronized (gate) {
      this.on = on;
      gate.notifyAll();
    }
  }

  void stop() {
    synchronized (gate) {
      stopped = true;
      gate.notifyAll();
    }
  }

  @Override
  public void run() {
    long looked = SystemClock.uptimeMillis();
    JSONObject seen = null;
    long since = 0;
    while (true) {
      try {
        synchronized (gate) {
          if (stopped) return;
          if (!on) {
            while (!on && !stopped) gate.wait();
            looked = SystemClock.uptimeMillis();
            asked = 0;
            seen = null;
            file.delete();
          } else gate.wait(EVERY);
          if (stopped) return;
        }
        long now = SystemClock.uptimeMillis();
        // this thread did not run either: the app was suspended or stopped in a debugger, not frozen
        boolean paused = now - looked > EVERY + 1500;
        looked = now;
        client.run.beat(System.currentTimeMillis());
        long a = asked;
        if (seen != null && a != since) {
          double s = (now - since) / 1000.0;
          file.delete();
          client.add(seen.put("message", String.format(Locale.ROOT, "The screen did not respond for %.0f seconds", s)));
          seen = null;
        }
        if (a == 0) {
          asked = now;
          main.post(() -> asked = 0);
        } else if (paused || Debug.isDebuggerConnected()) {
          // counted from here, if it goes on
          if (seen == null) asked = now;
        } else if (seen == null && now - a > limit) {
          since = a;
          StackTraceElement[] stack = Looper.getMainLooper().getThread().getStackTrace();
          seen = new JSONObject().put("type", "Screen froze").put("level", "error").put("handled", true).put("ts", System.currentTimeMillis());
          client.place(seen);
          Frames.put(seen, stack);
          File part = new File(file.getPath() + ".part");
          try (FileOutputStream f = new FileOutputStream(part)) {
            f.write(seen.toString().getBytes(StandardCharsets.UTF_8));
          }
          part.renameTo(file);
        }
      } catch (InterruptedException e) {
        return;
      } catch (Throwable t) {
        Client.lost("freezes", t);
        seen = null;
      }
    }
  }
}

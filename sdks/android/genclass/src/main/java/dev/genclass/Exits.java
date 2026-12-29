// How a run ended that never got to say it itself. From Android 11 the system writes down why each of an app's
// processes ended, and what it saw: a freeze it closed with every thread's stack, a crash in native code with the
// signal and the native stack, memory that ran out. Before that, only what the run left in its own file is known.

package dev.genclass;

import android.annotation.TargetApi;
import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.Context;
import android.os.Build;
import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONException;
import org.json.JSONObject;

final class Exits {
  private Exits() {}

  static final class End {
    /** A session's status, null when it ended as sessions do. */
    String status;
    JSONObject error;
    long ts;
    /** Android has not written it down yet. */
    boolean wait;
  }

  static End of(Client c, Run r, File freeze) throws Exception {
    End end = new End();
    end.ts = Math.max(r.beat, r.started);
    if (Build.VERSION.SDK_INT >= 30) New.of(c, r, freeze, end);
    else if (r.active && !r.ended && !r.debugged) {
      end.status = "abnormal";
      if (freeze.exists()) end.error = frozen(r, freeze, end.ts);
      else if (r.memory > 0 && end.ts - r.memory < 60_000) end.error = error(r, "Out of memory", "Android closed the app while memory was short", end.ts);
    }
    return end;
  }

  private static JSONObject error(Run r, String type, String message, long ts) throws JSONException {
    JSONObject e = new JSONObject().put("type", type).put("message", Scrub.message(message)).put("level", "fatal").put("handled", false).put("ts", ts).put("first", true);
    if (!r.screen.isEmpty()) e.put("route", r.screen);
    return e.put("crumbs", r.crumbs(ts));
  }

  private static final String CLOSED = "The screen froze and Android closed the app";

  private static JSONObject frozen(Run r, File freeze, long ts) throws Exception {
    JSONObject e = error(r, "App freeze", CLOSED, ts);
    try {
      if (!freeze.exists()) return e;
      JSONObject was = new JSONObject(new String(Transport.read(freeze), StandardCharsets.UTF_8));
      if (was.has("frames")) e.put("frames", was.get("frames"));
      if (was.has("debugIds")) e.put("debugIds", was.get("debugIds"));
    } catch (Exception x) {
      // half written: the freeze is told without it
    }
    return e;
  }

  /** Android 11 and later; a class of its own, so that an older Android never meets the ones it does not have. */
  @TargetApi(30)
  private static final class New {
    static void of(Client c, Run r, File freeze, End end) throws Exception {
      ActivityManager m = (ActivityManager) c.app.getSystemService(Context.ACTIVITY_SERVICE);
      ApplicationExitInfo x = null;
      // the newest first; a process id is used again in time, so it must have ended after this run began
      for (ApplicationExitInfo i : m.getHistoricalProcessExitReasons(null, 0, 0)) if (i.getPid() == r.pid && i.getTimestamp() >= r.started) x = i;
      if (x == null) {
        end.wait = r.active && !r.ended;
        return;
      }
      end.ts = x.getTimestamp();
      switch (x.getReason()) {
        case ApplicationExitInfo.REASON_ANR:
          end.status = "abnormal";
          end.error = frozen(r, freeze, end.ts);
          try (InputStream in = x.getTraceInputStream()) {
            Main t = in == null ? null : main(new String(Transport.read(in, 4_000_000), StandardCharsets.UTF_8));
            // what the main thread was doing when Android gave up on it says more than what it did two seconds in
            if (t != null && !t.stack.isEmpty()) Frames.put(end.error, t.stack.toArray(new StackTraceElement[0]), r.build.isEmpty() ? null : r.build);
            if (t != null && t.waits) end.error.put("message", CLOSED + ": it was waiting for something another thread held");
          }
          break;
        case ApplicationExitInfo.REASON_CRASH_NATIVE:
          end.status = "crashed";
          try (InputStream in = Build.VERSION.SDK_INT >= 31 ? x.getTraceInputStream() : null) {
            if (in == null && Build.VERSION.SDK_INT >= 31 && System.currentTimeMillis() - end.ts < 60_000) end.wait = true;
            Tombstone t = in == null ? null : new Tombstone(Transport.read(in, 8_000_000));
            end.error = error(r, t == null ? "Native crash" : t.type(), t == null ? "The app crashed in native code" : t.message(), end.ts);
            if (t != null) end.error.put("frames", t.frames(c.app.getPackageName()));
          }
          break;
        case ApplicationExitInfo.REASON_CRASH:
          // one that happened before this kit started, or in a place it cannot write from
          end.status = "crashed";
          break;
        case ApplicationExitInfo.REASON_LOW_MEMORY:
          // in the background that is how Android makes room: nothing went wrong
          if (r.active) {
            end.status = "abnormal";
            end.error = error(r, "Out of memory", "Android closed the app while it was on screen, because the phone ran out of memory", end.ts);
          }
          break;
        case ApplicationExitInfo.REASON_USER_REQUESTED:
          // somebody who closes an app that does not answer gave up on it
          if (r.active && freeze.exists()) {
            end.status = "abnormal";
            end.error = frozen(r, freeze, end.ts).put("message", "The screen froze and the person closed the app");
          }
          break;
        default:
          break;
      }
    }
  }

  /** The main thread in the text Android keeps of a freeze. */
  static final class Main {
    final List<StackTraceElement> stack = new ArrayList<>();
    boolean waits;
  }

  private static final Pattern AT = Pattern.compile("\\s+at ([\\w$.<>-]+)\\.([\\w$<>-]+)\\((?:([^:()]*)(?::(\\d+))?)\\)\\s*");

  static Main main(String text) {
    int from = text.startsWith("\"main\" ") ? 0 : text.indexOf("\n\"main\" ") + 1;
    if (from == 0 && !text.startsWith("\"main\" ")) return null;
    Main m = new Main();
    int to = text.indexOf("\n\n", from);
    for (String l : text.substring(from, to < 0 ? text.length() : to).split("\n")) {
      Matcher a = AT.matcher(l);
      if (a.matches()) m.stack.add(new StackTraceElement(a.group(1), a.group(2), a.group(3), a.group(4) == null ? -1 : Integer.parseInt(a.group(4))));
      else if (l.contains("- waiting to lock ")) m.waits = true;
    }
    return m;
  }
}

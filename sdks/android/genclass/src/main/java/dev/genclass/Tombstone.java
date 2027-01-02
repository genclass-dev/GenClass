// What Android keeps of a crash in native code: a protocol buffer (system/core/debuggerd/proto/tombstone.proto in
// Android's source). Only the fields used here are read: the signal, the reason a program gave when it stopped itself,
// and the crashed thread's stack.

package dev.genclass;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class Tombstone {
  static final class Frame {
    String fn = "", file = "";
    long at;
  }

  int signal;
  long tid, fault = -1;
  String name = "", abort = "", cause = "";
  final List<Frame> stack = new ArrayList<>();

  Tombstone(byte[] b) {
    List<byte[]> threads = new ArrayList<>();
    for (Field f : fields(b)) {
      if (f.n == 6) tid = f.v;
      else if (f.n == 14) abort = f.text();
      else if (f.n == 16) threads.add(f.b);
      else if (f.n == 15 && cause.isEmpty()) {
        for (Field c : fields(f.b)) if (c.n == 1) cause = c.text();
      } else if (f.n == 10) {
        for (Field s : fields(f.b)) {
          if (s.n == 1) signal = (int) s.v;
          else if (s.n == 2) name = s.text();
          else if (s.n == 9) fault = s.v;
        }
      }
    }
    // threads are a map: each entry has the thread's number and the thread
    for (byte[] e : threads) {
      long id = 0;
      byte[] thread = null;
      for (Field f : fields(e)) {
        if (f.n == 1) id = f.v;
        else if (f.n == 2) thread = f.b;
      }
      if (id != tid || thread == null) continue;
      for (Field f : fields(thread)) {
        if (f.n != 4 || stack.size() >= Frames.MAX) continue;
        Frame x = new Frame();
        for (Field p : fields(f.b)) {
          if (p.n == 1) x.at = p.v;
          else if (p.n == 4) x.fn = p.text();
          else if (p.n == 6) x.file = p.text();
        }
        stack.add(x);
      }
    }
  }

  /** The same words as for an Apple app (sdks/apple CrashReport.swift). */
  String type() {
    switch (signal) {
      case 11: case 7: return cause.contains("stack") && cause.contains("overflow") ? "Stack overflow" : "Bad memory access";
      case 6: return "Abort";
      case 5: case 4: return "Fatal error";
      case 8: return "Arithmetic error";
      default: return "Native crash";
    }
  }

  String message() {
    if (!abort.isEmpty()) return abort;
    if (!cause.isEmpty()) return cause;
    switch (signal) {
      case 11: case 7: return fault >= 0 && fault < 0x1000 ? "The app used an object that does not exist" : "The app used memory that is not its own";
      case 6: return "The app stopped itself";
      case 5: case 4: return "A check in the app's own code failed";
      case 8: return "The app divided by zero";
      default: return "Android stopped the app" + (name.isEmpty() ? "" : " (" + name + ")");
    }
  }

  JSONArray frames(String app) throws JSONException {
    JSONArray out = new JSONArray();
    for (int i = stack.size() - 1; i >= 0; i--) {
      Frame x = stack.get(i);
      String file = x.file.substring(x.file.lastIndexOf('/') + 1);
      JSONObject f = new JSONObject().put("fn", x.fn.isEmpty() ? "0x" + Long.toHexString(x.at) : x.fn);
      if (!file.isEmpty()) f.put("file", file);
      if (x.file.contains("/" + app) && !x.fn.startsWith("art_")) f.put("app", true);
      out.put(f);
    }
    return out;
  }

  // ---- protocol buffers

  private static final class Field {
    int n;
    long v;
    byte[] b = {};

    String text() {
      return new String(b, StandardCharsets.UTF_8);
    }
  }

  /** The fields of a message, in order; what is cut off or broken ends the list. */
  private static List<Field> fields(byte[] b) {
    List<Field> out = new ArrayList<>();
    int[] at = {0};
    while (at[0] < b.length) {
      long tag = number(b, at);
      Field f = new Field();
      f.n = (int) (tag >>> 3);
      switch ((int) (tag & 7)) {
        case 0:
          f.v = number(b, at);
          break;
        case 1:
          at[0] += 8;
          break;
        case 5:
          at[0] += 4;
          break;
        case 2:
          long n = number(b, at);
          if (n < 0 || n > b.length - at[0]) return out;
          f.b = java.util.Arrays.copyOfRange(b, at[0], at[0] + (int) n);
          at[0] += (int) n;
          break;
        default:
          return out;
      }
      out.add(f);
    }
    return out;
  }

  private static long number(byte[] b, int[] at) {
    long v = 0;
    for (int s = 0; s < 64 && at[0] < b.length; s += 7) {
      byte x = b[at[0]++];
      v |= (long) (x & 0x7F) << s;
      if (x >= 0) break;
    }
    return v;
  }
}

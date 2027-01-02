// A stack as the collector takes it: the caller first, the frame that raised last, at most 50.
//
// A release build has other names for its classes and methods, and other lines. The tool that renamed them (R8) stamps
// the build with an id and writes the real names to a file on the developer's machine under the same id. A frame of such
// a build goes out as it is, with that id; `npx genclass symbols` sends the names, and the collector puts them back.

package dev.genclass;

import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.io.File;
import java.io.InputStream;
import java.util.Enumeration;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class Frames {
  private Frames() {}

  static final int MAX = 50;
  private static final String R8 = "r8-map-id-";
  /** This app's own code was renamed: the kit's was too. Compared at run time, so that the shrinker cannot fold it. */
  static final boolean RENAMED = !Frames.class.getName().equals(new String(new char[] {'d', 'e', 'v'}) + ".genclass.Frames");
  /** The build's id when frames do not name it themselves; found by {@link #findBuild}. */
  static volatile String build;
  /** How the app's own classes begin. Many apps are an `org.` themselves. */
  static volatile String own;

  private static final String[] SYSTEM = {"android.", "java.", "javax.", "com.android.", "dalvik.", "libcore.", "sun.", "jdk.", "j$."};
  private static final String[] LIBRARIES = {
    "androidx.", "kotlin.", "kotlinx.", "com.google.", "okhttp3.", "okio.", "retrofit2.", "io.ktor.", "io.reactivex.", "dagger.", "coil.", "coil3.",
    "com.squareup.", "com.bumptech.", "com.facebook.", "org.",
  };

  static boolean system(String cls) {
    return starts(cls, SYSTEM);
  }

  /** Not the app's own code, as far as a name says. */
  static boolean library(String cls) {
    if (own != null && cls.startsWith(own)) return false;
    return system(cls) || starts(cls, LIBRARIES) || (cls.startsWith("dev.genclass.") && cls.length() > 13 && Character.isUpperCase(cls.charAt(13)));
  }

  /** {@code org.wikipedia.beta} is an app of {@code org.wikipedia.}; any other is its whole name. */
  static String own(String app) {
    int first = app.indexOf('.'), second = app.indexOf('.', first + 1);
    return (app.startsWith("org.") && second > 0 ? app.substring(0, second) : app) + ".";
  }

  private static boolean starts(String s, String[] with) {
    for (String w : with) if (s.startsWith(w)) return true;
    return false;
  }

  /** Puts `frames` and `debugIds` on an error. `stack` as Java has it: the frame that raised first. */
  static void put(JSONObject error, StackTraceElement[] stack) throws JSONException {
    put(error, stack, build);
  }

  /** `build` is the one the stack is of: a run that is over may have been of another version than this one. */
  static void put(JSONObject error, StackTraceElement[] stack, String build) throws JSONException {
    JSONArray frames = new JSONArray();
    JSONObject ids = new JSONObject();
    for (int i = Math.min(stack.length, MAX) - 1; i >= 0; i--) {
      JSONObject f = frame(stack[i], ids, build);
      if (f != null) frames.put(f);
    }
    if (frames.length() > 0) error.put("frames", frames);
    if (ids.length() > 0) error.put("debugIds", ids);
  }

  private static JSONObject frame(StackTraceElement e, JSONObject ids, String build) throws JSONException {
    String cls = e.getClassName(), file = e.getFileName();
    JSONObject f = new JSONObject().put("fn", cls + "." + e.getMethodName());
    if (e.getLineNumber() > 0) f.put("line", e.getLineNumber());
    String id = file != null && file.startsWith(R8) ? file.substring(R8.length()) : RENAMED && !system(cls) ? build : null;
    String uuid = id == null ? null : uuid(id);
    if (uuid != null) {
      // a library can come renamed already, with an id of its own
      String dex = build == null || build.equals(id) ? "classes.dex" : "classes-" + uuid.substring(0, 8) + ".dex";
      ids.put(dex, uuid);
      f.put("file", dex);
    } else if (file != null && file.indexOf('.') > 0) {
      int p = cls.lastIndexOf('.');
      f.put("file", (p < 0 ? "" : cls.substring(0, p).replace('.', '/') + "/") + file);
    }
    if (!library(cls)) f.put("app", true);
    return f;
  }

  /** An R8 map id (64 hexadecimal digits, 7 from an old version) as the UUID its names are kept under. */
  static String uuid(String id) {
    if (id.length() < 7) return null;
    StringBuilder s = new StringBuilder(36);
    for (int i = 0; i < 32; i++) {
      char c = i < id.length() ? Character.toLowerCase(id.charAt(i)) : '0';
      if (Character.digit(c, 16) < 0) return null;
      if (i == 8 || i == 12 || i == 16 || i == 20) s.append('-');
      s.append(c);
    }
    return s.toString();
  }

  /**
   * Finds the build's id. Frames name it themselves when R8 is recent and the app's rules leave the file names to it;
   * else it is in the app's code file, in the note every R8 leaves there. Reading that takes a while: not on the app's
   * threads.
   */
  static void findBuild(String apk) {
    if (build != null || !RENAMED) return;
    String own = new Throwable().getStackTrace()[0].getFileName();
    if (own != null && own.startsWith(R8)) build = own.substring(R8.length());
    else build = marker(new File(apk));
  }

  /** {@code ~~R8{..."pg-map-id":"<id>"...}} in one of the app's classes*.dex. */
  static String marker(File apk) {
    byte[] want = {'"', 'p', 'g', '-', 'm', 'a', 'p', '-', 'i', 'd', '"', ':', '"'};
    try (ZipFile z = new ZipFile(apk)) {
      for (Enumeration<? extends ZipEntry> all = z.entries(); all.hasMoreElements(); ) {
        ZipEntry e = all.nextElement();
        if (!e.getName().startsWith("classes") || !e.getName().endsWith(".dex")) continue;
        try (InputStream in = z.getInputStream(e)) {
          byte[] b = new byte[65536];
          int at = 0;
          StringBuilder id = null;
          for (int n; (n = in.read(b)) > 0; ) {
            for (int i = 0; i < n; i++) {
              if (id != null) {
                if (Character.digit(b[i], 16) >= 0 && id.length() < 64) id.append((char) b[i]);
                else if (id.length() >= 7) return id.toString();
                else id = null;
              } else if (b[i] == want[at]) {
                if (++at == want.length) {
                  id = new StringBuilder();
                  at = 0;
                }
              } else at = b[i] == want[0] ? 1 : 0;
            }
          }
        }
      }
    } catch (Exception e) {
      // an app installed in an unusual way: its crashes keep the names they have
    }
    return null;
  }
}

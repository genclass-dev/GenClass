// Text cut down before it is written anywhere, so less leaves the device. The collector applies its own, longer list of
// patterns again (telemetry-worker/src/sentry.ts). A best effort: no pattern finds everything. The same as
// sdks/apple/Sources/GenClass/Scrub.swift.

package dev.genclass;

import java.net.URLDecoder;
import java.util.regex.Pattern;

final class Scrub {
  private Scrub() {}

  private static final Object[][] STEPS = {
    {re("\\beyJ[A-Z0-9_-]{8,2000}\\.eyJ[A-Z0-9_-]{8,2000}(?:\\.[A-Z0-9_-]{0,2000})?"), "[token]"},
    {re("((?:password|passwd|pwd|secret|token|api[_-]?key|(?:private|access|signing|encryption)[_-]?key|authorization|signature|credentials?|cookie|session[_-]?id)[a-z0-9_-]{0,24}[\"'`]?\\s{0,3}[=:]\\s{0,3}[\"'`]?)(?:(?:bearer|basic)\\s{1,3})?[^\\s'\"`<>&,;]{1,2000}"), "$1[hidden]"},
    {re("[a-z][a-z0-9+.-]{0,30}://[^\\s'\"`<>]{0,2000}"), "[address]"},
    {re("[^\\s'\"`<>()@,;:=&?/\\\\%]{1,64}(?:@|%40)[^\\s'\"`<>()@,;:=&?/\\\\%]{1,255}\\.[a-z]{2,24}"), "[email]"},
    {re("/(?:data/(?:user(?:_de)?/\\d{1,4}|data)|storage/emulated/\\d{1,4}|sdcard|Users|home)/[^\\s'\"`<>:]{1,300}"), "~"},
    {re("\\b\\d{9,}\\b"), "[number]"},
  };
  private static final Pattern VERSION = Pattern.compile("v\\d{1,3}(\\.\\d{1,3})?");
  private static final Pattern HEX = Pattern.compile("[0-9a-fA-F-]+");

  private static Pattern re(String p) {
    return Pattern.compile(p, Pattern.CASE_INSENSITIVE);
  }

  static String text(String s, int max) {
    if (s == null) return "";
    String t = (s.length() > 2000 ? s.substring(0, 2000) : s).replace('\n', ' ').replace('\r', ' ');
    for (Object[] step : STEPS) t = ((Pattern) step[0]).matcher(t).replaceAll((String) step[1]);
    return cut(t.trim(), max);
  }

  static String text(String s) {
    return text(s, 300);
  }

  /** At most `max` characters, never half of a pair. */
  static String cut(String s, int max) {
    if (s.length() <= max) return s;
    return s.substring(0, Character.isHighSurrogate(s.charAt(max - 1)) ? max - 1 : max);
  }

  /** A path with the parts that name one thing as {@code :id}, without a query. */
  static String route(String path) {
    if (path == null) return "/";
    int q = path.indexOf('?');
    StringBuilder out = new StringBuilder();
    int n = 0;
    for (String p : (q < 0 ? path : path.substring(0, q)).split("/")) {
      if (p.isEmpty() || n++ >= 12) continue;
      String s = p;
      try {
        s = URLDecoder.decode(p.replace("+", "%2B"), "UTF-8");
      } catch (Exception e) {
        // as it was
      }
      out.append('/').append(isId(s) ? ":id" : cut(p, 60));
    }
    return out.length() == 0 ? "/" : out.toString();
  }

  /** A number, a UUID, a long mix of letters and digits, or an address: a part of a path that names one thing. */
  static boolean isId(String s) {
    if (s.indexOf('@') >= 0 || s.length() > 60) return true;
    int digits = 0;
    for (int i = 0; i < s.length(); i++) if (s.charAt(i) >= '0' && s.charAt(i) <= '9') digits++;
    if (digits == 0) return s.length() >= 28 && s.indexOf('-') < 0 && s.indexOf('_') < 0;
    if (VERSION.matcher(s).matches()) return false;
    if (digits == s.length()) return true;
    return digits >= 3 || (s.length() >= 8 && HEX.matcher(s).matches());
  }
}

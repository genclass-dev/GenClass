// Text cut down before it is written anywhere, so less leaves the device. The collector applies its own list of patterns
// again (telemetry-worker/src/sentry.ts). A best effort: no pattern finds everything. The same rules as in
// sdks/apple/Sources/GenClass/Scrub.swift: both kits are tested with sdks/scrub.json.

package dev.genclass;

import java.net.URLDecoder;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class Scrub {
  private Scrub() {}

  private static final Object[][] STEPS = {
    {re("\\beyJ[A-Z0-9_-]{8,2000}\\.eyJ[A-Z0-9_-]{8,2000}(?:\\.[A-Z0-9_-]{0,2000})?"), "[token]"},
    {re("((?:password|passwd|pwd|secret|token|api[ _-]?key|(?:private|access|signing|encryption)[ _-]?key|authorization|signature|credentials?|cookie|session[ _-]?id)[a-z0-9_-]{0,24}[\"'`]?\\s{0,3}[=:]\\s{0,3}[\"'`]?)(?:(?:bearer|basic|token|digest|apikey)\\s{1,3})?[^\\s'\"`<>&,;]{1,2000}"), "$1[hidden]"},
    // a key by itself, which has a digit; "bearer authentication" has none
    {re("\\b(bearer\\s{1,3})(?=[\\w.~+/=-]{0,200}\\d)[\\w.~+/=-]{8,2000}"), "$1[hidden]"},
    {re("[a-z][a-z0-9+.-]{0,30}://[^\\s'\"`<>]{0,2000}"), "[address]"},
    {re("\\?[^\\s'\"`<>?=]{1,100}=[^\\s'\"`<>]*"), "?[query]"},
    {re("[^\\s'\"`<>()@,;:=&?/\\\\%]{1,64}(?:@|%40)[^\\s'\"`<>()@,;:=&?/\\\\%]{1,255}\\.[a-z]{2,24}"), "[email]"},
    // a file: its ending says enough. Its name may have spaces, so it runs to its ending, or to the colon after it
    // (two rules: before Android 11 a group that was not there is written as "null")
    {re("/(?:data/(?:user(?:_de)?/\\d{1,4}|data)|storage/(?:emulated/\\d{1,4}|[0-9A-F]{4}-[0-9A-F]{4})|sdcard|(?:private/)?var/mobile|Users|home)/[^'\"`<>:(]{0,300}?(\\.[a-z0-9]{1,5})(?![\\w./])"), "~$1"},
    {re("/(?:data/(?:user(?:_de)?/\\d{1,4}|data)|storage/(?:emulated/\\d{1,4}|[0-9A-F]{4}-[0-9A-F]{4})|sdcard|(?:private/)?var/mobile|Users|home)/(?:[^'\"`<>:(]{1,300}(?=: )|[^\\s'\"`<>:]{1,300})"), "~"},
    // the phone's own address, which Android's words about a connection end with, and names on somebody's own network
    {re("(?<![\\w.])\\d{1,3}(?:\\.\\d{1,3}){3}(?=:\\d| \\(port )|(?<=/)\\d{1,3}(?:\\.\\d{1,3}){3}(?![\\w.])|(?<=/)\\[?(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?:%\\w{1,20})?\\]?"), "[ip]"},
    {re("(?<![\\w.-])[\\w-]{1,63}(?:\\.[\\w-]{1,63}){0,6}\\.(?:local|lan|home|internal|localdomain|home\\.arpa)(?=/|:\\d)"), "[local]"},
    // nine digits or more, also in groups: phones, cards, insurance numbers; not a date with its time
    {re("(?<![\\w.:-])(?!\\d{4}-\\d\\d-\\d\\d(?!\\d))\\+?\\(?\\d(?:[ ()-]{0,2}\\d){8,18}(?![\\w:]|[.-]\\w)|(?<![\\w.-])\\d{3}\\.\\d{3}\\.\\d{4}(?![\\w.-])|\\b\\d{9,}\\b"), "[number]"},
    // what the system's own errors repeat without quotes, which is often what a person typed
    // numbers and dates that are none; all of it, because what was typed may have quotes of its own
    {re("(\\b(?:for input string|unparseable date|invalid (?:int|long|float|double|URL host|URL port)): ).*"), "$1[text]"},
    {re("\\bText '.*' could not be parsed"), "Text [text] could not be parsed"},
    // JSON, with the whole text it was reading
    {re("(\\bat character \\d+ of ).*"), "$1[text]"},
    {re("\\bValue .* of type (\\S+) cannot be converted to "), "Value [text] of type $1 cannot be converted to "},
    {re("(\\bJSON input: ).*"), "$1[text]"},
    {re("(\\bbut was )(?!(?-i:BEGIN_\\w+|END_\\w+|NAME|STRING|NUMBER|BOOLEAN|NULL) at path ).*( at path )"), "$1[text]$2"},
    // identifiers, addresses, headers, patterns, keys and enums
    {re("(\\binvalid UUID string: ).*"), "$1[text]"},
    {re("(\\b(?:no|unknown) protocol: ).*"), "$1[text]"},
    {re("(\\b(?:at|near) index \\d+:? ).*"), "$1[text]"},
    {re("(\\bno scheme was found for ).*"), "$1[text]"},
    {re("(\\bUnexpected char \\S+ at \\d+ in .{1,100}?value: ).*"), "$1[text]"},
    {re("(\\bDuplicate key:? ).*"), "$1[text]"},
    {re("\\bKey .* (is missing in the map|was already used)"), "Key [text] $1"},
    {re("(\\bNo enum constant [\\w.$]{1,300}\\.).*"), "$1[text]"},
    // SQL, with what is in it
    {re("(\\bwhile (?:compiling|executing): ).*"), "$1[statement]"},
    // Android's intents: where they point to, and a component as the class it is
    {re("(\\bdat=).*?(?= (?:act|cat|typ|flg|pkg|cmp|clip|bnds|sel)=| \\(has | ?\\}|$)"), "$1[address]"},
    {re("((?:\\{|cmp=|\\bu\\d{1,3} )[\\w.]{1,200})/(\\.[\\w.$]{1,200})"), "$1$2"},
    {re("((?:\\{|cmp=|\\bu\\d{1,3} ))([\\w.]{1,200})/(\\2[\\w.$]{1,200})"), "$1$3"},
  };

  /**
   * Everything in quotes, in any language's, is taken for what a person typed. The first group is what stays: the
   * method or field Android names, and a class, a library or a coding key by its name in the code. A quote that is
   * never closed takes the rest with it.
   */
  private static final String QUOTES = "(method '[^' ]+ [\\w$.<>]+\\([^']*\\)'|field '[^' ]+ [\\w$]+(?:\\.[\\w$]+)+'|(?:class|library|of type|\\) to|CodingKeys\\(stringValue:) (?:\"[\\w.$:<>-]+\"|'[\\w.$:<>-]+'))|\"[^\"]*\"|[\\u201e\\u201a][^\\u201c\\u201d\\u2018\\u2019]*[\\u201c\\u201d\\u2018\\u2019]|\\u201c[^\\u201d]*\\u201d|\\u201d[^\\u201d]*\\u201d|\\u00ab[^\\u00bb]*\\u00bb|\\u00bb[^\\u00ab]*\\u00ab|\\u300c[^\\u300d]*\\u300d|\\u300e[^\\u300f]*\\u300f|`[^`]*`|(?<![\\p{L}\\p{N}])\\u2018[^\\u2019]*(?:(?<=\\p{L})\\u2019(?=\\p{L})[^\\u2019]*)*\\u2019(?!\\p{L})|(?<![\\p{L}\\p{N}])'[^']*(?:(?<=[\\p{L}\\p{N}])'(?=[\\p{L}\\p{N}])[^']*)*'(?![\\p{L}\\p{N}])|[\"\\u201c\\u201e].*|(?<=: )'.*";
  private static final Pattern QUOTED = re(QUOTES);
  /** For a text that was cut: its last quote may have lost its end, and so may what the rules above look for the end of. */
  private static final Pattern QUOTED_CUT = re(QUOTES + "|[`\\u00ab\\u00bb\\u2018\\u201a\\u300c\\u300e].*|(?<![\\p{L}\\p{N}])'.*");
  private static final Pattern ENDLESS = re("(\\b(?:Value |Key |but was |dat=)).*");
  private static final Pattern SECRET = re("(?:password|passwd|pwd|secret|token|api[ _-]?key|(?:private|access|signing|encryption)[ _-]?key|authorization|signature|credentials?|cookie|session[ _-]?id)");
  /** An address in numbers, a name without a dot, or one of the endings networks at home and at work use. */
  private static final Pattern LOCAL = re("^[\\d.]+$|:|^[^.]+$|\\.(?:local|lan|home|internal|localdomain|home\\.arpa)\\.?$");
  private static final Pattern LINES = Pattern.compile("[\\n\\r\\u000b\\f\\u0085\\u2028\\u2029]");
  private static final Pattern VERSION = Pattern.compile("v\\d{1,3}(\\.\\d{1,3})?");
  private static final Pattern HEX = Pattern.compile("[0-9a-fA-F-]+");

  private static Pattern re(String p) {
    return Pattern.compile(p, Pattern.CASE_INSENSITIVE);
  }

  /** What the app itself says: its log lines, screens and names. */
  static String text(String s, int max) {
    return cut(steps(s, max).trim(), max);
  }

  static String text(String s) {
    return text(s, 300);
  }

  /** What an error says, without anything in quotes. */
  static String message(String s) {
    if (s == null) return "";
    boolean cut = s.length() > most(300);
    String t = steps(s, 300);
    if (cut) t = ENDLESS.matcher(t).replaceFirst("$1[text]");
    Matcher m = (cut ? QUOTED_CUT : QUOTED).matcher(t);
    StringBuffer out = new StringBuffer();
    while (m.find()) m.appendReplacement(out, m.group(1) == null ? "[text]" : Matcher.quoteReplacement(m.group()));
    return cut(m.appendTail(out).toString().trim(), 300);
  }

  /** No more of a text is looked at: a made-up one could take long. */
  private static int most(int max) {
    return Math.max(400, Math.min(max * 3, 2000));
  }

  private static String steps(String s, int max) {
    if (s == null) return "";
    String t = s;
    int most = most(max);
    if (s.length() > most) {
      // not half a word: half an address would not be known for one
      int end = s.lastIndexOf(' ', most);
      t = s.substring(0, end > 0 ? end : most);
    }
    // every end of a line there is: a rule that takes the rest would stop at one
    t = LINES.matcher(t).replaceAll(" ");
    for (Object[] step : STEPS) t = ((Pattern) step[0]).matcher(t).replaceAll((String) step[1]);
    return t;
  }

  /** A value the app gives with a log line or a number. */
  static Object value(String name, Object v) {
    if (SECRET.matcher(name).find()) return "[hidden]";
    return v instanceof String ? text((String) v, 200) : v;
  }

  /** The computer a request went to; one on somebody's own network is often named after them. */
  static String host(String h) {
    if (h == null || h.isEmpty()) return "";
    return LOCAL.matcher(h).find() ? "[local]" : cut(h.toLowerCase(Locale.ROOT), 100);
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
      // a part that had to be escaped was put in, and is no name of the app's own
      out.append('/').append(!s.equals(p) || p.matches(".*[%;=].*") || isId(s) ? ":id" : cut(p, 60));
    }
    return out.length() == 0 ? "/" : out.toString();
  }

  /** Large, small and digits in turn, as nobody names a thing: {@code dQw4w9WgXcQ}, not {@code oauth2Callback}. */
  private static boolean mixed(String s) {
    int turns = 0, was = -1, seen = 0;
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      int is = c >= '0' && c <= '9' ? 1 : c >= 'A' && c <= 'Z' ? 2 : c >= 'a' && c <= 'z' ? 4 : 0;
      if (was >= 0 && is != was) turns++;
      was = is;
      seen |= is;
    }
    return seen == 7 && turns * 3 >= s.length();
  }

  /** A number, a UUID, a long mix of letters and digits, or an address: a part of a path that names one thing. */
  static boolean isId(String s) {
    if (s.length() > 60) return true;
    int digits = 0;
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      if (c > 127 || "@+, ".indexOf(c) >= 0) return true;
      if (c >= '0' && c <= '9') digits++;
    }
    if (s.length() >= 28 && s.indexOf('-') < 0 && s.indexOf('_') < 0) return true;
    if (digits == 0) return false;
    if (VERSION.matcher(s).matches()) return false;
    if (digits == s.length()) return true;
    return digits >= 3 || (s.length() >= 8 && (HEX.matcher(s).matches() || mixed(s)));
  }
}

package dev.genclass;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** What leaves the phone, as text: cut down, and a stack in the collector's words. */
public class TextTest {
  @Test
  public void hidesWhatNamesAPersonOrOpensADoor() {
    assertEquals("no user [email]", Scrub.text("no user ada@clinic.org"));
    assertEquals("GET [address] failed", Scrub.text("GET https://api.clinic.org/p/12?token=abc failed"));
    assertEquals("password=[hidden] refused", Scrub.text("password=hunter2 refused"));
    assertEquals("Authorization: [hidden]", Scrub.text("Authorization: Bearer abc.def"));
    assertEquals("card [number]", Scrub.text("card 4242424242424242"));
    assertEquals("open ~: no such file", Scrub.text("open /data/user/0/dev.harbor/files/ada.db: no such file"));
    assertEquals("two lines", Scrub.text("two\nlines"));
    assertEquals(300, Scrub.text(new String(new char[900]).replace('\0', 'a')).length());
    assertEquals("a", Scrub.cut("a\uD83D\uDE00", 2));
    assertEquals("", Scrub.text(null));
  }

  @Test
  public void leavesOutWhatThePersonTyped() {
    String[][] said = {
      {"For input string: \"Mara \"M\" Lind\"", "For input string: [text]"},
      {"Invalid int: \"Mara\"", "Invalid int: [text]"},
      {"Unterminated object at character 27 of {\"patient\": \"Mara\" oops}", "Unterminated object at character 27 of [text]"},
      {"Value <p>Mara</p> of type java.lang.String cannot be converted to JSONObject", "Value [text] of type java.lang.String cannot be converted to JSONObject"},
      {"Value Mara at patient of type java.lang.String cannot be converted to int", "Value [text] of type java.lang.String cannot be converted to int"},
      {"Unexpected JSON token at offset 3: Expected quotation mark\nJSON input: Mara", "Unexpected JSON token at offset 3: Expected quotation mark JSON input: [text]"},
      {"no protocol: Mara Lind", "no protocol: [text]"},
      {"Illegal character in path at index 4: Mara Lind", "Illegal character in path at index 4: [text]"},
      {"Expected URL scheme 'http' or 'https' but no scheme was found for Mara L...", "Expected URL scheme [text] or [text] but no scheme was found for [text]"},
      {"Text 'Mara's' could not be parsed at index 0", "Text [text] could not be parsed at index 0"},
      {"Invalid UUID string: Mara", "Invalid UUID string: [text]"},
      {"No enum constant dev.harbor.Kind.Mara Lind", "No enum constant dev.harbor.Kind.[text]"},
      {"near \"Mara\": syntax error (code 1): , while compiling: SELECT * FROM p WHERE name = Mara", "near [text]: syntax error (code 1): , while compiling: [statement]"},
      {"No Activity found to handle Intent { act=android.intent.action.VIEW dat=Mara }", "No Activity found to handle Intent { act=android.intent.action.VIEW dat=[address] }"},
      {"could not save \u201cMara\u201d, 'Mara' or \"Mara", "could not save [text], [text] or [text]"},
    };
    for (String[] s : said) assertEquals(s[1], Scrub.text(s[0]));
    // the app's own code in quotes, and a word with an apostrophe, stay
    for (String s : new String[] {
      "Attempt to invoke virtual method 'int java.lang.String.length()' on a null object reference",
      "Attempt to read from field 'java.lang.String dev.harbor.Booking.name' on a null object reference",
      "the clinic can't open and won't close", "Index 4 out of bounds for length 3",
    }) assertEquals(s, Scrub.text(s));
  }

  @Test
  public void namesAPathByItsShape() {
    assertEquals("/v2/clinics/:id/bookings", Scrub.route("/v2/clinics/8812/bookings?day=mon"));
    assertEquals("/p/:id", Scrub.route("/p/0b1f7a52-6d1e-4c7a-9b51-2f0c9d3f7a11"));
    assertEquals("/users/:id/photo", Scrub.route("/users/ada%40clinic.org/photo"));
    assertEquals("/insurance-card", Scrub.route("/insurance-card"));
    assertEquals("/", Scrub.route(null));
    assertEquals("/", Scrub.route("//"));
  }

  @Test
  public void givesAStackTheCallerFirstWithTheAppsOwnFramesMarked() throws Exception {
    JSONObject e = new JSONObject();
    Frames.put(e, new StackTraceElement[] {
      new StackTraceElement("dev.harbor.Clinic", "saveCard", "Clinic.kt", 27),
      new StackTraceElement("dev.genclass.GenClass", "measure", "GenClass.java", 9),
      new StackTraceElement("android.os.Handler", "post", "Handler.java", -2),
    });
    JSONArray f = e.getJSONArray("frames");
    assertEquals("android.os.Handler.post", f.getJSONObject(0).getString("fn"));
    assertFalse(f.getJSONObject(0).has("line"));
    assertFalse(f.getJSONObject(1).has("app"));
    assertEquals("dev/harbor/Clinic.kt", f.getJSONObject(2).getString("file"));
    assertEquals(27, f.getJSONObject(2).getInt("line"));
    assertTrue(f.getJSONObject(2).getBoolean("app"));
    assertFalse(e.has("debugIds"));
  }

  @Test
  public void namesTheBuildOfARenamedStack() throws Exception {
    JSONObject e = new JSONObject();
    String id = "e9e28016d783ebf5b5aaedfe9f0fab38aee7deaedbc84080417706364abe52e8";
    StackTraceElement[] deep = new StackTraceElement[90];
    for (int i = 0; i < 90; i++) deep[i] = new StackTraceElement("a.b", "c" + i, "r8-map-id-" + id, i + 1);
    Frames.put(e, deep);
    assertEquals("e9e28016-d783-ebf5-b5aa-edfe9f0fab38", e.getJSONObject("debugIds").getString("classes.dex"));
    assertEquals(Frames.MAX, e.getJSONArray("frames").length());
    // the ones nearest the raise
    assertEquals("a.b.c0", e.getJSONArray("frames").getJSONObject(Frames.MAX - 1).getString("fn"));
    assertEquals("classes.dex", e.getJSONArray("frames").getJSONObject(0).getString("file"));
    assertEquals("ab12cd30-0000-0000-0000-000000000000", Frames.uuid("ab12cd3"));
    assertNull(Frames.uuid("Unknown Source"));
    assertNull(Frames.uuid("abc"));
  }

  @Test
  public void findsTheBuildInTheAppsCodeFile() throws Exception {
    File apk = File.createTempFile("app", ".apk");
    apk.deleteOnExit();
    byte[] junk = new byte[70_000];
    try (ZipOutputStream z = new ZipOutputStream(new FileOutputStream(apk))) {
      z.putNextEntry(new ZipEntry("res/a.txt"));
      z.write("\"pg-map-id\":\"0000000\"".getBytes(StandardCharsets.UTF_8));
      z.putNextEntry(new ZipEntry("classes2.dex"));
      z.write(junk);
      z.write("\"pg-~~R8{\"compilation-mode\":\"release\",\"pg-map-id\":\"ab12cd34ef\",\"version\":\"9.5.29\"}".getBytes(StandardCharsets.UTF_8));
    }
    assertEquals("ab12cd34ef", Frames.marker(apk));
    assertNull(Frames.marker(new File("none.apk")));
  }

  @Test
  public void saysWhatWentWrongInsideWhatAndroidWrapped() throws Exception {
    IllegalStateException real = new IllegalStateException("the clinic is closed");
    RuntimeException wrapped = new RuntimeException("Unable to start activity ComponentInfo{...}", real);
    wrapped.setStackTrace(new StackTraceElement[] {new StackTraceElement("android.app.ActivityThread", "performLaunchActivity", "ActivityThread.java", 4280)});
    assertEquals("the clinic is closed", Client.describe(wrapped).getString("message"));
    // an error the app's own code wrapped is the app's own words
    wrapped.setStackTrace(new StackTraceElement[] {new StackTraceElement("dev.harbor.Clinic", "open", "Clinic.kt", 5)});
    assertEquals("RuntimeException", Client.describe(wrapped).getString("type"));
    // one that goes in circles ends
    RuntimeException a = new RuntimeException("a"), b = new RuntimeException("b", a);
    a.initCause(b);
    a.setStackTrace(new StackTraceElement[0]);
    b.setStackTrace(new StackTraceElement[0]);
    assertEquals("RuntimeException", Client.describe(a).getString("type"));
    assertEquals("A value was null where the code needs one", Client.describe(new NullPointerException()).getString("message"));
    assertEquals("A value was null where the code needs one", Client.describe(new NullPointerException("Attempt to invoke virtual method 'java.lang.Class java.lang.Object.getClass()' on a null object reference")).getString("message"));
    assertEquals("photo", Client.describe(new NullPointerException("photo")).getString("message"));
  }
}

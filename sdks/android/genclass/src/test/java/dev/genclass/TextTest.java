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
    assertEquals("open ~.db: no such file", Scrub.text("open /data/user/0/dev.harbor/files/ada.db: no such file"));
    assertEquals("two lines", Scrub.text("two\nlines"));
    assertEquals(300, Scrub.text(new String(new char[900]).replace('\0', 'a')).length());
    assertEquals("a", Scrub.cut("a\uD83D\uDE00", 2));
    assertEquals("", Scrub.text(null));
  }

  /** The same table the Apple kit is tested with. */
  @Test
  public void cleansTextTheWayTheAppleKitDoes() throws Exception {
    File table = new File("../../scrub.json");
    JSONObject all = new JSONObject(new String(Transport.read(table), StandardCharsets.UTF_8));
    for (String kind : new String[] {"message", "text", "route", "host"}) {
      JSONArray cases = all.getJSONArray(kind);
      for (int i = 0; i < cases.length(); i++) {
        String in = cases.getJSONArray(i).getString(0);
        String out = kind.equals("message") ? Scrub.message(in) : kind.equals("text") ? Scrub.text(in) : kind.equals("route") ? Scrub.route(in) : Scrub.host(in);
        assertEquals(kind + ": " + in, cases.getJSONArray(i).getString(1), out);
      }
    }
    assertEquals("[hidden]", Scrub.value("user_password", 1234));
    assertEquals(12, Scrub.value("rows", 12));
  }

  @Test
  public void takesNoTimeForAnyText() {
    String[] parts = {"'", "\"", "a'", "/Users/a b", "1 ", "Value ", "at index 1: ", "x.y", "\u201c", "Key ", "{a.b/", "a.b.", " but was "};
    long from = System.nanoTime();
    for (String p : parts) {
      StringBuilder s = new StringBuilder();
      while (s.length() < 2000) s.append(p);
      Scrub.message(s.toString());
    }
    long ms = (System.nanoTime() - from) / 1_000_000;
    assertTrue(ms + " ms", ms < 1000);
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

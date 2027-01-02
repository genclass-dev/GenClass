package dev.genclass;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.junit.Test;

/** What is known of a run that could not speak for itself: its own file, and what Android keeps of a freeze and a native crash. */
public class EndTest {
  private static File file() throws Exception {
    File f = File.createTempFile("run", "");
    f.deleteOnExit();
    return f;
  }

  @Test
  public void aRunIsReadBackFromItsFile() throws Exception {
    File f = file();
    Run r = new Run();
    r.pid = 4242;
    r.started = 1000;
    r.release = "Harbor@2.4.0+118";
    r.screen = "Carte d'assurance été";
    r.active = true;
    // before the file is there
    r.crumb("nav", "Bookings", 0, -1, 1000);
    r.open(f);
    for (int i = 0; i < 40; i++) r.crumb("request", "GET /v2/bookings/" + i, 200, 12, 2000 + i);
    r.beat(5000);
    r.save();
    assertEquals("all of it is on the disk before it is used", 8192, f.length());
    r.build = "ab12cd34";
    r.save();
    r.close();
    Run was = Run.read(f);
    assertNotNull(was);
    assertEquals(r.sid, was.sid);
    assertEquals("Carte d'assurance été", was.screen);
    assertEquals(4242, was.pid);
    assertEquals("ab12cd34", was.build);
    assertEquals(5000, was.beat);
    assertTrue(was.active);
    assertFalse(was.crashed);
    JSONArray c = was.crumbs(3000);
    assertEquals(30, c.length());
    assertEquals("GET /v2/bookings/10", c.getJSONObject(0).getString("label"));
    assertEquals("GET /v2/bookings/39", c.getJSONObject(29).getString("label"));
    assertEquals(961, c.getJSONObject(29).getInt("ago"));
    assertEquals(200, c.getJSONObject(29).getInt("status"));
    assertEquals(r.crumbs(3000).toString(), c.toString());
  }

  @Test
  public void aBrokenFileIsNoRun() throws Exception {
    File f = file();
    assertNull(Run.read(f));
    try (RandomAccessFile x = new RandomAccessFile(f, "rw")) {
      x.setLength(8192);
    }
    assertNull(Run.read(f));
    byte[] junk = new byte[8192];
    new java.util.Random(7).nextBytes(junk);
    java.nio.ByteBuffer b = java.nio.ByteBuffer.wrap(junk);
    b.putInt(0, 0x47434131);
    Run r = Run.read(b);
    assertNotNull(r.crumbs(0));
  }

  @Test
  public void aCutStringIsNeverHalfACharacter() throws Exception {
    File f = file();
    Run r = new Run();
    r.release = new String(new char[80]).replace("\0", "é");
    r.open(f);
    r.close();
    assertEquals(new String(new char[63]).replace("\0", "é"), Run.read(f).release);
  }

  private static final String ANR =
      "\n----- pid 4242 at 2026-12-29 04:34:19 -----\nCmd line: dev.harbor\n\n\"Signal Catcher\" daemon prio=10 tid=5 Runnable\n  at x.y(Z.java:1)\n\n"
          + "\"main\" prio=5 tid=1 Blocked\n  | group=\"main\" sCount=1 ucsCount=0 flags=1 obj=0x71 self=0xb4\n  | held mutexes=\n"
          + "  native: #00 pc 0004e5ac  /apex/com.android.runtime/lib64/bionic/libc.so (syscall+28)\n"
          + "  at dev.harbor.Clinic.export(Clinic.kt:41)\n  - waiting to lock <0x0c> (a java.lang.Object) held by thread 12\n"
          + "  at a.b.<init>(r8-map-id-ab12:7)\n  at java.lang.reflect.Method.invoke(Native method)\n\n\"other\" prio=5 tid=2 Waiting\n  at not.This.one(N.java:1)\n";

  @Test
  public void theMainThreadIsFoundInWhatAndroidKeepsOfAFreeze() {
    Exits.Main m = Exits.main(ANR);
    assertEquals(3, m.stack.size());
    assertEquals("dev.harbor.Clinic", m.stack.get(0).getClassName());
    assertEquals(41, m.stack.get(0).getLineNumber());
    assertEquals("<init>", m.stack.get(1).getMethodName());
    assertEquals("r8-map-id-ab12", m.stack.get(1).getFileName());
    assertEquals(-1, m.stack.get(2).getLineNumber());
    assertTrue(m.waits);
    assertNull(Exits.main("no threads here"));
    assertEquals(0, Exits.main("\"main\" prio=5").stack.size());
  }

  // ---- a protocol buffer, by hand

  private static byte[] number(int field, long v) {
    ByteArrayOutputStream o = new ByteArrayOutputStream();
    write(o, field << 3);
    write(o, v);
    return o.toByteArray();
  }

  private static void write(ByteArrayOutputStream o, long v) {
    while ((v & ~0x7FL) != 0) {
      o.write((int) (v & 0x7F) | 0x80);
      v >>>= 7;
    }
    o.write((int) v);
  }

  private static byte[] part(int field, byte[]... of) {
    ByteArrayOutputStream in = new ByteArrayOutputStream(), o = new ByteArrayOutputStream();
    for (byte[] b : of) in.write(b, 0, b.length);
    write(o, (field << 3) | 2);
    write(o, in.size());
    o.write(in.toByteArray(), 0, in.size());
    return o.toByteArray();
  }

  private static byte[] text(int field, String s) {
    return part(field, s.getBytes(StandardCharsets.UTF_8));
  }

  private static byte[] join(byte[]... of) {
    ByteArrayOutputStream o = new ByteArrayOutputStream();
    for (byte[] b : of) o.write(b, 0, b.length);
    return o.toByteArray();
  }

  @Test
  public void aNativeCrashIsReadFromAndroidsOwnReport() throws Exception {
    byte[] thread = part(2, number(1, 77), text(2, "main"),
        part(4, number(1, 0x1a0), text(4, "clinic::save(Card*)"), text(6, "/data/app/~~x==/dev.harbor-1/lib/arm64/libclinic.so")),
        part(4, number(1, 0x9f), text(6, "/apex/com.android.art/lib64/libart.so")));
    byte[] all = join(number(5, 70), number(6, 77), part(16, number(1, 78), part(2, part(4, text(4, "wrong")))), part(16, number(1, 77), thread),
        part(10, number(1, 11), text(2, "SIGSEGV"), number(9, 8)));
    Tombstone t = new Tombstone(all);
    assertEquals("Bad memory access", t.type());
    assertEquals("The app used an object that does not exist", t.message());
    JSONArray f = t.frames("dev.harbor");
    assertEquals(2, f.length());
    assertEquals("0x9f", f.getJSONObject(0).getString("fn"));
    assertEquals("clinic::save(Card*)", f.getJSONObject(1).getString("fn"));
    assertEquals("libclinic.so", f.getJSONObject(1).getString("file"));
    assertTrue(f.getJSONObject(1).getBoolean("app"));
    assertFalse(f.getJSONObject(0).has("app"));
    // what a program said when it stopped itself
    Tombstone a = new Tombstone(join(part(10, number(1, 6)), text(14, "the card has no photo")));
    assertEquals("Abort: the card has no photo", a.type() + ": " + a.message());
    // cut anywhere it is still something
    for (int n = 0; n < all.length; n++) new Tombstone(java.util.Arrays.copyOf(all, n)).message();
  }
}

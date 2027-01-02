package dev.genclass;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.zip.GZIPInputStream;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** What waits in files and when it is sent, against a server of this test's own. */
public class TransportTest {
  @Rule public final TemporaryFolder folder = new TemporaryFolder();
  private final List<String> got = new ArrayList<>();
  private final List<String> keys = new ArrayList<>();
  private ServerSocket server;
  private volatile int answer = 202;
  private volatile String after;
  private volatile CountDownLatch slow;
  private String at;
  private File dir;

  @Before
  public void start() throws Exception {
    server = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
    Thread s = new Thread(() -> {
      while (!server.isClosed()) {
        try (Socket x = server.accept()) {
          serve(x);
        } catch (Exception e) {
          // closed
        }
      }
    });
    s.setDaemon(true);
    s.start();
    at = "http://127.0.0.1:" + server.getLocalPort() + "/api/";
    dir = new File(folder.getRoot(), "queue");
  }

  @After
  public void stop() throws Exception {
    server.close();
  }

  private void serve(Socket x) throws Exception {
    DataInputStream in = new DataInputStream(x.getInputStream());
    StringBuilder head = new StringBuilder();
    while (head.indexOf("\r\n\r\n") < 0) head.append((char) in.readUnsignedByte());
    int length = 0;
    for (String l : head.toString().split("\r\n")) {
      if (l.toLowerCase().startsWith("content-length: ")) length = Integer.parseInt(l.substring(16));
      if (l.toLowerCase().startsWith("authorization: ")) keys.add(l.substring(15));
    }
    byte[] body = new byte[length];
    in.readFully(body);
    got.add(new String(Transport.read(new GZIPInputStream(new ByteArrayInputStream(body)), 1 << 20), "UTF-8"));
    if (slow != null) slow.await(5, TimeUnit.SECONDS);
    String said = "{\"dropped\":[\"spans\"]}";
    x.getOutputStream().write(("HTTP/1.1 " + answer + " x\r\ncontent-length: " + said.length() + "\r\nconnection: close\r\n" + (after == null ? "" : "retry-after: " + after + "\r\n") + "\r\n" + said).getBytes("UTF-8"));
    x.getOutputStream().flush();
  }

  private int waiting() {
    File[] all = dir.listFiles();
    return all == null ? 0 : all.length;
  }

  private static JSONObject body(int n) throws Exception {
    return new JSONObject().put("n", n);
  }

  @Test
  public void sendsWhatWaitsInOrderAndForgetsIt() throws Exception {
    Transport t = new Transport(at, "gc_key", dir);
    for (int i = 0; i < 3; i++) t.keep(body(i));
    assertEquals(3, waiting());
    // a new start of the app finds what the last one left
    assertEquals(0, new Transport(at, "gc_key", dir).send());
    assertEquals("[{\"n\":0}, {\"n\":1}, {\"n\":2}]", got.toString());
    assertEquals("Bearer gc_key", keys.get(0));
    assertEquals(0, waiting());
  }

  @Test
  public void waitsAsLongAsTheServerAsksAlsoWhenTheAppIsOpened() throws Exception {
    Transport t = new Transport(at, "gc_key", dir);
    for (int i = 0; i < 3; i++) t.keep(body(i));
    answer = 429;
    after = "60";
    near(60_000, t.send());
    assertEquals("one try, not one for each file", 1, got.size());
    t.opened();
    long left = t.send();
    assertTrue("" + left, left > 55_000 && left <= 65_000);
    assertEquals(1, got.size());
    assertEquals(3, waiting());
  }

  @Test
  public void waitsLongerEachTimeNobodyAnswersAndTriesAgainWhenTheAppIsOpened() throws Exception {
    int port = server.getLocalPort();
    server.close();
    Transport t = new Transport("http://127.0.0.1:" + port + "/api", "gc_key", dir);
    t.keep(body(1));
    long[] waits = new long[10];
    for (int i = 0; i < waits.length; i++) {
      waits[i] = t.send();
      t.opened();
    }
    near(30_000, waits[0]);
    near(60_000, waits[1]);
    near(960_000, waits[5]);
    near(3_600_000, waits[9]);
    assertEquals(1, waiting());
  }

  /** Up to five seconds later, so that not every phone comes at the same moment. */
  private static void near(long want, long is) {
    assertTrue(want + " or a little more, not " + is, is >= want && is < want + 5000);
  }

  @Test
  public void sendsHowARunEndedFirstAndKeepsItWhenOthersHaveToGo() throws Exception {
    Transport t = new Transport(at, "gc_key", dir);
    t.keep(body(100), true);
    for (int i = 0; i < 60; i++) t.keep(body(i));
    t.keep(body(101), true);
    assertEquals(0, t.send(true));
    assertEquals("[{\"n\":100}, {\"n\":101}]", got.toString());
    assertEquals(0, t.send());
    assertEquals(40, got.size());
    assertEquals("{\"n\":22}", got.get(2));
  }

  @Test
  public void sendsAgainWhatAProcessThatIsGoneHadTaken() throws Exception {
    Transport t = new Transport(at, "gc_key", dir);
    t.keep(body(1));
    File f = dir.listFiles()[0];
    // no process has the number 0
    assertTrue(f.renameTo(new File(f.getPath() + ".0")));
    assertEquals(0, t.send());
    assertEquals(1, got.size());
    assertEquals(0, waiting());
  }

  @Test
  public void aSecondStartLeavesAloneWhatTheFirstIsStillSending() throws Exception {
    new Transport(at, "gc_key", dir).keep(body(1));
    slow = new CountDownLatch(1);
    Thread first = new Thread(() -> new Transport(at, "gc_key", dir).send());
    first.start();
    for (int i = 0; i < 500 && got.isEmpty(); i++) Thread.sleep(10);
    assertEquals(1, got.size());
    assertEquals(0, new Transport(at, "gc_key", dir).send());
    slow.countDown();
    first.join(5000);
    assertEquals("[{\"n\":1}]", got.toString());
    assertEquals(0, waiting());
  }

  @Test
  public void aFullPhoneSaysSoAndLeavesNothingHalfWritten() throws Exception {
    Transport t = new Transport(at, "gc_key", dir);
    assertTrue(dir.mkdirs() && dir.setWritable(false));
    try {
      t.keep(body(1), true);
      fail("kept without a place for it");
    } catch (Transport.Full e) {
      // as it should
    } finally {
      dir.setWritable(true);
    }
    assertEquals(0, waiting());
    // what has no file goes from memory, and waits as the others do
    assertEquals(0, t.send(body(2)));
    assertEquals("[{\"n\":2}]", got.toString());
    answer = 503;
    after = "60";
    near(60_000, t.send(body(3)));
    assertTrue(t.send(body(3)) > 55_000);
    assertEquals(2, got.size());
  }

  @Test
  public void throwsAwayWhatIsRefusedForGood() throws Exception {
    Transport t = new Transport(at, "gc_key", dir);
    t.keep(body(1));
    t.keep(body(2));
    answer = 401;
    assertEquals(0, t.send());
    assertEquals(0, waiting());
  }

  @Test
  public void keepsFortyAndNothingOldOrHalfWritten() throws Exception {
    Transport t = new Transport(at, "gc_key", dir);
    for (int i = 0; i < 45; i++) t.keep(body(i));
    for (String name : new String[] {"0000000000001-0001-abc.gz", "0000000000002-0001-abc.part", "nonsense"}) {
      try (FileOutputStream f = new FileOutputStream(new File(dir, name))) {
        f.write(1);
      }
    }
    assertEquals(0, t.send());
    assertEquals(40, got.size());
    assertEquals("{\"n\":5}", got.get(0));
    assertEquals(0, waiting());
  }
}

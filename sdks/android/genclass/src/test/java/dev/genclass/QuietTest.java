package dev.genclass;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.fail;

import java.io.IOException;
import org.junit.Test;

/** An app where GenClass never started, or has no key: every call does nothing, and nothing of the app's is touched. */
public class QuietTest {
  @Test
  public void everyCallIsSafeWithoutAStart() throws Exception {
    GenClass.report(new IllegalStateException("x"));
    GenClass.report(null);
    GenClass.log("a line");
    GenClass.log(null, null);
    GenClass.screen("Bookings");
    GenClass.count("orders");
    GenClass.gauge("queue", 3);
    GenClass.request("GET", "not an address at all", 500, 3);
    GenClass.start(null, "gc_HarborExampleKey000000");
    GenClass.start(null, null);
    GenClass.stop();
    GenClass.begin("work").close();
    GenClass.begin(null).close();
    assertEquals("done", GenClass.measure("work", () -> "done"));
  }

  @Test
  public void anErrorInsideAMeasurementIsTheAppsOwn() {
    IOException own = new IOException("no slot");
    try {
      GenClass.measure("work", () -> {
        throw own;
      });
      fail();
    } catch (Exception e) {
      assertSame(own, e);
    }
  }
}

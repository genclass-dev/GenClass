// The app coming and going, its activities, and the memory running short.

package dev.genclass;

import android.app.Activity;
import android.app.ActivityManager;
import android.app.Application;
import android.content.ComponentCallbacks;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.os.SystemClock;
import java.util.Collections;
import java.util.Set;
import java.util.WeakHashMap;

final class Lifecycle implements Application.ActivityLifecycleCallbacks, ComponentCallbacks {
  private final Client client;
  /** Activities on screen whose start was seen: GenClass may have started later than the first of them. */
  private final Set<Activity> shown = Collections.newSetFromMap(new WeakHashMap<>());
  private boolean opening;

  Lifecycle(Client client) {
    this.client = client;
  }

  void install() {
    client.app.registerActivityLifecycleCallbacks(this);
    client.app.registerComponentCallbacks(this);
    // started for a screen, not for a job, a push message or a widget
    ActivityManager.RunningAppProcessInfo me = new ActivityManager.RunningAppProcessInfo();
    ActivityManager.getMyMemoryState(me);
    opening = me.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND;
    // started from code while a screen is already there, after a question about consent for one: no activity will say so
    if (opening) {
      new Handler(Looper.getMainLooper()).post(() -> {
        if (shown.isEmpty() && client == Client.shared) client.active();
      });
    }
  }

  void uninstall() {
    client.app.unregisterActivityLifecycleCallbacks(this);
    client.app.unregisterComponentCallbacks(this);
  }

  @Override
  public void onActivityStarted(Activity a) {
    boolean first = shown.isEmpty();
    shown.add(a);
    if (first) client.active();
  }

  @Override
  public void onActivityResumed(Activity a) {
    try {
      if (opening && Build.VERSION.SDK_INT >= 24) {
        long ms = SystemClock.uptimeMillis() - Process.getStartUptimeMillis();
        if (ms > 0 && ms < 60_000) client.opened(System.currentTimeMillis() - ms, ms);
      }
      opening = false;
      if (client.options.screens) client.screen(name(a));
    } catch (Throwable t) {
      Client.lost("screen", t);
    }
  }

  @Override
  public void onActivityStopped(Activity a) {
    // turning the phone makes the activity again: the app did not go anywhere
    if (shown.remove(a) && shown.isEmpty() && !a.isChangingConfigurations()) client.background();
  }

  /** {@code BookingActivity} is {@code Booking}. Activities keep their names in a release build: the manifest has them. */
  static String name(Activity a) {
    String n = a.getClass().getSimpleName();
    return n.endsWith("Activity") && n.length() > 8 ? n.substring(0, n.length() - 8) : n;
  }

  @Override
  public void onLowMemory() {
    client.lowMemory();
  }

  @Override
  public void onConfigurationChanged(Configuration c) {}

  @Override
  public void onActivityCreated(Activity a, Bundle b) {}

  @Override
  public void onActivityPaused(Activity a) {}

  @Override
  public void onActivitySaveInstanceState(Activity a, Bundle b) {}

  @Override
  public void onActivityDestroyed(Activity a) {}
}

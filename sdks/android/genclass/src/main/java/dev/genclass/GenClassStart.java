// Starts GenClass before any of the app's own code, when the app's manifest names its project key. Android makes an
// app's providers before it calls Application.onCreate, so a crash there is seen too. It provides nothing.

package dev.genclass;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;

/** Named in the kit's manifest; an app never uses it. */
public final class GenClassStart extends ContentProvider {
  @Override
  public boolean onCreate() {
    try {
      Context c = getContext();
      if (c == null) return false;
      Bundle m = c.getPackageManager().getApplicationInfo(c.getPackageName(), PackageManager.GET_META_DATA).metaData;
      String key = m == null ? null : m.getString("dev.genclass.key");
      if (key == null) {
        if ((c.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) Log.i("GenClass", "no dev.genclass.key in <application> of the manifest: nothing is recorded unless the app calls GenClass.start");
        return false;
      }
      GenClass.Options o = new GenClass.Options();
      o.manifest = true;
      o.endpoint = m.getString("dev.genclass.endpoint", o.endpoint);
      o.environment = m.getString("dev.genclass.environment");
      o.service = m.getString("dev.genclass.service");
      o.debug = m.getBoolean("dev.genclass.debug", false);
      GenClass.start(c, key, o);
    } catch (Throwable t) {
      Client.lost("start", t);
    }
    return false;
  }

  @Override
  public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) {
    return null;
  }

  @Override
  public String getType(Uri uri) {
    return null;
  }

  @Override
  public Uri insert(Uri uri, ContentValues values) {
    return null;
  }

  @Override
  public int delete(Uri uri, String selection, String[] args) {
    return 0;
  }

  @Override
  public int update(Uri uri, ContentValues values, String selection, String[] args) {
    return 0;
  }
}

package com.wizzer.pary;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

/**
 * Проверка геозоны для фонового напоминания или уведомления о прибытии:
 * будит устройство, берёт последнюю известную или новую точку и сообщает,
 * рядом ли студент с университетом. Если разрешения нет или точку получить
 * не удалось — напоминание не показывается, а distanceMeters = -1.
 */
public final class LocationGate {

    public interface Callback {
        void onResult(boolean inside);
    }

    public interface DistanceCallback {
        void onResult(boolean inside, float distanceMeters);
    }

    // BroadcastReceiver (goAsync) живёт ограниченное время — укладываемся в 9 секунд.
    private static final long TIMEOUT_MS = 9000;
    private static final long LAST_KNOWN_MAX_AGE_MS = 600000;

    private LocationGate() {}

    public static boolean hasPermission(Context ctx) {
        if (Build.VERSION.SDK_INT < 23) return true;
        boolean fine = ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean coarse = ctx.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        return fine || coarse;
    }

    private static float distanceMeters(Location loc, double lat, double lon) {
        if (loc == null) return -1f;
        float[] res = new float[1];
        Location.distanceBetween(loc.getLatitude(), loc.getLongitude(), lat, lon, res);
        return res[0];
    }

    public static void check(final Context ctx, final double lat, final double lon,
                             final double radius, final Callback cb) {
        checkDistance(ctx, lat, lon, radius, new DistanceCallback() {
            @Override
            public void onResult(boolean inside, float distanceMeters) {
                cb.onResult(inside);
            }
        });
    }

    public static void checkDistance(final Context ctx, final double lat, final double lon,
                                     final double radius, final DistanceCallback cb) {
        if (!hasPermission(ctx)) { cb.onResult(false, -1f); return; }
        final LocationManager lm = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
        if (lm == null) { cb.onResult(false, -1f); return; }

        // 1) Свежая последняя известная точка — отвечаем сразу.
        Location best = null;
        try {
            String[] providers = new String[]{
                    LocationManager.GPS_PROVIDER,
                    LocationManager.NETWORK_PROVIDER,
                    LocationManager.PASSIVE_PROVIDER
            };
            for (String p : providers) {
                try {
                    Location l = lm.getLastKnownLocation(p);
                    if (l != null && (best == null || l.getTime() > best.getTime())) best = l;
                } catch (Exception ignored) {}
            }
        } catch (Exception ignored) {}
        if (best != null && System.currentTimeMillis() - best.getTime() < LAST_KNOWN_MAX_AGE_MS) {
            float dist = distanceMeters(best, lat, lon);
            cb.onResult(dist >= 0f && dist <= radius, dist);
            return;
        }

        // 2) Иначе ждём одну точку от GPS или сети (не дольше 9 секунд).
        final Handler handler = new Handler(Looper.getMainLooper());
        final boolean[] done = {false};
        final LocationListener listener = new LocationListener() {
            @Override
            public void onLocationChanged(Location location) {
                if (done[0]) return;
                done[0] = true;
                try { lm.removeUpdates(this); } catch (Exception ignored) {}
                handler.removeCallbacksAndMessages(null);
                float dist = distanceMeters(location, lat, lon);
                cb.onResult(dist >= 0f && dist <= radius, dist);
            }

            @Override
            public void onStatusChanged(String provider, int status, Bundle extras) {}

            @Override
            public void onProviderEnabled(String provider) {}

            @Override
            public void onProviderDisabled(String provider) {}
        };

        final Runnable timeout = new Runnable() {
            @Override
            public void run() {
                if (done[0]) return;
                done[0] = true;
                try { lm.removeUpdates(listener); } catch (Exception ignored) {}
                cb.onResult(false, -1f);
            }
        };
        handler.postDelayed(timeout, TIMEOUT_MS);

        boolean requested = false;
        try {
            String[] providers = new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER};
            for (String p : providers) {
                try {
                    if (lm.isProviderEnabled(p)) {
                        lm.requestLocationUpdates(p, 0L, 0f, listener, Looper.getMainLooper());
                        requested = true;
                    }
                } catch (Exception ignored) {}
            }
        } catch (Exception ignored) {}
        if (!requested) {
            handler.removeCallbacks(timeout);
            timeout.run();
        }
    }
}

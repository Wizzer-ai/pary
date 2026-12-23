package com.wizzer.pary;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class AlarmReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        final Context appCtx = context.getApplicationContext();
        final String rawId = intent.getStringExtra("id");
        final String id = rawId == null || rawId.isEmpty() ? "pary" : rawId;
        final String title = intent.hasExtra("title") ? intent.getStringExtra("title") : "Напоминание";
        final String body = intent.getStringExtra("body");
        final String finalTitle = title == null || title.isEmpty() ? "Напоминание" : title;
        final String finalBody = body == null ? "" : body;

        boolean hasGeo = intent.getBooleanExtra("hasGeo", false);
        double lat = intent.getDoubleExtra("geoLat", 0);
        double lon = intent.getDoubleExtra("geoLon", 0);
        double radius = intent.getDoubleExtra("geoRadius", 0);

        if (!hasGeo || radius <= 0) {
            NotificationHelper.show(appCtx, id, finalTitle, finalBody);
            return;
        }

        // Напоминания о парах показываем только рядом с университетом.
        final PendingResult pending = goAsync();
        final boolean[] finished = {false};
        final Runnable finish = new Runnable() {
            @Override
            public void run() {
                if (finished[0]) return;
                finished[0] = true;
                try { pending.finish(); } catch (Exception ignored) {}
            }
        };
        LocationGate.check(appCtx, lat, lon, radius, new LocationGate.Callback() {
            @Override
            public void onResult(boolean inside) {
                try {
                    if (inside) NotificationHelper.show(appCtx, id, finalTitle, finalBody);
                } finally {
                    finish.run();
                }
            }
        });
    }
}

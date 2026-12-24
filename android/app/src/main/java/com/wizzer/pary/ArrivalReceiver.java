package com.wizzer.pary;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import org.json.JSONObject;

/**
 * Будильник фоновой проверки геозоны прибытия к университету.
 * Показывает уведомление «Вы прибыли к университету» при входе в радиус
 * и перепланирует следующую проверку.
 */
public class ArrivalReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        final Context appCtx = context.getApplicationContext();
        final JSONObject cfg = ArrivalScheduler.currentConfig(appCtx);
        if (cfg == null) {
            ArrivalScheduler.scheduleNext(appCtx);
            return;
        }
        final double lat = cfg.optDouble("lat", 0);
        final double lon = cfg.optDouble("lon", 0);
        final double radius = cfg.optDouble("radius", 0);
        if (!(radius > 0)) {
            ArrivalScheduler.scheduleNext(appCtx);
            return;
        }

        // BroadcastReceiver живёт ограниченное время — укладываемся в 9 секунд.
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
        LocationGate.checkDistance(appCtx, lat, lon, radius, new LocationGate.DistanceCallback() {
            @Override
            public void onResult(boolean inside, float distanceMeters) {
                try {
                    ArrivalScheduler.handleResult(appCtx, inside, distanceMeters, radius);
                } finally {
                    finish.run();
                }
            }
        });
    }
}

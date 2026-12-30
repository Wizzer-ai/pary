package com.wizzer.pary;

import android.Manifest;
import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;

import org.json.JSONObject;

/**
 * Фоновая проверка геозоны прибытия к университету.
 *
 * Геозона приходит из веб-части в плане напоминаний (поле "arrival").
 * Раз в несколько минут Android будит ArrivalReceiver, тот проверяет
 * местоположение через LocationGate и при входе в радиус показывает
 * уведомление «Вы прибыли к университету». Состояние «внутри/снаружи»
 * хранится в SharedPreferences, поэтому уведомление не повторяется на
 * каждой проверке; после выхода из радиуса (с запасом 50 м) следующее
 * прибытие снова даёт уведомление.
 */
public final class ArrivalScheduler {

    private static final String PREFS = "pary_native";
    private static final String KEY_PLAN = "reminder_plan";
    private static final String KEY_INSIDE = "arrival_inside";
    private static final String KEY_LAST_AT = "arrival_last_notified_at";
    private static final String KEY_SIG = "arrival_config_sig";
    public static final String ACTION_ARRIVAL = "com.wizzer.pary.ARRIVAL";

    private static final int REQUEST_CODE = 0x4172;
    private static final long CHECK_INTERVAL_MS = 5 * 60 * 1000L;
    private static final long COOLDOWN_MS = 20 * 60 * 1000L;
    private static final long EXIT_MARGIN_M = 50L;

    private ArrivalScheduler() {}

    /** Геозона прибытия из последнего плана или null, если она выключена. */
    public static JSONObject currentConfig(Context ctx) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String json = sp.getString(KEY_PLAN, null);
        if (json == null) return null;
        try {
            JSONObject root = new JSONObject(json);
            JSONObject arrival = root.optJSONObject("arrival");
            if (arrival == null || !arrival.optBoolean("enabled", true)) return null;
            if (!arrival.has("lat") || !arrival.has("lon")) return null;
            double radius = arrival.optDouble("radius", 0);
            if (!(radius > 0)) return null;
            return arrival;
        } catch (Exception e) {
            return null;
        }
    }

    private static String configSignature(JSONObject arrival) {
        if (arrival == null || !arrival.optBoolean("enabled", true)) return "";
        if (!arrival.has("lat") || !arrival.has("lon")) return "";
        double radius = arrival.optDouble("radius", 0);
        if (!(radius > 0)) return "";
        return arrival.optDouble("lat", 0) + "," + arrival.optDouble("lon", 0) + "," + radius;
    }

    /**
     * Применяет геозону из нового плана напоминаний. При смене координат
     * или радиуса сбрасывает состояние «внутри», чтобы прибытие в новую
     * зону тоже сработало.
     */
    public static synchronized void applyPlan(Context ctx, JSONObject arrival) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String sig = configSignature(arrival);
        String prev = sp.getString(KEY_SIG, "");
        if (!sig.equals(prev)) {
            sp.edit().putString(KEY_SIG, sig).remove(KEY_INSIDE).remove(KEY_LAST_AT).apply();
        }
        refresh(ctx);
    }

    private static PendingIntent pendingIntent(Context ctx) {
        Intent intent = new Intent(ctx, ArrivalReceiver.class);
        intent.setAction(ACTION_ARRIVAL);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(ctx, REQUEST_CODE, intent, flags);
    }

    private static boolean hasLocationPermission(Context ctx) {
        if (Build.VERSION.SDK_INT < 23) return true;
        return ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || ctx.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    /** Ставит следующую проверку (или снимает её, если геозона выключена/нет разрешения). */
    public static synchronized void refresh(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = pendingIntent(ctx);
        // В сборке для Google Play фоновая геолокация не используется: отменяем
        // проверки геозоны (напоминания по времени продолжает ReminderScheduler).
        if (BuildConfig.PLAY_BUILD || !hasLocationPermission(ctx) || currentConfig(ctx) == null) {
            try { am.cancel(pi); } catch (Exception ignored) {}
            if (BuildConfig.PLAY_BUILD) { try { pi.cancel(); } catch (Exception ignored) {} }
            return;
        }
        long at = System.currentTimeMillis() + CHECK_INTERVAL_MS;
        try {
            if (Build.VERSION.SDK_INT >= 31 && !am.canScheduleExactAlarms()) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } else {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            }
        } catch (SecurityException e) {
            try { am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi); } catch (Exception ignored) {}
        } catch (Exception ignored) {}
    }

    public static void scheduleNext(Context ctx) {
        refresh(ctx);
    }

    /**
     * Результат проверки геозоны. distance &lt; 0 означает, что точку получить
     * не удалось: состояние не меняем, просто планируем следующую проверку.
     */
    public static synchronized void handleResult(Context ctx, boolean inside, float distance, double radius) {
        if (BuildConfig.PLAY_BUILD) {
            refresh(ctx);
            return;
        }
        if (distance < 0f) {
            refresh(ctx);
            return;
        }
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        boolean wasInside = sp.getBoolean(KEY_INSIDE, false);
        long now = System.currentTimeMillis();
        if (inside) {
            if (!wasInside) {
                long last = sp.getLong(KEY_LAST_AT, 0L);
                if (last == 0L || now - last >= COOLDOWN_MS) {
                    NotificationHelper.show(ctx, "arrival", "Вы прибыли к университету 🎓",
                            "Вы рядом с университетом. Хорошей учёбы!");
                    sp.edit().putLong(KEY_LAST_AT, now).apply();
                }
                sp.edit().putBoolean(KEY_INSIDE, true).apply();
            }
        } else if (wasInside && distance > radius + EXIT_MARGIN_M) {
            sp.edit().putBoolean(KEY_INSIDE, false).apply();
        }
        refresh(ctx);
    }
}

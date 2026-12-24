package com.wizzer.pary;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

public final class ReminderScheduler {

    private static final String PREFS = "pary_native";
    private static final String KEY_PLAN = "reminder_plan";
    public static final String ACTION_REMINDER = "com.wizzer.pary.REMINDER";

    private ReminderScheduler() {}

    public static synchronized void saveAndSchedule(Context ctx, String json) {
        if (json == null || json.length() > 200000) return;
        try {
            new JSONObject(json);
        } catch (Exception e) {
            return;
        }
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        cancelSaved(ctx, sp);
        sp.edit().putString(KEY_PLAN, json).apply();
        scheduleFrom(ctx, json);
    }

    public static synchronized void rescheduleSaved(Context ctx) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String json = sp.getString(KEY_PLAN, null);
        if (json == null) return;
        scheduleFrom(ctx, json);
    }

    private static void scheduleFrom(Context ctx, String json) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        long now = System.currentTimeMillis();
        try {
            JSONObject root = new JSONObject(json);
            // Геозона прибытия к университету: Android проверяет её в фоне
            // отдельным будильником, даже когда приложение закрыто.
            ArrivalScheduler.applyPlan(ctx, root.optJSONObject("arrival"));
            JSONArray arr = root.optJSONArray("reminders");
            if (arr == null) return;
            int count = 0;
            for (int i = 0; i < arr.length() && count < 200; i++) {
                JSONObject r = arr.optJSONObject(i);
                if (r == null) continue;
                String id = r.optString("id", "");
                long at = r.optLong("at", 0);
                String title = r.optString("title", "Напоминание");
                String body = r.optString("body", "");
                if (id.isEmpty() || at <= now + 5000) continue;
                JSONObject geo = r.optJSONObject("geo");
                boolean hasGeo = geo != null && geo.has("lat") && geo.has("lon") && geo.optDouble("radius", 0) > 0;
                double lat = hasGeo ? geo.optDouble("lat", 0) : 0;
                double lon = hasGeo ? geo.optDouble("lon", 0) : 0;
                double radius = hasGeo ? geo.optDouble("radius", 0) : 0;
                scheduleOne(ctx, am, id, at, title, body, hasGeo, lat, lon, radius);
                count++;
            }
        } catch (Exception ignored) {}
    }

    private static PendingIntent pendingIntent(Context ctx, String id) {
        Intent intent = new Intent(ctx, AlarmReceiver.class);
        intent.setAction(ACTION_REMINDER);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(ctx, id.hashCode(), intent, flags);
    }

    private static void scheduleOne(Context ctx, AlarmManager am, String id, long at,
                                    String title, String body,
                                    boolean hasGeo, double lat, double lon, double radius) {
        Intent intent = new Intent(ctx, AlarmReceiver.class);
        intent.setAction(ACTION_REMINDER);
        intent.putExtra("id", id);
        intent.putExtra("title", title);
        intent.putExtra("body", body);
        intent.putExtra("at", at);
        if (hasGeo) {
            intent.putExtra("hasGeo", true);
            intent.putExtra("geoLat", lat);
            intent.putExtra("geoLon", lon);
            intent.putExtra("geoRadius", radius);
        }
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getBroadcast(ctx, id.hashCode(), intent, flags);
        try {
            if (Build.VERSION.SDK_INT >= 31 && !am.canScheduleExactAlarms()) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } else {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            }
        } catch (SecurityException e) {
            try {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } catch (Exception ignored) {}
        }
    }

    private static void cancelSaved(Context ctx, SharedPreferences sp) {
        String json = sp.getString(KEY_PLAN, null);
        if (json == null) return;
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        try {
            JSONArray arr = new JSONObject(json).optJSONArray("reminders");
            if (arr == null) return;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject r = arr.optJSONObject(i);
                if (r == null) continue;
                String id = r.optString("id", "");
                if (id.isEmpty()) continue;
                PendingIntent pi = pendingIntent(ctx, id);
                am.cancel(pi);
                pi.cancel();
            }
        } catch (Exception ignored) {}
    }

    public static void scheduleTest(Context ctx, int seconds) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        int sec = Math.max(5, Math.min(3600, seconds));
        long at = System.currentTimeMillis() + sec * 1000L;
        scheduleOne(ctx, am, "test:" + at, at, "Пары", "Фоновые уведомления работают ✅", false, 0, 0, 0);
    }
}

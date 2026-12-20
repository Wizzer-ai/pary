package com.wizzer.pary;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class AlarmReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String id = intent.getStringExtra("id");
        String title = intent.getStringExtra("title");
        String body = intent.getStringExtra("body");
        NotificationHelper.show(
                context,
                id == null || id.isEmpty() ? "pary" : id,
                title == null || title.isEmpty() ? "Напоминание" : title,
                body == null ? "" : body);
    }
}

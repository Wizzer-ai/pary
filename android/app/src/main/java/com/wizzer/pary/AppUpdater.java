package com.wizzer.pary;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;

/**
 * Обновление APK по кнопке из веб-части: скачивает новый pary.apk прямо с сайта
 * (https://wizzer-ai.github.io/pary/apk/pary.apk — без аккаунта GitHub и без перехода
 * на GitHub) и передаёт его системному установщику (установка поверх старой версии,
 * данные сохраняются). Ссылки релиза GitHub оставлены для совместимости со старыми
 * версиями APK и как резерв. Полностью тихая установка на обычном Android невозможна —
 * система попросит подтверждение.
 */
final class AppUpdater {
    static final String APK_URL = "https://wizzer-ai.github.io/pary/apk/pary.apk";
    private static final String[] ALLOWED_PREFIXES = {
            "https://wizzer-ai.github.io/pary/",
            "https://github.com/Wizzer-ai/pary/releases/"
    };
    private static final int MAX_REDIRECTS = 6;
    private static final long MAX_BYTES = 80L * 1024 * 1024;
    private static final long MIN_BYTES = 1000;

    private AppUpdater() {}

    static boolean isAllowedUrl(String url) {
        if (url == null) return false;
        String u = url.trim();
        if (!u.toLowerCase(Locale.ROOT).endsWith(".apk")) return false;
        for (String prefix : ALLOWED_PREFIXES) {
            if (u.startsWith(prefix)) return true;
        }
        return false;
    }

    static String safeUrl(String url) {
        return isAllowedUrl(url) ? url.trim() : APK_URL;
    }

    static boolean canInstall(Activity activity) {
        if (Build.VERSION.SDK_INT >= 26) {
            return activity.getPackageManager().canRequestPackageInstalls();
        }
        return true;
    }

    static void openInstallPermissionSettings(Activity activity) {
        if (Build.VERSION.SDK_INT >= 26) {
            try {
                Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + activity.getPackageName()));
                activity.startActivity(intent);
                return;
            } catch (Exception ignored) {}
        }
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + activity.getPackageName()));
            activity.startActivity(intent);
        } catch (Exception ignored) {}
    }

    interface Callback {
        void onUi(Runnable action);
    }

    static void downloadAndInstall(final Activity activity, final String rawUrl, final Callback callback) {
        final String url = safeUrl(rawUrl);
        callback.onUi(() -> Toast.makeText(activity, "Загрузка обновления…", Toast.LENGTH_SHORT).show());
        Thread thread = new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                InputStream in = null;
                String current = url;
                for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
                    URL u = new URL(current);
                    if (!"https".equalsIgnoreCase(u.getProtocol())) {
                        throw new IllegalStateException("Только https");
                    }
                    conn = (HttpURLConnection) u.openConnection();
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestProperty("User-Agent", "ParyUpdater");
                    conn.setRequestProperty("Cache-Control", "no-cache");
                    int code = conn.getResponseCode();
                    if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                        String location = conn.getHeaderField("Location");
                        conn.disconnect();
                        conn = null;
                        if (location == null || location.isEmpty()) {
                            throw new IllegalStateException("Пустой редирект");
                        }
                        current = new URL(u, location).toString();
                        if (!current.toLowerCase(Locale.ROOT).startsWith("https://")) {
                            throw new IllegalStateException("Редирект не на https");
                        }
                        continue;
                    }
                    if (code != 200) {
                        throw new IllegalStateException("HTTP " + code);
                    }
                    in = new BufferedInputStream(conn.getInputStream());
                    break;
                }
                if (in == null) {
                    throw new IllegalStateException("Слишком много редиректов");
                }
                final InputStream src = in;

                File dir = new File(activity.getCacheDir(), "updates");
                if (!dir.exists() && !dir.mkdirs()) {
                    throw new IllegalStateException("Не удалось создать папку обновления");
                }
                File apk = new File(dir, "pary-update.apk");
                File tmp = new File(dir, "pary-update.apk.tmp");
                long total = 0;
                try (InputStream input = src; OutputStream out = new FileOutputStream(tmp)) {
                    byte[] buffer = new byte[16384];
                    int n;
                    while ((n = input.read(buffer)) > 0) {
                        total += n;
                        if (total > MAX_BYTES) {
                            throw new IllegalStateException("Файл слишком большой");
                        }
                        out.write(buffer, 0, n);
                    }
                    out.flush();
                } finally {
                    if (conn != null) conn.disconnect();
                }
                if (total < MIN_BYTES) {
                    throw new IllegalStateException("Пустой файл");
                }
                if (apk.exists() && !apk.delete()) {
                    throw new IllegalStateException("Не удалось заменить старый APK");
                }
                if (!tmp.renameTo(apk)) {
                    throw new IllegalStateException("Не удалось сохранить APK");
                }
                final File ready = apk;
                callback.onUi(() -> launchInstaller(activity, ready));
            } catch (Exception e) {
                if (conn != null) conn.disconnect();
                callback.onUi(() -> Toast.makeText(activity,
                        "Не удалось скачать обновление. Проверьте интернет и попробуйте ещё раз.",
                        Toast.LENGTH_LONG).show());
            }
        }, "pary-update-download");
        thread.setDaemon(true);
        thread.start();
    }

    private static void launchInstaller(Activity activity, File apk) {
        try {
            Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", apk);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.setClipData(ClipData.newRawUri("apk", uri));
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(intent);
        } catch (Exception e) {
            Toast.makeText(activity, "Не удалось открыть установщик. Скачайте APK на сайте.",
                    Toast.LENGTH_LONG).show();
        }
    }
}

package com.wizzer.pary;

import android.Manifest;
import android.app.Activity;
import android.app.ActivityManager;
import android.app.AlarmManager;
import android.app.AlertDialog;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

public class MainActivity extends Activity {

    private static final String APP_URL = "https://wizzer-ai.github.io/pary/";
    private static final int REQ_FILE = 1001;
    private static final int REQ_NOTIFICATIONS = 1002;
    private static final int REQ_LOCATION = 1003;
    private static final int REQ_BACKGROUND_LOCATION = 1004;

    private WebView webView;
    private ValueCallback<Uri[]> fileCallback;
    private boolean notificationAsked = false;
    private boolean exactAlarmAsked = false;
    private boolean backgroundDialogShown = false;
    private String pendingUpdateUrl = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        NotificationHelper.ensureChannel(this);

        webView = new WebView(this);
        // Фон WebView совпадает с фоном страницы в текущей теме: при запуске и
        // перерисовке нет белой вспышки, а прокрутка идёт по уже готовому слою.
        boolean launchNight = (getResources().getConfiguration().uiMode
                & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        webView.setBackgroundColor(Color.parseColor(launchNight ? "#0e1118" : "#f3f5fb"));
        FrameLayout root = new FrameLayout(this);
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        if (BuildConfig.PLAY_BUILD) applyPlayWindow(root);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        // Фиксированный масштаб 100% на весь экран: WebView не подгоняет и не зумит страницу.
        settings.setLoadWithOverviewMode(false);
        settings.setUseWideViewPort(false);
        settings.setTextZoom(100);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        if (Build.VERSION.SDK_INT >= 11) settings.setDisplayZoomControls(false);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setHorizontalScrollBarEnabled(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        if (Build.VERSION.SDK_INT >= 26) {
            settings.setSafeBrowsingEnabled(true);
        }
        settings.setGeolocationEnabled(true);
        // Плавная прокрутка: WebView заранее растеризует содержимое в offscreen-буфер.
        if (Build.VERSION.SDK_INT >= 23) {
            settings.setOffscreenPreRaster(true);
        }

        webView.addJavascriptInterface(new NativeBridge(), "ParyNative");
        // В прежних версиях WebView мог запомнить отказ в геолокации ещё до выдачи
        // системного разрешения — очищаем это состояние при каждом запуске.
        clearWebGeoPermission();

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleUrl(request.getUrl());
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                view.evaluateJavascript(
                        "window.__parySyncNative && window.__parySyncNative(true);" +
                        "window.__paryOnNativeResume ? window.__paryOnNativeResume() : (window.__paryUpdateNativeStatus && window.__paryUpdateNativeStatus());",
                        null);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    Toast.makeText(MainActivity.this,
                            "Нет интернета — проверьте подключение. Напоминания продолжат приходить.",
                            Toast.LENGTH_LONG).show();
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                // Разрешаем геолокацию только нашему сайту и только при выданном системном разрешении.
                // Отказ не запоминаем (retain=false): иначе WebView навсегда запомнит «нельзя»,
                // если страница спросила координаты до выдачи разрешения Android.
                boolean ours = origin != null && origin.startsWith("https://wizzer-ai.github.io");
                boolean allow = ours && hasLocationPermission();
                callback.invoke(origin, allow, allow);
                if (ours && !allow) {
                    webView.post(() -> {
                        if (hasLocationPermission() || isFinishing()) return;
                        boolean asked = getSharedPreferences("pary_native", MODE_PRIVATE)
                                .getBoolean("location_asked", false);
                        boolean rationale = Build.VERSION.SDK_INT >= 23 && (
                                shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_FINE_LOCATION)
                                        || shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_COARSE_LOCATION));
                        if (!asked || rationale) requestLocationFlow(false);
                    });
                }
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (fileCallback != null) {
                    fileCallback.onReceiveValue(null);
                }
                fileCallback = callback;
                try {
                    Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    startActivityForResult(Intent.createChooser(intent, "Выберите файл"), REQ_FILE);
                    return true;
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
            }
        });

        webView.loadUrl(APP_URL);
        askNotificationPermission();
    }

    private boolean handleUrl(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
            String host = uri.getHost();
            String path = uri.getPath();
            // APK-файл (в т.ч. apk/pary.apk на своём сайте) отдаём браузеру/системному
            // загрузчику: WebView без DownloadListener сам скачать его не может.
            boolean isApk = path != null && path.toLowerCase(java.util.Locale.ROOT).endsWith(".apk");
            if ("wizzer-ai.github.io".equalsIgnoreCase(host) && !isApk) {
                return false;
            }
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (Exception ignored) {}
            return true;
        }
        if ("mailto".equalsIgnoreCase(scheme) || "tel".equalsIgnoreCase(scheme)) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (Exception ignored) {}
            return true;
        }
        return false;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE) {
            if (fileCallback == null) return;
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    results = new Uri[count];
                    for (int i = 0; i < count; i++) {
                        results[i] = data.getClipData().getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            fileCallback.onReceiveValue(results);
            fileCallback = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    private void clearWebGeoPermission() {
        try {
            GeolocationPermissions gp = GeolocationPermissions.getInstance();
            // Очищаем решение WebView для нашего сайта во всех вариантах записи origin.
            gp.clear("https://wizzer-ai.github.io");
            gp.clear("https://wizzer-ai.github.io/");
            gp.clear(APP_URL);
        } catch (Exception ignored) {}
    }

    private static String jsonString(String value) {
        if (value == null) return "\"\"";
        return "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"")
                .replace("\n", " ").replace("\r", " ").replace("\t", " ") + "\"";
    }

    private boolean isSamsung() {
        String maker = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.trim();
        return "samsung".equalsIgnoreCase(maker);
    }

    private boolean isXiaomi() {
        String maker = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.trim();
        return "xiaomi".equalsIgnoreCase(maker) || "redmi".equalsIgnoreCase(maker)
                || "poco".equalsIgnoreCase(maker);
    }

    private boolean hasNotificationPermission() {
        return Build.VERSION.SDK_INT < 33
                || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean askNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33 && !notificationAsked && !hasNotificationPermission()) {
            notificationAsked = true;
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFICATIONS);
            return true;
        }
        return false;
    }

    /**
     * Сборка для Google Play: targetSdk 36, поэтому Android 15+ принудительно
     * включает режим «от края до края». Сами отступаем контент от системных
     * панелей и клавиатуры, чтобы масштаб 100% и раскладка не менялись.
     */
    private void applyPlayWindow(FrameLayout root) {
        boolean night = (getResources().getConfiguration().uiMode
                & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        int bg = Color.parseColor(night ? "#0e1118" : "#f3f5fb");
        root.setBackgroundColor(bg);
        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 29) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, root);
        controller.setAppearanceLightStatusBars(!night);
        controller.setAppearanceLightNavigationBars(!night);
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            return WindowInsetsCompat.CONSUMED;
        });
        ViewCompat.requestApplyInsets(root);
    }

    private boolean hasLocationPermission() {
        if (Build.VERSION.SDK_INT < 23) return true;
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasBackgroundLocationPermission() {
        // В сборке для Google Play фоновой геолокации нет.
        if (BuildConfig.PLAY_BUILD) return false;
        if (Build.VERSION.SDK_INT < 29) return hasLocationPermission();
        return hasLocationPermission()
                && checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    /**
     * Запрос геолокации из раздела «Карта»: сначала «При использовании», затем
     * «Всегда» (фоновая геолокация). При входе в приложение геолокация больше
     * не запрашивается — только по кнопке пользователя.
     */
    private void requestLocationFlow(boolean fromUser) {
        if (Build.VERSION.SDK_INT >= 23 && !hasLocationPermission()) {
            android.content.SharedPreferences prefs = getSharedPreferences("pary_native", MODE_PRIVATE);
            boolean asked = prefs.getBoolean("location_asked", false);
            boolean rationale = shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_FINE_LOCATION)
                    || shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_COARSE_LOCATION);
            if (asked && !rationale) {
                // Пользователь уже запретил геолокацию — системный диалог больше не появится.
                // На Samsung мастер ведёт прямо в настройки приложения, на остальных — через подсказку.
                if (isSamsung()) {
                    openAppSettings();
                    return;
                }
                new AlertDialog.Builder(this)
                        .setTitle("Разрешите геолокацию")
                        .setMessage("Чтобы приложение сообщало о прибытии в университет, откройте Разрешения → Местоположение и выберите «При использовании» или «Разрешить всегда».")
                        .setPositiveButton("Открыть настройки", (dialog, which) -> openAppSettings())
                        .setNegativeButton("Позже", null)
                        .show();
                return;
            }
            prefs.edit().putBoolean("location_asked", true).apply();
            requestPermissions(new String[]{
                    Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION
            }, REQ_LOCATION);
            return;
        }
        requestBackgroundLocationFlow(fromUser);
    }

    private void requestBackgroundLocationFlow(boolean fromUser) {
        // В версии из Google Play запрашивается только геолокация «При использовании».
        if (BuildConfig.PLAY_BUILD) {
            if (fromUser) Toast.makeText(this, "Геолокация уже разрешена", Toast.LENGTH_SHORT).show();
            updateJsStatus();
            return;
        }
        if (Build.VERSION.SDK_INT >= 29 && hasLocationPermission() && !hasBackgroundLocationPermission()) {
            if (Build.VERSION.SDK_INT == 29) {
                // Android 10: системный диалог позволяет сразу выбрать «Разрешить всегда».
                requestPermissions(new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION}, REQ_BACKGROUND_LOCATION);
                return;
            }
            if (isSamsung()) {
                // На Samsung шаг «Всегда» ведёт из раздела «Карта» прямо в настройки
                // приложения (openBackgroundLocationSettings), без лишнего диалога.
                updateJsStatus();
                return;
            }
            showBackgroundLocationDialog();
            return;
        }
        if (fromUser) Toast.makeText(this, "Геолокация уже разрешена", Toast.LENGTH_SHORT).show();
        updateJsStatus();
    }

    private void showBackgroundLocationDialog() {
        if (backgroundDialogShown || isFinishing()) return;
        backgroundDialogShown = true;
        new AlertDialog.Builder(this)
                .setTitle("Геолокация «Всегда»")
                .setMessage("Чтобы уведомление о прибытии в университет приходило, даже когда приложение закрыто, разрешите местоположение «Всегда»: Разрешения приложения → Местоположение → Разрешить всегда.")
                .setPositiveButton("Открыть настройки", (dialog, which) -> openAppSettings())
                .setNegativeButton("Позже", null)
                .setOnDismissListener(dialog -> backgroundDialogShown = false)
                .show();
    }

    private void maybeAskExactAlarm() {
        if (Build.VERSION.SDK_INT < 31 || exactAlarmAsked) return;
        AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
        if (am == null || am.canScheduleExactAlarms()) return;
        exactAlarmAsked = true;
        android.content.SharedPreferences prefs = getSharedPreferences("pary_native", MODE_PRIVATE);
        if (prefs.getBoolean("exact_asked", false)) return;
        prefs.edit().putBoolean("exact_asked", true).apply();
        new AlertDialog.Builder(this)
                .setTitle("Точные напоминания")
                .setMessage("Чтобы уведомления приходили вовремя, разрешите приложению точные будильники.")
                .setPositiveButton("Разрешить", (dialog, which) -> openExactAlarmSettings())
                .setNegativeButton("Позже", null)
                .show();
    }

    private void openExactAlarmSettings() {
        if (Build.VERSION.SDK_INT >= 31) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
                intent.setData(Uri.parse("package:" + getPackageName()));
                startActivity(intent);
                return;
            } catch (Exception ignored) {}
        }
        openAppSettings();
    }

    private void openAppSettings() {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + getPackageName()));
            startActivity(intent);
        } catch (Exception ignored) {}
    }

    private void openLocationSettings() {
        try {
            startActivity(new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS));
        } catch (Exception e) {
            openAppSettings();
        }
    }

    /**
     * Шаг «Всегда» мастера Samsung: на Android 10 системный диалог ещё умеет
     * выдать фоновую геолокацию, на Android 11+ её выдают только в настройках
     * приложения («Разрешения → Местоположение → Разрешить всегда»).
     */
    private void openBackgroundLocationSettings() {
        if (BuildConfig.PLAY_BUILD) {
            openAppSettings();
            return;
        }
        if (Build.VERSION.SDK_INT == 29 && hasLocationPermission() && !hasBackgroundLocationPermission()) {
            requestPermissions(new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION}, REQ_BACKGROUND_LOCATION);
            return;
        }
        openAppSettings();
    }

    private Intent samsungNeverSleepingIntent() {
        // Официальный deep link Samsung: список «Не спящие приложения» (activity_type = 2).
        Intent intent = new Intent("com.samsung.android.sm.ACTION_OPEN_CHECKABLE_LISTACTIVITY");
        intent.setPackage("com.samsung.android.lool");
        intent.putExtra("activity_type", 2);
        return intent;
    }

    private boolean canOpenSamsungNeverSleeping() {
        if (!isSamsung()) return false;
        try {
            return samsungNeverSleepingIntent().resolveActivity(getPackageManager()) != null;
        } catch (Exception e) {
            return false;
        }
    }

    private void openSamsungNeverSleeping() {
        if (isSamsung()) {
            try {
                Intent intent = samsungNeverSleepingIntent();
                if (intent.resolveActivity(getPackageManager()) != null) {
                    startActivity(intent);
                    return;
                }
            } catch (Exception ignored) {}
            Toast.makeText(this,
                    "Откройте: Батарея → Не спящие приложения → добавить «Пары»",
                    Toast.LENGTH_LONG).show();
        }
        openAppSettings();
    }

    private void openAutostartSettings() {
        if (isSamsung()) {
            openSamsungNeverSleeping();
            return;
        }
        if (!isXiaomi()) {
            openAppSettings();
            return;
        }
        try {
            Intent intent = new Intent();
            intent.setComponent(new ComponentName(
                    "com.miui.securitycenter",
                    "com.miui.permcenter.autostart.AutoStartManagementActivity"));
            startActivity(intent);
        } catch (Exception e) {
            openAppSettings();
        }
    }

    private void openBatterySettings() {
        // Прямой системный запрос «Разрешить работу в фоне?» (нет в сборке для Google Play:
        // там открывается только общий список оптимизации батареи).
        if (!BuildConfig.PLAY_BUILD && Build.VERSION.SDK_INT >= 23) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                intent.setData(Uri.parse("package:" + getPackageName()));
                startActivity(intent);
                return;
            } catch (Exception ignored) {}
        }
        try {
            startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
        } catch (Exception e) {
            openAppSettings();
        }
    }

    private void updateJsStatus() {
        if (webView == null) return;
        webView.postDelayed(() -> {
            if (webView != null) {
                webView.evaluateJavascript(
                        "window.__paryOnNativeResume ? window.__paryOnNativeResume() : (window.__paryUpdateNativeStatus && window.__paryUpdateNativeStatus());", null);
            }
        }, 400);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_NOTIFICATIONS) {
            ReminderScheduler.rescheduleSaved(this);
            maybeAskExactAlarm();
            updateJsStatus();
        } else if (requestCode == REQ_LOCATION) {
            if (hasLocationPermission()) {
                clearWebGeoPermission();
                ReminderScheduler.rescheduleSaved(this);
                requestBackgroundLocationFlow(false);
            }
            updateJsStatus();
        } else if (requestCode == REQ_BACKGROUND_LOCATION) {
            if (hasLocationPermission()) clearWebGeoPermission();
            ReminderScheduler.rescheduleSaved(this);
            updateJsStatus();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
        ReminderScheduler.rescheduleSaved(this);
        // После возврата из настроек проверяем, не выдал ли пользователь фоновую геолокацию.
        ArrivalScheduler.refresh(this);
        // Пользователь вернулся из настроек «Установка неизвестных приложений» — продолжаем обновление.
        // В сборке для Google Play обновления приходят только через Google Play.
        if (!BuildConfig.PLAY_BUILD && pendingUpdateUrl != null && AppUpdater.canInstall(this)) {
            String url = pendingUpdateUrl;
            pendingUpdateUrl = null;
            AppUpdater.downloadAndInstall(this, url, this::runOnUiThread);
        }
        updateJsStatus();
    }

    private void startAppUpdate(String url) {
        if (BuildConfig.PLAY_BUILD) return;
        final String target = AppUpdater.safeUrl(url);
        if (!AppUpdater.canInstall(this)) {
            pendingUpdateUrl = target;
            Toast.makeText(this,
                    "Разрешите установку обновлений для «Пары» и вернитесь в приложение",
                    Toast.LENGTH_LONG).show();
            AppUpdater.openInstallPermissionSettings(this);
            return;
        }
        AppUpdater.downloadAndInstall(this, target, this::runOnUiThread);
    }

    private String appVersionName() {
        try {
            android.content.pm.PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            return info.versionName == null ? "" : info.versionName;
        } catch (Exception e) {
            return "";
        }
    }

    private int appVersionCode() {
        try {
            android.content.pm.PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            if (Build.VERSION.SDK_INT >= 28) return (int) info.getLongVersionCode();
            return info.versionCode;
        } catch (Exception e) {
            return 0;
        }
    }

    @Override
    protected void onPause() {
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.removeJavascriptInterface("ParyNative");
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    public class NativeBridge {

        @JavascriptInterface
        public void setReminders(String json) {
            ReminderScheduler.saveAndSchedule(MainActivity.this, json);
        }

        @JavascriptInterface
        public void requestPermissions() {
            runOnUiThread(() -> {
                boolean asked = askNotificationPermission();
                if (!asked) maybeAskExactAlarm();
            });
        }

        @JavascriptInterface
        public void testNotification(int seconds) {
            ReminderScheduler.scheduleTest(MainActivity.this, seconds);
        }

        @JavascriptInterface
        public void showNotification(String id, String title, String body) {
            // Рассылки и новости администрации из веб-части показываем системным уведомлением.
            String key = id == null || id.isEmpty() ? "pary" : id;
            String t = title == null || title.isEmpty() ? "Пары" : title;
            String b = body == null ? "" : body;
            NotificationHelper.show(MainActivity.this, key, t, b);
        }

        @JavascriptInterface
        public void requestLocation() {
            // Координаты для карты и напоминаний через LocationManager — работает даже
            // если геолокация WebView недоступна (например, без сервисов Google).
            runOnUiThread(() -> {
                if (!hasLocationPermission()) {
                    if (webView != null) webView.evaluateJavascript(
                            "window.__paryOnNativeLocationError && window.__paryOnNativeLocationError('permission');", null);
                    return;
                }
                LocationGate.getPoint(MainActivity.this, (lat, lon, accuracy, timeMs) -> {
                    if (webView == null) return;
                    if (timeMs <= 0L) {
                        webView.evaluateJavascript(
                                "window.__paryOnNativeLocationError && window.__paryOnNativeLocationError('unavailable');", null);
                    } else {
                        String js = String.format(java.util.Locale.US,
                                "window.__paryOnNativeLocation && window.__paryOnNativeLocation(%.6f, %.6f, %d, %d);",
                                lat, lon, accuracy, timeMs);
                        webView.evaluateJavascript(js, null);
                    }
                });
            });
        }

        @JavascriptInterface
        public String getStatus() {
            boolean notifications = hasNotificationPermission();
            boolean exact = true;
            if (Build.VERSION.SDK_INT >= 31) {
                AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
                exact = am != null && am.canScheduleExactAlarms();
            }
            boolean locationOn = true;
            LocationManager lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
            if (lm != null) {
                if (Build.VERSION.SDK_INT >= 28) {
                    locationOn = lm.isLocationEnabled();
                } else {
                    locationOn = lm.isProviderEnabled(LocationManager.GPS_PROVIDER)
                            || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
                }
            } else {
                locationOn = false;
            }
            boolean samsung = isSamsung();
            boolean batteryUnrestricted = true;
            if (Build.VERSION.SDK_INT >= 23) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                batteryUnrestricted = pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
            }
            boolean backgroundRestricted = false;
            if (Build.VERSION.SDK_INT >= 28) {
                ActivityManager activityManager = (ActivityManager) getSystemService(Context.ACTIVITY_SERVICE);
                backgroundRestricted = activityManager != null && activityManager.isBackgroundRestricted();
            }
            String backgroundPermissionLabel = "";
            if (Build.VERSION.SDK_INT >= 30) {
                try {
                    CharSequence label = getPackageManager().getBackgroundPermissionOptionLabel();
                    if (label != null) backgroundPermissionLabel = label.toString();
                } catch (Exception ignored) {}
            }
            return "{\"notifications\":" + notifications + ",\"exact\":" + exact
                    + ",\"location\":" + hasLocationPermission()
                    + ",\"locationBackground\":" + hasBackgroundLocationPermission()
                    + ",\"locationOn\":" + locationOn
                    + ",\"samsung\":" + samsung
                    + ",\"batteryUnrestricted\":" + batteryUnrestricted
                    + ",\"backgroundRestricted\":" + backgroundRestricted
                    + ",\"neverSleepingSupported\":" + canOpenSamsungNeverSleeping()
                    + ",\"play\":" + BuildConfig.PLAY_BUILD
                    + ",\"backgroundPermissionLabel\":" + jsonString(backgroundPermissionLabel) + "}";
        }

        @JavascriptInterface
        public void requestLocationPermission() {
            runOnUiThread(() -> requestLocationFlow(true));
        }

        @JavascriptInterface
        public void requestStartupPermissions() {
            // Оставлено для совместимости с кэшированной веб-частью: только
            // уведомления и точные будильники. Геолокация при входе не запрашивается.
            runOnUiThread(() -> {
                boolean asked = askNotificationPermission();
                if (!asked) maybeAskExactAlarm();
            });
        }

        @JavascriptInterface
        public void openAppSettings() {
            runOnUiThread(MainActivity.this::openAppSettings);
        }

        @JavascriptInterface
        public void openLocationSettings() {
            runOnUiThread(MainActivity.this::openLocationSettings);
        }

        @JavascriptInterface
        public void openExactAlarmSettings() {
            runOnUiThread(MainActivity.this::openExactAlarmSettings);
        }

        @JavascriptInterface
        public void openAutostartSettings() {
            runOnUiThread(MainActivity.this::openAutostartSettings);
        }

        @JavascriptInterface
        public void openBatterySettings() {
            runOnUiThread(MainActivity.this::openBatterySettings);
        }

        @JavascriptInterface
        public void openBackgroundLocationSettings() {
            runOnUiThread(MainActivity.this::openBackgroundLocationSettings);
        }

        @JavascriptInterface
        public void openSamsungNeverSleeping() {
            runOnUiThread(MainActivity.this::openSamsungNeverSleeping);
        }

        @JavascriptInterface
        public String getVersion() {
            return appVersionName();
        }

        @JavascriptInterface
        public String getVersionName() {
            return appVersionName();
        }

        @JavascriptInterface
        public int getVersionCode() {
            return appVersionCode();
        }

        @JavascriptInterface
        public void installUpdate(String url) {
            // Скачивает свежий APK и открывает системный установщик (только сборка с сайта;
            // в версии для Google Play метод ничего не делает — обновления идут через Play).
            if (BuildConfig.PLAY_BUILD) return;
            runOnUiThread(() -> startAppUpdate(url));
        }
    }
}

package app.pixgram.mobile;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

public class MainActivity extends Activity {
    private static final int FILE_CHOOSER_CODE = 1001;
    private static final int PERMISSION_REQUEST_CODE = 1002;
    private static final int NOTIF_PERM_CODE = 1003;
    private static final String PREFS_NAME = "pixgram_prefs";
    private static final String KEY_SERVER_URL = "server_url";
    private static final String CALL_CHANNEL_ID = "pixgram_calls";
    private static final int CALL_NOTIF_ID = 4201;

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private PermissionRequest pendingWebPermission;
    private String currentServerUrl;

    private volatile boolean isInForeground = true;
    private volatile String activeBgCallId = null;
    private ScheduledExecutorService bgScheduler;
    private Ringtone activeRingtone;
    private Vibrator vibrator;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        currentServerUrl = prefs.getString(KEY_SERVER_URL, getString(R.string.server_url));
        vibrator = (Vibrator) getSystemService(VIBRATOR_SERVICE);

        createCallNotificationChannel();
        requestPostNotificationsIfNeeded();

        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setDatabaseEnabled(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);

        webView.addJavascriptInterface(new PixGramBridge(), "PixGramNative");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                String path = url != null ? url.getPath() : null;
                if (path != null && path.startsWith("/apk-assets/")) {
                    String rel = path.substring("/apk-assets/".length());
                    if (rel.contains("..")) return null;
                    try {
                        InputStream is = getAssets().open("packs/" + rel);
                        String mime = "application/octet-stream";
                        if (rel.endsWith(".json")) mime = "application/json";
                        else if (rel.endsWith(".png")) mime = "image/png";
                        else if (rel.endsWith(".wav")) mime = "audio/wav";
                        else if (rel.endsWith(".mp3")) mime = "audio/mpeg";
                        else if (rel.endsWith(".js")) mime = "application/javascript";
                        else if (rel.endsWith(".css")) mime = "text/css";
                        Map<String, String> hdrs = new HashMap<>();
                        hdrs.put("Access-Control-Allow-Origin", "*");
                        hdrs.put("Cache-Control", "public, max-age=31536000");
                        return new WebResourceResponse(mime, "UTF-8", 200, "OK", hdrs, is);
                    } catch (Exception ignored) {
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                String scheme = url.getScheme();
                if (!"http".equals(scheme) && !"https".equals(scheme)) {
                    return true;
                }
                String serverHost = Uri.parse(currentServerUrl).getHost();
                if (url.getHost() != null && url.getHost().equals(serverHost)) {
                    return false;
                }
                startActivity(new Intent(Intent.ACTION_VIEW, url));
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    showConnectionConfigPage();
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent intent = params.createIntent();
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(intent, FILE_CHOOSER_CODE);
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
                return true;
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
                            && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(request.getResources());
                    } else {
                        pendingWebPermission = request;
                        requestPermissions(
                                new String[]{Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO},
                                PERMISSION_REQUEST_CODE
                        );
                    }
                });
            }
        });

        webView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            if (url == null) return;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
            } catch (Exception ignored) {
            }
        });

        webView.loadUrl(currentServerUrl);
        startBackgroundCallPoller();
    }

    private void requestPostNotificationsIfNeeded() {
        if (Build.VERSION.SDK_INT >= 33) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIF_PERM_CODE);
            }
        }
    }

    private void createCallNotificationChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(
                    CALL_CHANNEL_ID,
                    "Incoming Calls",
                    NotificationManager.IMPORTANCE_HIGH
            );
            channel.setDescription("Incoming PixGram voice and video calls");
            channel.enableVibration(true);
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) nm.createNotificationChannel(channel);
        }
    }

    private void startBackgroundCallPoller() {
        if (bgScheduler != null) return;
        bgScheduler = Executors.newSingleThreadScheduledExecutor();
        bgScheduler.scheduleWithFixedDelay(() -> {
            if (isInForeground) return;
            try {
                pollCallsInBackground();
            } catch (Exception ignored) {
            }
        }, 3, 3, TimeUnit.SECONDS);
    }

    private void pollCallsInBackground() throws Exception {
        String base = currentServerUrl;
        if (base == null || base.isEmpty()) return;
        String cookie = CookieManager.getInstance().getCookie(base);
        if (cookie == null || cookie.isEmpty()) return;

        URL url = new URL(base + "/api/calls/poll?peek=1");
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(4000);
        conn.setReadTimeout(4000);
        conn.setRequestProperty("Cookie", cookie);

        if (conn.getResponseCode() != 200) {
            conn.disconnect();
            return;
        }

        StringBuilder sb = new StringBuilder();
        try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) sb.append(line);
        }
        conn.disconnect();

        JSONObject root = new JSONObject(sb.toString());
        JSONArray signals = root.optJSONArray("signals");
        if (signals == null || signals.length() == 0) {
            if (activeBgCallId != null) {
                stopNativeRingtoneAndNotification();
            }
            return;
        }

        String latestRingCallId = null;
        String callerName = null;
        String callType = "video";
        boolean cancelled = false;

        for (int i = 0; i < signals.length(); i++) {
            JSONObject sig = signals.getJSONObject(i);
            String sigType = sig.optString("signal_type", "");
            String cid = sig.optString("call_id", "");
            if ("ringing".equals(sigType)) {
                latestRingCallId = cid;
                callType = sig.optString("call_type", "video");
                JSONObject caller = sig.optJSONObject("caller");
                callerName = caller != null ? caller.optString("username", "Someone") : "Someone";
            } else if (cid.equals(activeBgCallId) && ("hangup".equals(sigType) || "reject".equals(sigType))) {
                cancelled = true;
            }
        }

        if (cancelled) {
            stopNativeRingtoneAndNotification();
            return;
        }

        if (latestRingCallId != null && !latestRingCallId.equals(activeBgCallId)) {
            activeBgCallId = latestRingCallId;
            triggerNativeRingtoneAndNotification(callerName, callType);
        } else if (activeBgCallId != null && activeRingtone != null && !activeRingtone.isPlaying()) {
            try {
                activeRingtone.play();
            } catch (Exception ignored) {
            }
        }
    }

    private void triggerNativeRingtoneAndNotification(String callerName, String callType) {
        try {
            Uri ringUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            activeRingtone = RingtoneManager.getRingtone(getApplicationContext(), ringUri);
            if (activeRingtone != null) {
                if (Build.VERSION.SDK_INT >= 21) {
                    activeRingtone.setAudioAttributes(
                            new AudioAttributes.Builder()
                                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                    .build()
                    );
                }
                activeRingtone.play();
            }
        } catch (Exception ignored) {
        }

        try {
            if (vibrator != null && vibrator.hasVibrator()) {
                long[] pattern = {0, 600, 300, 600, 900};
                if (Build.VERSION.SDK_INT >= 26) {
                    vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
                } else {
                    vibrator.vibrate(pattern, 0);
                }
            }
        } catch (Exception ignored) {
        }

        try {
            Intent openIntent = new Intent(this, MainActivity.class);
            openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
            PendingIntent pi = PendingIntent.getActivity(this, 0, openIntent, piFlags);

            Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(this, CALL_CHANNEL_ID)
                    : new Notification.Builder(this);

            builder.setSmallIcon(R.mipmap.ic_launcher)
                    .setContentTitle("Incoming " + ("audio".equals(callType) ? "Voice" : "Video") + " Call")
                    .setContentText("@" + callerName + " is calling you on PixGram")
                    .setCategory(Notification.CATEGORY_CALL)
                    .setOngoing(true)
                    .setAutoCancel(true)
                    .setContentIntent(pi);

            if (Build.VERSION.SDK_INT < 26) {
                builder.setPriority(Notification.PRIORITY_MAX);
            }

            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(CALL_NOTIF_ID, builder.build());
            }
        } catch (Exception ignored) {
        }
    }

    private void stopNativeRingtoneAndNotification() {
        activeBgCallId = null;
        try {
            if (activeRingtone != null && activeRingtone.isPlaying()) {
                activeRingtone.stop();
            }
            activeRingtone = null;
        } catch (Exception ignored) {
        }
        try {
            if (vibrator != null) vibrator.cancel();
        } catch (Exception ignored) {
        }
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(CALL_NOTIF_ID);
        } catch (Exception ignored) {
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        isInForeground = true;
        if (webView != null) webView.onResume();
        stopNativeRingtoneAndNotification();
    }

    @Override
    protected void onPause() {
        isInForeground = false;
        super.onPause();
        // Keep WebView timers alive if possible, and background poller handles incoming ringtones
    }

    @Override
    protected void onDestroy() {
        stopNativeRingtoneAndNotification();
        if (bgScheduler != null) bgScheduler.shutdownNow();
        super.onDestroy();
    }

    private void showConnectionConfigPage() {
        String safeUrl = currentServerUrl
                .replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace("\"", "&quot;");

        String html = "<!DOCTYPE html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>"
                + "body{margin:0;padding:24px;font-family:sans-serif;background:#0a0e1a;color:#f8fafc;display:flex;min-height:100vh;align-items:center;justify-content:center;box-sizing:border-box;}"
                + ".card{width:100%;max-width:380px;background:#111827;border:1px solid #1f2937;border-radius:16px;padding:24px;text-align:center;}"
                + "h1{margin:0 0 8px;font-family:Georgia,serif;font-style:italic;font-size:32px;}"
                + "p{color:#94a3b8;font-size:14px;line-height:1.5;margin:0 0 18px;}"
                + "input{width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid #334155;background:#0f172a;color:#fff;font-size:14px;margin-bottom:12px;}"
                + "button{width:100%;padding:12px;border-radius:10px;border:none;font-weight:700;font-size:14px;cursor:pointer;margin-bottom:10px;}"
                + ".primary{background:#0095f6;color:#fff;}.secondary{background:#1e293b;color:#e2e8f0;}"
                + "</style></head><body><div class='card'>"
                + "<h1>PixGram</h1>"
                + "<p>Could not connect to server:<br><b>" + safeUrl + "</b><br>Tap Retry if server is waking up, or set your Server URL:</p>"
                + "<input id='u' type='url' value='" + safeUrl + "' placeholder='https://your-pixgram-url.com'>"
                + "<button class='primary' onclick='PixGramNative.retry()'>Retry Connection</button>"
                + "<button class='secondary' onclick='PixGramNative.setServerUrl(document.getElementById(\"u\").value)'>Save Server URL & Connect</button>"
                + "</div></body></html>";

        webView.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    private class PixGramBridge {
        @JavascriptInterface
        public String getAppInfo() {
            return "{\"version\":\"5.0.03\",\"versionCode\":10,\"bundledPacks\":true}";
        }

        @JavascriptInterface
        public void openExternalUrl(final String externalUrl) {
            if (externalUrl == null) return;
            String trimmed = externalUrl.trim();
            if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) return;
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(trimmed)));
                } catch (Exception ignored) {
                }
            });
        }

        @JavascriptInterface
        public boolean isInBackground() {
            return !isInForeground;
        }

        @JavascriptInterface
        public void stopRingtone() {
            runOnUiThread(() -> stopNativeRingtoneAndNotification());
        }

        @JavascriptInterface
        public void retry() {
            runOnUiThread(() -> webView.loadUrl(currentServerUrl));
        }

        @JavascriptInterface
        public void setServerUrl(final String nextUrl) {
            runOnUiThread(() -> {
                if (nextUrl == null) return;
                String trimmed = nextUrl.trim();
                if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) return;
                if (trimmed.endsWith("/")) trimmed = trimmed.substring(0, trimmed.length() - 1);
                currentServerUrl = trimmed;
                getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                        .edit()
                        .putString(KEY_SERVER_URL, currentServerUrl)
                        .apply();
                webView.loadUrl(currentServerUrl);
            });
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_CODE && filePathCallback != null) {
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
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == PERMISSION_REQUEST_CODE && pendingWebPermission != null) {
            boolean allGranted = grantResults.length > 0;
            for (int r : grantResults) {
                if (r != PackageManager.PERMISSION_GRANTED) allGranted = false;
            }
            if (allGranted) {
                pendingWebPermission.grant(pendingWebPermission.getResources());
            } else {
                pendingWebPermission.deny();
            }
            pendingWebPermission = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}

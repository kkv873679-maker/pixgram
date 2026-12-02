package app.pixgram.owner;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

public class OwnerActivity extends Activity {
    private static final int FILE_CHOOSER_CODE = 2001;
    private static final long BACKGROUND_LOCK_TIMEOUT_MS = 120_000L;
    private static final String PREFS_NAME = "pixgram_owner_prefs";
    private static final String KEY_OWNER_URL = "owner_url";

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private String currentOwnerUrl;
    private long backgroundedAtMs = 0L;
    private boolean pickingFile = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setFlags(
                WindowManager.LayoutParams.FLAG_SECURE,
                WindowManager.LayoutParams.FLAG_SECURE
        );

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        currentOwnerUrl = prefs.getString(KEY_OWNER_URL, getString(R.string.owner_url));

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#08090d"));
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, false);

        webView.addJavascriptInterface(new OwnerBridge(), "PixGramOwnerNative");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                String scheme = url != null ? url.getScheme() : "";
                if (!"http".equals(scheme) && !"https".equals(scheme)) {
                    return true;
                }
                String targetHost = Uri.parse(currentOwnerUrl).getHost();
                if (url.getHost() != null && url.getHost().equals(targetHost)) {
                    return false;
                }
                startActivity(new Intent(Intent.ACTION_VIEW, url));
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    showOfflinePage();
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
                pickingFile = true;
                Intent intent = params.createIntent();
                try {
                    startActivityForResult(intent, FILE_CHOOSER_CODE);
                } catch (Exception e) {
                    pickingFile = false;
                    filePathCallback = null;
                    return false;
                }
                return true;
            }
        });

        webView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            if (url == null) return;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
            } catch (Exception ignored) {
            }
        });

        webView.loadUrl(currentOwnerUrl);
    }

    @Override
    protected void onStop() {
        super.onStop();
        if (!pickingFile) {
            backgroundedAtMs = System.currentTimeMillis();
        }
    }

    @Override
    protected void onRestart() {
        super.onRestart();
        if (!pickingFile && backgroundedAtMs > 0L) {
            long awayMs = System.currentTimeMillis() - backgroundedAtMs;
            backgroundedAtMs = 0L;
            if (awayMs > BACKGROUND_LOCK_TIMEOUT_MS && webView != null) {
                CookieManager.getInstance().removeAllCookies(null);
                CookieManager.getInstance().flush();
                webView.evaluateJavascript("try{sessionStorage.removeItem('pg_owner_token');}catch(e){}", null);
                webView.loadUrl(currentOwnerUrl);
            }
        }
    }

    private static String escapeAttr(String raw) {
        if (raw == null) return "";
        return raw.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;")
                .replace("'", "&#39;");
    }

    private static boolean isAllowedOwnerUrl(String candidate) {
        if (candidate == null) return false;
        Uri uri = Uri.parse(candidate.trim());
        String scheme = uri.getScheme();
        String host = uri.getHost();
        if (scheme == null || host == null) return false;
        if ("https".equalsIgnoreCase(scheme)) return true;
        return "http".equalsIgnoreCase(scheme)
                && ("127.0.0.1".equals(host) || "localhost".equalsIgnoreCase(host));
    }

    private void showOfflinePage() {
        String safeUrl = escapeAttr(currentOwnerUrl);
        String html = "<!DOCTYPE html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;background:#08090d;color:#f5f7ff;font-family:sans-serif;}"
                + ".card{max-width:380px;width:100%;background:#12151e;border:1px solid rgba(255,255,255,0.1);border-radius:18px;padding:22px;text-align:center;}"
                + "button{width:100%;padding:12px;border:none;border-radius:12px;background:linear-gradient(135deg,#f04885,#8a4dff);color:#fff;font-weight:700;font-size:15px;margin-top:10px;}"
                + ".sec{background:#1d2230;}"
                + "input{width:100%;box-sizing:border-box;padding:10px;border-radius:10px;border:1px solid rgba(255,255,255,0.15);background:#08090d;color:#fff;margin-top:12px;}"
                + "</style></head><body><div class='card'>"
                + "<h2>PixGram Owner Connecting...</h2>"
                + "<p style='color:#98a0b3;font-size:14px;'>Render Free server wake up hone me 15-25s lag sakte hain, ya internet check karke Retry dabao.</p>"
                + "<button onclick=\"PixGramOwnerNative.retry()\">↻ Retry Connection</button>"
                + "<input id='u' value='" + safeUrl + "' />"
                + "<button class='sec' onclick=\"PixGramOwnerNative.setServerUrl(document.getElementById('u').value)\">Connect Custom / Local URL</button>"
                + "</div></body></html>";
        webView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
    }

    private class OwnerBridge {
        @JavascriptInterface
        public String getAppInfo() {
            return "{\"app\":\"PixGram Owner\",\"version\":\"5.0.01\"}";
        }

        @JavascriptInterface
        public void retry() {
            runOnUiThread(() -> webView.loadUrl(currentOwnerUrl));
        }

        @JavascriptInterface
        public void setServerUrl(final String nextUrl) {
            runOnUiThread(() -> {
                if (!isAllowedOwnerUrl(nextUrl)) {
                    Toast.makeText(OwnerActivity.this, "Only https:// or localhost URL allowed", Toast.LENGTH_SHORT).show();
                    return;
                }
                currentOwnerUrl = nextUrl.trim();
                getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                        .edit()
                        .putString(KEY_OWNER_URL, currentOwnerUrl)
                        .apply();
                webView.loadUrl(currentOwnerUrl);
            });
        }

        @JavascriptInterface
        public String saveJsonFile(final String fileName, final String jsonText) {
            String rawName = (fileName == null || fileName.isEmpty()) ? "pixgram-vault-backup.json" : fileName;
            String safeName = rawName.replaceAll("[^a-zA-Z0-9._-]", "_");
            byte[] bytes = (jsonText == null ? "{}" : jsonText).getBytes(StandardCharsets.UTF_8);
            try {
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues cv = new ContentValues();
                    cv.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                    cv.put(MediaStore.Downloads.MIME_TYPE, "application/json");
                    cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                    if (uri != null) {
                        try (OutputStream os = getContentResolver().openOutputStream(uri)) {
                            if (os != null) os.write(bytes);
                        }
                        runOnUiThread(() -> Toast.makeText(OwnerActivity.this, "Saved to Downloads/" + safeName, Toast.LENGTH_LONG).show());
                        return "Saved to Downloads/" + safeName;
                    }
                }
            } catch (Exception ignored) {
            }

            // Fallback: share JSON via Android Share Sheet
            runOnUiThread(() -> {
                try {
                    Intent send = new Intent(Intent.ACTION_SEND);
                    send.setType("text/plain");
                    send.putExtra(Intent.EXTRA_SUBJECT, safeName);
                    send.putExtra(Intent.EXTRA_TEXT, jsonText);
                    startActivity(Intent.createChooser(send, "Save Backup JSON"));
                } catch (Exception ignored) {
                }
            });
            return "Opened Share Sheet to save " + safeName;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_CODE) {
            pickingFile = false;
            if (filePathCallback != null) {
                Uri[] results = null;
                if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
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

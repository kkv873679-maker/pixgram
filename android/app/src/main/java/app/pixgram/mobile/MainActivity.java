package app.pixgram.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public class MainActivity extends Activity {
    private static final int FILE_CHOOSER_CODE = 1001;
    private static final int PERMISSION_REQUEST_CODE = 1002;
    private static final String PREFS_NAME = "pixgram_prefs";
    private static final String KEY_SERVER_URL = "server_url";

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private PermissionRequest pendingWebPermission;
    private String currentServerUrl;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        currentServerUrl = prefs.getString(KEY_SERVER_URL, getString(R.string.server_url));

        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setDatabaseEnabled(true);

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);

        webView.addJavascriptInterface(new PixGramBridge(), "PixGramNative");

        webView.setWebViewClient(new WebViewClient() {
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

        webView.loadUrl(currentServerUrl);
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
                + "<p>Server se connect nahi ho paya:<br><b>" + safeUrl + "</b><br>Agar local server chal raha hai toh Retry karein, ya apna public server URL dalein:</p>"
                + "<input id='u' type='url' value='" + safeUrl + "' placeholder='https://your-pixgram-url.com'>"
                + "<button class='primary' onclick='PixGramNative.retry()'>Retry Connection</button>"
                + "<button class='secondary' onclick='PixGramNative.setServerUrl(document.getElementById(\"u\").value)'>Save Server URL & Connect</button>"
                + "</div></body></html>";

        webView.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    private class PixGramBridge {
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

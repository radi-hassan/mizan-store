package com.mizan.store;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.print.PrintManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.hardware.fingerprint.FingerprintManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Environment;
import android.print.PrintAttributes;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.IOException;
import java.io.InputStream;
import java.util.Locale;

public class MainActivity extends Activity {
    private static final int CAMERA_REQUEST = 42;
    private WebView webView;
    private CancellationSignal fingerprintCancellation;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(android.graphics.Color.rgb(14, 151, 138));
        webView = new WebView(this);
        setContentView(webView);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setTextZoom(100);
        webView.addJavascriptInterface(new MizanBridge(), "AndroidBridge");
        webView.setWebViewClient(new AssetClient());
        webView.setWebChromeClient(new CameraChrome());
        webView.loadUrl("https://mizan.local/assets/mizan.html");
        if (Build.VERSION.SDK_INT >= 23 && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA_REQUEST);
        }
    }

    @Override public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack(); else super.onBackPressed();
    }

    @Override protected void onDestroy() {
        if (fingerprintCancellation != null) fingerprintCancellation.cancel();
        if (webView != null) webView.destroy();
        super.onDestroy();
    }

    private void result(String method, boolean ok) {
        if (webView == null) return;
        webView.post(() -> webView.evaluateJavascript("window." + method + "(" + ok + ")", null));
    }

    private class AssetClient extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if ("mizan.local".equals(uri.getHost())) return false;
            if ("https".equals(uri.getScheme()) && "wa.me".equals(uri.getHost())) {
                try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
                catch (Exception ignored) { Toast.makeText(MainActivity.this, "تعذر فتح واتساب", Toast.LENGTH_SHORT).show(); }
                return true;
            }
            return true;
        }

        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (!"mizan.local".equals(uri.getHost())) return super.shouldInterceptRequest(view, request);
            String path = uri.getPath();
            if (path == null || !path.startsWith("/assets/")) return null;
            String asset = path.substring("/assets/".length());
            try {
                InputStream input = getAssets().open(asset);
                String mime = mime(asset);
                return new WebResourceResponse(mime, "UTF-8", input);
            } catch (IOException ignored) { return null; }
        }
    }

    private class CameraChrome extends WebChromeClient {
        @Override public void onPermissionRequest(final PermissionRequest request) {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT < 23 || checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(request.getResources());
                } else request.deny();
            });
        }
    }

    private static String mime(String path) {
        String lower = path.toLowerCase(Locale.US);
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".js")) return "application/javascript";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".ttf")) return "font/ttf";
        if (lower.endsWith(".json")) return "application/json";
        return "application/octet-stream";
    }

    public class MizanBridge {
        @JavascriptInterface public void authenticate() {
            if (Build.VERSION.SDK_INT < 23) { result("window.onMizanBiometric", false); return; }
            FingerprintManager manager = (FingerprintManager) getSystemService(FINGERPRINT_SERVICE);
            if (manager == null || !manager.isHardwareDetected() || !manager.hasEnrolledFingerprints()) {
                result("window.onMizanBiometric", false); return;
            }
            fingerprintCancellation = new CancellationSignal();
            manager.authenticate(null, fingerprintCancellation, 0, new FingerprintManager.AuthenticationCallback() {
                @Override public void onAuthenticationSucceeded(FingerprintManager.AuthenticationResult authResult) { result("window.onMizanBiometric", true); }
                @Override public void onAuthenticationFailed() { result("window.onMizanBiometric", false); }
                @Override public void onAuthenticationError(int errorCode, CharSequence errString) { result("window.onMizanBiometric", false); }
            }, null);
        }

        @JavascriptInterface public void printDocument(String title) {
            runOnUiThread(() -> {
                PrintManager printManager = (PrintManager) getSystemService(PRINT_SERVICE);
                if (printManager == null || webView == null) return;
                PrintAttributes attributes = new PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build();
                printManager.print(title == null ? "Mizan" : title, webView.createPrintDocumentAdapter(title), attributes);
            });
        }

        @JavascriptInterface public void saveTextFile(String fileName, String text, String mimeType) {
            try {
                android.content.ContentValues values = new android.content.ContentValues();
                values.put(android.provider.MediaStore.Downloads.DISPLAY_NAME, fileName);
                values.put(android.provider.MediaStore.Downloads.MIME_TYPE, mimeType == null ? "application/json" : mimeType);
                values.put(android.provider.MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Mizan");
                Uri uri = getContentResolver().insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri != null) {
                    try (java.io.OutputStream out = getContentResolver().openOutputStream(uri)) { if (out != null) out.write(text.getBytes(java.nio.charset.StandardCharsets.UTF_8)); }
                    Toast.makeText(MainActivity.this, "تم حفظ الملف في مجلد التنزيلات/Mizan", Toast.LENGTH_SHORT).show();
                }
            } catch (Exception error) { Toast.makeText(MainActivity.this, "تعذر حفظ الملف", Toast.LENGTH_SHORT).show(); }
        }
    }
}

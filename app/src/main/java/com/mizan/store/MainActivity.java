package com.mizan.store;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.print.PrintManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.hardware.fingerprint.FingerprintManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.os.ParcelFileDescriptor;
import android.util.AtomicFile;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.ValueCallback;
import android.webkit.JsResult;
import android.widget.Toast;

import com.journeyapps.barcodescanner.BarcodeCallback;
import com.journeyapps.barcodescanner.BarcodeResult;
import com.journeyapps.barcodescanner.DecoratedBarcodeView;
import com.google.zxing.ResultPoint;
import android.graphics.Color;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Button;
import java.util.List;

import java.io.IOException;
import java.io.InputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.ByteArrayOutputStream;
import java.util.Locale;

public class MainActivity extends Activity {
    private static final int CAMERA_REQUEST = 42;
    private static final int FILE_REQUEST = 43;
    private static final int EXPORT_REQUEST = 44;
    private ValueCallback<Uri[]> fileCallback;
    private String pendingExport;
    private WebView webView;
    private FrameLayout content;
    private FrameLayout scannerOverlay;
    private DecoratedBarcodeView barcodeView;
    private TextView scannerStatus;
    private boolean torchOn;
    private String lastBarcode = "";
    private long lastBarcodeSeen;
    private CancellationSignal fingerprintCancellation;
    private final Object storeLock = new Object();
    private boolean pickerActive;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(android.graphics.Color.rgb(14, 151, 138));
        webView = new WebView(this);
        content = new FrameLayout(this);
        content.addView(webView, new FrameLayout.LayoutParams(-1, -1));
        setContentView(content);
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
        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        if (Build.VERSION.SDK_INT >= 29) settings.setForceDark(WebSettings.FORCE_DARK_OFF);
        webView.addJavascriptInterface(new MizanBridge(), "AndroidBridge");
        webView.setWebViewClient(new AssetClient());
        webView.setWebChromeClient(new CameraChrome());
        webView.loadUrl("https://mizan.local/assets/mizan.html");
    }

    @Override public void onBackPressed() {
        if (barcodeView != null) { closeScanner(); return; }
        webView.evaluateJavascript("window.onMizanBack && window.onMizanBack()", handled -> {
            if (!"true".equals(handled)) MainActivity.super.onBackPressed();
        });
    }

    @Override protected void onPause() {
        if (barcodeView != null) barcodeView.pause();
        if (!pickerActive) webView.evaluateJavascript("window.onMizanPause && window.onMizanPause()", null);
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        if (barcodeView != null) barcodeView.resume();
        pickerActive = false;
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent intent) {
        super.onActivityResult(requestCode, resultCode, intent);
        if (requestCode == FILE_REQUEST && fileCallback != null) {
            fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, intent));
            fileCallback = null;
        }
        if (requestCode == EXPORT_REQUEST && pendingExport != null) {
            final String text = pendingExport;
            pendingExport = null;
            if (resultCode != RESULT_OK || intent == null || intent.getData() == null) return;
            try (java.io.OutputStream out = getContentResolver().openOutputStream(intent.getData())) {
                if (out == null) throw new IOException("No output stream");
                out.write(text.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                Toast.makeText(this, "تم حفظ النسخة الاحتياطية", Toast.LENGTH_LONG).show();
            } catch (Exception error) { Toast.makeText(this, "تعذر حفظ الملف", Toast.LENGTH_LONG).show(); }
        }
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode != CAMERA_REQUEST) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) openScanner();
        else Toast.makeText(this, "فعّل إذن الكاميرا من إعدادات التطبيق، أو أدخل الباركود يدوياً", Toast.LENGTH_LONG).show();
    }

    private void openScanner() {
        if (barcodeView != null) return;
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA_REQUEST);
            return;
        }
        scannerOverlay = new FrameLayout(this);
        scannerOverlay.setBackgroundColor(Color.BLACK);
        barcodeView = new DecoratedBarcodeView(this);
        barcodeView.setStatusText("وجّه الكاميرا إلى باركود المنتج");
        scannerOverlay.addView(barcodeView, new FrameLayout.LayoutParams(-1, -1));
        LinearLayout controls = new LinearLayout(this);
        controls.setOrientation(LinearLayout.VERTICAL);
        controls.setPadding(20, 16, 20, 24);
        controls.setBackgroundColor(0xee142033);
        scannerStatus = new TextView(this);
        scannerStatus.setTextColor(Color.WHITE);
        scannerStatus.setTextSize(17);
        scannerStatus.setGravity(Gravity.CENTER);
        scannerStatus.setText("امسح المنتجات بالتتابع. أبعد الباركود قبل مسحه مجدداً لزيادة الكمية.");
        controls.addView(scannerStatus);
        LinearLayout buttons = new LinearLayout(this);
        Button done = new Button(this);
        done.setText("العودة / إدخال يدوي");
        done.setOnClickListener(view -> closeScanner());
        buttons.addView(done, new LinearLayout.LayoutParams(0, -2, 1));
        Button torch = new Button(this);
        torch.setText("الإضاءة");
        torch.setOnClickListener(view -> { torchOn = !torchOn; if (torchOn) barcodeView.setTorchOn(); else barcodeView.setTorchOff(); });
        buttons.addView(torch, new LinearLayout.LayoutParams(0, -2, 1));
        controls.addView(buttons);
        FrameLayout.LayoutParams controlLayout = new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM);
        scannerOverlay.addView(controls, controlLayout);
        content.addView(scannerOverlay, new FrameLayout.LayoutParams(-1, -1));
        lastBarcode = ""; lastBarcodeSeen = 0; torchOn = false;
        barcodeView.decodeContinuous(new BarcodeCallback() {
            @Override public void barcodeResult(BarcodeResult result) {
                String value = result.getText();
                long time = android.os.SystemClock.elapsedRealtime();
                boolean accept = !value.equals(lastBarcode) || time - lastBarcodeSeen > 1500;
                lastBarcode = value; lastBarcodeSeen = time;
                if (accept) MainActivity.this.barcodeResult(value);
            }
            @Override public void possibleResultPoints(List<ResultPoint> points) { }
        });
        barcodeView.resume();
    }

    private void closeScanner() {
        if (barcodeView != null) { barcodeView.pause(); barcodeView = null; }
        if (scannerOverlay != null) { content.removeView(scannerOverlay); scannerOverlay = null; }
        scannerStatus = null;
    }

    @Override protected void onDestroy() {
        closeScanner();
        if (fingerprintCancellation != null) fingerprintCancellation.cancel();
        if (webView != null) webView.destroy();
        super.onDestroy();
    }

    private void result(String method, boolean ok) {
        if (webView == null) return;
        webView.post(() -> webView.evaluateJavascript("window." + method + "(" + ok + ")", null));
    }

    private void barcodeResult(String value) {
        if (webView == null) return;
        String safeValue = org.json.JSONObject.quote(value);
        webView.post(() -> webView.evaluateJavascript("window.onMizanBarcode(" + safeValue + ")", null));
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
        @Override public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
            new AlertDialog.Builder(MainActivity.this).setTitle("تأكيد العملية").setMessage(message)
                .setPositiveButton("تأكيد", (dialog, which) -> result.confirm())
                .setNegativeButton("إلغاء", (dialog, which) -> result.cancel())
                .setOnCancelListener(dialog -> result.cancel()).show();
            return true;
        }
        @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            try {
                Intent chooser = new Intent(Intent.ACTION_GET_CONTENT);
                chooser.addCategory(Intent.CATEGORY_OPENABLE);
                chooser.setType("*/*");
                startActivityForResult(chooser, FILE_REQUEST);
                pickerActive = true;
                return true;
            } catch (Exception error) { fileCallback = null; return false; }
        }
        @Override public void onPermissionRequest(final PermissionRequest request) {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT < 23 || checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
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
        @JavascriptInterface public String loadStore() {
            synchronized (storeLock) {
                AtomicFile store = new AtomicFile(new File(getFilesDir(), "mizan-state.json"));
                try (InputStream in = store.openRead(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                    byte[] buffer = new byte[8192]; int length;
                    while ((length = in.read(buffer)) != -1) bytes.write(buffer, 0, length);
                    String json = bytes.toString("UTF-8");
                    new org.json.JSONObject(json);
                    return json;
                } catch (Exception ignored) { return getSharedPreferences("mizan_local", MODE_PRIVATE).getString("state", ""); }
            }
        }

        @JavascriptInterface public boolean saveStore(String json) {
            synchronized (storeLock) {
                AtomicFile store = new AtomicFile(new File(getFilesDir(), "mizan-state.json"));
                FileOutputStream out = null;
                try {
                    org.json.JSONObject state = new org.json.JSONObject(json);
                    if (!state.has("products")) return false;
                    out = store.startWrite(); out.write(json.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                    store.finishWrite(out); return true;
                } catch (Exception error) { if (out != null) store.failWrite(out); return false; }
            }
        }

        @JavascriptInterface public void scanBarcode() {
            runOnUiThread(() -> openScanner());
        }

        @JavascriptInterface public void stopScanner() { runOnUiThread(() -> closeScanner()); }

        @JavascriptInterface public void scanFeedback(String text) {
            runOnUiThread(() -> { if (scannerStatus != null) scannerStatus.setText(text); });
        }

        @JavascriptInterface public void setDarkMode(boolean dark) {
            runOnUiThread(() -> {
                getWindow().setNavigationBarColor(dark ? 0xff111a27 : 0xfff7f9fc);
                if (Build.VERSION.SDK_INT >= 26) {
                    int flags = getWindow().getDecorView().getSystemUiVisibility();
                    getWindow().getDecorView().setSystemUiVisibility(dark ? flags & ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR : flags | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
                }
            });
        }

        @JavascriptInterface public void authenticate() {
            if (Build.VERSION.SDK_INT < 23) { result("onMizanBiometric", false); return; }
            FingerprintManager manager = (FingerprintManager) getSystemService(FINGERPRINT_SERVICE);
            if (manager == null || !manager.isHardwareDetected() || !manager.hasEnrolledFingerprints()) {
                result("onMizanBiometric", false); return;
            }
            fingerprintCancellation = new CancellationSignal();
            manager.authenticate(null, fingerprintCancellation, 0, new FingerprintManager.AuthenticationCallback() {
                @Override public void onAuthenticationSucceeded(FingerprintManager.AuthenticationResult authResult) { result("onMizanBiometric", true); }
                @Override public void onAuthenticationFailed() { result("onMizanBiometric", false); }
                @Override public void onAuthenticationError(int errorCode, CharSequence errString) { result("onMizanBiometric", false); }
            }, null);
        }

        @JavascriptInterface public void printDocument(String title) {
            runOnUiThread(() -> {
                PrintManager printManager = (PrintManager) getSystemService(PRINT_SERVICE);
                if (printManager == null || webView == null) return;
                PrintAttributes attributes = new PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build();
                PrintDocumentAdapter delegate = webView.createPrintDocumentAdapter(title == null ? "Mizan" : title);
                printManager.print(title == null ? "Mizan" : title, new PrintDocumentAdapter() {
                    @Override public void onStart() { delegate.onStart(); }
                    @Override public void onLayout(PrintAttributes oldAttributes, PrintAttributes newAttributes, CancellationSignal cancellation, LayoutResultCallback callback, Bundle extras) { delegate.onLayout(oldAttributes, newAttributes, cancellation, callback, extras); }
                    @Override public void onWrite(android.print.PageRange[] pages, ParcelFileDescriptor destination, CancellationSignal cancellation, WriteResultCallback callback) { delegate.onWrite(pages, destination, cancellation, callback); }
                    @Override public void onFinish() { delegate.onFinish(); if (webView != null) webView.evaluateJavascript("window.onMizanPrintFinished && window.onMizanPrintFinished()", null); }
                }, attributes);
            });
        }

        @JavascriptInterface public void saveTextFile(String fileName, String text, String mimeType) {
            runOnUiThread(() -> {
                try {
                    Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    save.addCategory(Intent.CATEGORY_OPENABLE);
                    save.setType(mimeType == null ? "application/json" : mimeType);
                    save.putExtra(Intent.EXTRA_TITLE, fileName);
                    pendingExport = text;
                    startActivityForResult(save, EXPORT_REQUEST);
                    pickerActive = true;
                } catch (Exception error) { pendingExport = null; Toast.makeText(MainActivity.this, "تعذر فتح حفظ الملف", Toast.LENGTH_SHORT).show(); }
            });
        }
    }
}

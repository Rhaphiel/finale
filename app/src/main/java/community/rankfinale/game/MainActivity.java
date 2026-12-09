package community.rankfinale.game;

import android.app.Activity;
import android.graphics.Color;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.window.OnBackInvokedDispatcher;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.net.URLConnection;
import java.util.Collections;

public final class MainActivity extends Activity {
    private static final String ASSET_HOST = "appassets.androidplatform.net";
    private static final String ENTRY_URL = "https://" + ASSET_HOST + "/index.html";
    private static final int BACKGROUND = Color.rgb(23, 18, 33);
    private WebView game;

    @Override public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        game = new WebView(this);
        game.setBackgroundColor(BACKGROUND);
        WebSettings settings = game.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        game.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !isGameUrl(request.getUrl());
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return openBundledAsset(request.getUrl());
            }
        });
        setContentView(game);
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::backInGame);
        }
        hideSystemBars();
        game.loadUrl(ENTRY_URL);
    }

    private static boolean isGameUrl(Uri url) {
        return "https".equals(url.getScheme()) && ASSET_HOST.equals(url.getHost()) && url.getPort() == -1;
    }

    private WebResourceResponse openBundledAsset(Uri url) {
        String path = url.getPath();
        if (!isGameUrl(url) || path == null || !path.startsWith("/") || path.indexOf('\\') >= 0) {
            return unavailable(403, "Forbidden");
        }
        String name = path.equals("/") ? "index.html" : path.substring(1);
        for (String component : name.split("/")) {
            if (component.isEmpty() || component.equals(".") || component.equals("..")) {
                return unavailable(403, "Forbidden");
            }
        }
        try {
            String mime = getMime(name);
            String encoding = mime.startsWith("text/") || mime.equals("application/json") ? "UTF-8" : null;
            return new WebResourceResponse(mime, encoding, getAssets().open(name));
        } catch (IOException e) {
            return unavailable(404, "Not Found");
        }
    }

    private static String getMime(String name) {
        if (name.endsWith(".html")) return "text/html";
        if (name.endsWith(".css")) return "text/css";
        if (name.endsWith(".js") || name.endsWith(".mjs")) return "text/javascript";
        if (name.endsWith(".json")) return "application/json";
        if (name.endsWith(".webp")) return "image/webp";
        if (name.endsWith(".svg")) return "image/svg+xml";
        if (name.endsWith(".woff2")) return "font/woff2";
        String mime = URLConnection.guessContentTypeFromName(name);
        return mime != null ? mime : "application/octet-stream";
    }

    private static WebResourceResponse unavailable(int statusCode, String reason) {
        return new WebResourceResponse("text/plain", "UTF-8", statusCode, reason,
            Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    private void hideSystemBars() {
        View decor = getWindow().getDecorView();
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = decor.getWindowInsetsController();
            if (controller != null) {
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                controller.hide(WindowInsets.Type.systemBars());
            }
        } else {
            decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        }
    }

    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @Override public void onBackPressed() {
        backInGame();
    }

    private void backInGame() {
        game.evaluateJavascript("typeof window.finaleBack === 'function' && window.finaleBack() !== false",
            handled -> { if (!"true".equals(handled)) finish(); });
    }

    @Override protected void onPause() {
        game.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        game.onResume();
    }

    @Override protected void onDestroy() {
        setContentView(new View(this));
        game.destroy();
        super.onDestroy();
    }
}

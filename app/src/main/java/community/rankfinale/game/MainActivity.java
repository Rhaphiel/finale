package community.rankfinale.game;

import android.app.Activity;
import android.content.res.AssetFileDescriptor;
import android.graphics.Color;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.view.Display;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.ViewGroup;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.window.OnBackInvokedDispatcher;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URLConnection;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

public final class MainActivity extends Activity {
    private static final String ASSET_HOST = "appassets.androidplatform.net";
    private static final String ENTRY_URL = "https://" + ASSET_HOST + "/index.html";
    private static final int BACKGROUND = Color.rgb(23, 18, 33);
    private WebView game;
    private int targetRefreshHz = 60;

    @Override public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        // Where the device supports it, run at clocks it can hold: a phone that heats up mid-song then
        // keeps a steady frame rate instead of dropping into thermal throttling steps.
        if (Build.VERSION.SDK_INT >= 24) {
            PowerManager power = (PowerManager) getSystemService(POWER_SERVICE);
            if (power != null && power.isSustainedPerformanceModeSupported()) {
                getWindow().setSustainedPerformanceMode(true);
            }
        }
        game = createGameView();
        setContentView(game);
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::backInGame);
        }
        hideSystemBars();
        configurePreferredRefreshRate();
        game.loadUrl(ENTRY_URL);
    }

    private WebView createGameView() {
        WebView created = new WebView(this);
        WebView game = created; // local alias: the field is reassigned only by the caller
        game.setBackgroundColor(BACKGROUND);
        game.setLongClickable(false);
        game.setOnLongClickListener(v -> true);
        game.setHapticFeedbackEnabled(false);
        // Keep the renderer process at foreground priority while the game is on screen, so the system
        // does not deprioritise it (and its audio/rAF) under memory or CPU pressure.
        if (Build.VERSION.SDK_INT >= 26) {
            game.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true);
        }
        WebSettings settings = game.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        game.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !isGameUrl(request.getUrl());
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return openBundledAsset(request);
            }

            @Override public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                view.evaluateJavascript("window.__FINALE_TARGET_FPS__=" + targetRefreshHz + ";", null);
            }

            // Renderer killed (low memory) or crashed: without this override Android kills the whole app.
            // Rebuild the WebView and reload; progress lives in localStorage so nothing is lost.
            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (view != MainActivity.this.game) return true;
                ViewGroup parent = (ViewGroup) view.getParent();
                if (parent != null) parent.removeView(view);
                view.destroy();
                MainActivity.this.game = createGameView();
                setContentView(MainActivity.this.game);
                hideSystemBars();
                MainActivity.this.game.loadUrl(ENTRY_URL);
                return true;
            }
        });
        return created;
    }

    private static boolean isGameUrl(Uri url) {
        return "https".equals(url.getScheme()) && ASSET_HOST.equals(url.getHost()) && url.getPort() == -1;
    }

    private WebResourceResponse openBundledAsset(WebResourceRequest request) {
        Uri url = request.getUrl();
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
            String rangeHeader = null;
            Map<String, String> reqHeaders = request.getRequestHeaders();
            if (reqHeaders != null) {
                for (Map.Entry<String, String> entry : reqHeaders.entrySet()) {
                    if ("range".equalsIgnoreCase(entry.getKey())) {
                        rangeHeader = entry.getValue();
                        break;
                    }
                }
            }
            if (rangeHeader != null && rangeHeader.startsWith("bytes=")) {
                AssetFileDescriptor afd = null;
                boolean handedOff = false;
                try {
                    afd = getAssets().openFd(name);
                    long total = afd.getLength();
                    String spec = rangeHeader.substring(6).split(",")[0].trim();
                    int dash = spec.indexOf('-');
                    long start;
                    long end;
                    if (dash == 0) {
                        long suffix = Long.parseLong(spec.substring(1));
                        start = Math.max(0, total - suffix);
                        end = total - 1;
                    } else if (dash > 0) {
                        start = Long.parseLong(spec.substring(0, dash));
                        end = (dash < spec.length() - 1)
                            ? Math.min(total - 1, Long.parseLong(spec.substring(dash + 1)))
                            : total - 1;
                    } else {
                        return unavailable(416, "Range Not Satisfiable");
                    }
                    if (start < 0 || start > end || start >= total) {
                        return unavailable(416, "Range Not Satisfiable");
                    }
                    long length = end - start + 1;
                    InputStream raw = afd.createInputStream();
                    long skipped = 0;
                    while (skipped < start) {
                        long s = raw.skip(start - skipped);
                        if (s <= 0) break;
                        skipped += s;
                    }
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Accept-Ranges", "bytes");
                    headers.put("Content-Range", "bytes " + start + "-" + end + "/" + total);
                    headers.put("Content-Length", String.valueOf(length));
                    handedOff = true; // the response stream now owns (and closes) the descriptor
                    return new WebResourceResponse(mime, encoding, 206, "Partial Content", headers,
                        new BoundedInputStream(raw, length));
                } catch (IOException | NumberFormatException ignored) {
                    // Fall back to full stream when asset is compressed or range is malformed.
                } finally {
                    if (!handedOff && afd != null) {
                        try { afd.close(); } catch (IOException ignoredClose) { }
                    }
                }
            }
            Map<String, String> headers = new HashMap<>();
            headers.put("Accept-Ranges", "bytes");
            try {
                AssetFileDescriptor afd = getAssets().openFd(name);
                headers.put("Content-Length", String.valueOf(afd.getLength()));
                return new WebResourceResponse(mime, encoding, 200, "OK", headers, afd.createInputStream());
            } catch (IOException compressedAsset) {
                return new WebResourceResponse(mime, encoding, 200, "OK", headers, getAssets().open(name));
            }
        } catch (IOException e) {
            return unavailable(404, "Not Found");
        }
    }

    private static final class BoundedInputStream extends InputStream {
        private final InputStream delegate;
        private long remaining;

        BoundedInputStream(InputStream delegate, long length) {
            this.delegate = delegate;
            this.remaining = length;
        }

        @Override public int read() throws IOException {
            if (remaining <= 0) return -1;
            int b = delegate.read();
            if (b >= 0) remaining--;
            return b;
        }

        @Override public int read(byte[] b, int off, int len) throws IOException {
            if (remaining <= 0) return -1;
            int n = delegate.read(b, off, (int) Math.min(len, remaining));
            if (n > 0) remaining -= n;
            return n;
        }

        @Override public void close() throws IOException {
            delegate.close();
        }
    }

    private static String getMime(String name) {
        if (name.endsWith(".html")) return "text/html";
        if (name.endsWith(".css")) return "text/css";
        if (name.endsWith(".js") || name.endsWith(".mjs")) return "text/javascript";
        if (name.endsWith(".json")) return "application/json";
        if (name.endsWith(".png")) return "image/png";
        if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
        if (name.endsWith(".webp")) return "image/webp";
        if (name.endsWith(".svg")) return "image/svg+xml";
        if (name.endsWith(".woff2")) return "font/woff2";
        if (name.endsWith(".otf")) return "font/otf";
        if (name.endsWith(".ttf")) return "font/ttf";
        if (name.endsWith(".mp3")) return "audio/mpeg";
        if (name.endsWith(".wav")) return "audio/wav";
        if (name.endsWith(".ogg")) return "audio/ogg";
        if (name.endsWith(".mp4")) return "video/mp4";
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

    @SuppressWarnings("deprecation")
    private void configurePreferredRefreshRate() {
        try {
            Display display = (Build.VERSION.SDK_INT >= 30)
                ? getDisplay()
                : getWindowManager().getDefaultDisplay();
            if (display == null) return;
            Display.Mode current = display.getMode();
            Display.Mode[] modes = display.getSupportedModes();
            if (current == null || modes == null || modes.length == 0) return;

            int curW = current.getPhysicalWidth();
            int curH = current.getPhysicalHeight();
            Display.Mode near120 = null;
            float near120Diff = Float.MAX_VALUE;
            Display.Mode bestUnderOrEq120 = null;
            Display.Mode fallbackHigh = null;

            for (Display.Mode m : modes) {
                if (m.getPhysicalWidth() != curW || m.getPhysicalHeight() != curH) continue;
                float hz = m.getRefreshRate();
                if (hz >= 115f && hz <= 125f) {
                    float diff = Math.abs(hz - 120f);
                    if (diff < near120Diff) {
                        near120Diff = diff;
                        near120 = m;
                    }
                }
                if (hz <= 125f) {
                    if (bestUnderOrEq120 == null || hz > bestUnderOrEq120.getRefreshRate()) {
                        bestUnderOrEq120 = m;
                    }
                } else {
                    if (fallbackHigh == null || hz < fallbackHigh.getRefreshRate()) {
                        fallbackHigh = m;
                    }
                }
            }

            Display.Mode chosen = (near120 != null)
                ? near120
                : (bestUnderOrEq120 != null ? bestUnderOrEq120 : fallbackHigh);
            if (chosen == null) chosen = current;

            float chosenHz = chosen.getRefreshRate();
            targetRefreshHz = chosenHz >= 115f ? 120 : Math.max(60, Math.round(chosenHz));

            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.preferredDisplayModeId = chosen.getModeId();
            lp.preferredRefreshRate = chosenHz;
            getWindow().setAttributes(lp);
        } catch (Throwable ignored) {
            targetRefreshHz = 60;
        }
    }

    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            hideSystemBars();
            configurePreferredRefreshRate();
        }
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
        configurePreferredRefreshRate();
        game.onResume();
        // Same hook iOS calls on willEnterForeground/didBecomeActive: revive a suspended AudioContext.
        game.evaluateJavascript("window.__FINALE_TARGET_FPS__=" + targetRefreshHz + ";window.finaleResumeAudio && window.finaleResumeAudio();", null);
    }

    @Override protected void onDestroy() {
        setContentView(new View(this));
        game.destroy();
        super.onDestroy();
    }
}

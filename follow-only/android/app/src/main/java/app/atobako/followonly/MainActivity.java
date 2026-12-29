package app.atobako.followonly;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup.LayoutParams;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Set;

/** XとInstagramのWeb版を開き、follow-only.js をページより先に読み込ませるだけのアプリ */
public class MainActivity extends Activity {

    private static final int X = 0, INSTAGRAM = 1;
    private static final String[] NAMES = {"X", "Instagram"};
    private static final String[] HOMES = {"https://x.com/home", "https://www.instagram.com/?variant=following"};
    private static final Set<String> SCRIPT_ORIGINS =
            Set.of("https://x.com", "https://twitter.com", "https://mobile.x.com", "https://www.instagram.com");
    private static final int PICK_FILE = 1;

    private final WebView[] webs = new WebView[2];
    private final TextView[] tabs = new TextView[2];
    private FrameLayout root;
    private LinearLayout main;
    private FrameLayout stage;
    private String script;
    private int current = -1;
    private ValueCallback<Uri[]> filePicker;
    private View fullscreen;
    private WebChromeClient.CustomViewCallback fullscreenDone;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        buildLayout();

        // ページより先に差し込めないWebViewでは、絞り込みなしの画面を見せずに止める
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            TextView t = new TextView(this);
            t.setText(R.string.old_webview);
            t.setTextColor(getColor(R.color.text));
            t.setGravity(Gravity.CENTER);
            t.setPadding(dp(24), dp(24), dp(24), dp(24));
            stage.addView(t);
            return;
        }
        script = readScript();

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }
        if (!openLink(getIntent())) show(getPreferences(MODE_PRIVATE).getInt("tab", X));
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (script != null) openLink(intent);
    }

    /** 他のアプリから渡されたX・Instagramのリンクを、対応するタブで開く */
    private boolean openLink(Intent intent) {
        Uri u = intent == null ? null : intent.getData();
        if (u == null || !Intent.ACTION_VIEW.equals(intent.getAction()) || !"https".equals(u.getScheme())) return false;
        int site = siteOf(u);
        if (site < 0) return false;
        show(site);
        webs[site].loadUrl(u.toString());
        return true;
    }

    /* ── 画面 ── */

    private void buildLayout() {
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.bar));
        main = new LinearLayout(this);
        main.setOrientation(LinearLayout.VERTICAL);
        root.addView(main, new FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));

        LinearLayout bar = new LinearLayout(this);
        for (int i = 0; i < tabs.length; i++) {
            final int site = i;
            // 選択中のタブをもう一度押すと、そのサイトのホームへ戻る
            tabs[i] = button(NAMES[i], v -> {
                if (site == current) webs[site].loadUrl(HOMES[site]); else show(site);
            });
            bar.addView(tabs[i], new LinearLayout.LayoutParams(0, dp(48), 1));
        }
        TextView share = button(getString(R.string.share), v -> share());
        TextView reload = button(getString(R.string.reload), v -> { if (current >= 0) webs[current].reload(); });
        for (TextView t : new TextView[]{share, reload}) {
            t.setTextSize(13);
            t.setPadding(dp(12), 0, dp(12), 0);
            bar.addView(t, new LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, dp(48)));
        }
        main.addView(bar);
        stage = new FrameLayout(this);
        main.addView(stage, new LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, 0, 1));

        // 画面の端まで描くAndroidでは、ステータスバー・ナビゲーションバー・キーボードの分だけ内側に寄せる
        main.setOnApplyWindowInsetsListener((v, in) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            }
            v.setPadding(in.getSystemWindowInsetLeft(), in.getSystemWindowInsetTop(),
                    in.getSystemWindowInsetRight(), in.getSystemWindowInsetBottom());
            return in.consumeSystemWindowInsets();
        });
        setContentView(root);
    }

    private TextView button(String label, View.OnClickListener action) {
        TextView t = new TextView(this);
        t.setText(label);
        t.setTextSize(15);
        t.setTextColor(getColor(R.color.muted));
        t.setGravity(Gravity.CENTER);
        t.setOnClickListener(action);
        t.setAccessibilityDelegate(new View.AccessibilityDelegate() {
            @Override
            public void onInitializeAccessibilityNodeInfo(View host, android.view.accessibility.AccessibilityNodeInfo info) {
                super.onInitializeAccessibilityNodeInfo(host, info);
                info.setClassName(android.widget.Button.class.getName());
            }
        });
        return t;
    }

    private void show(int site) {
        if (webs[site] == null) {
            webs[site] = createWeb();
            stage.addView(webs[site], new FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
            webs[site].loadUrl(HOMES[site]);
        }
        for (int i = 0; i < webs.length; i++) {
            boolean on = i == site;
            if (webs[i] != null) {
                webs[i].setVisibility(on ? View.VISIBLE : View.GONE);
                if (on) webs[i].onResume(); else webs[i].onPause(); // 裏のタブの動画を止める
            }
            tabs[i].setTextColor(getColor(on ? R.color.text : R.color.muted));
            tabs[i].setTypeface(on ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
            tabs[i].setSelected(on);
        }
        current = site;
        getPreferences(MODE_PRIVATE).edit().putInt("tab", site).apply();
    }

    private void share() {
        String url = current < 0 ? null : webs[current].getUrl();
        if (url == null) return;
        Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, url);
        startActivity(Intent.createChooser(send, null));
    }

    private void goBack() {
        if (fullscreen != null) closeFullscreen();
        else if (current >= 0 && webs[current].canGoBack()) webs[current].goBack();
        else moveTaskToBack(true);
    }

    @Override
    @SuppressWarnings("deprecation")
    @SuppressLint("GestureBackNavigation") // Android 13 以降は onCreate で登録した OnBackInvokedCallback が受け取る
    public void onBackPressed() {
        goBack();
    }

    /* ── WebView ── */

    @SuppressLint({"SetJavaScriptEnabled", "RequiresFeature"}) // 対応の確認は onCreate で済んでいる
    private WebView createWeb() {
        WebView w = new WebView(this);
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        // アプリ内表示用の簡易画面ではなく、Chromeで開いたときと同じ画面を出してもらう
        s.setUserAgentString(s.getUserAgentString().replace("; wv", "").replaceFirst(" Version/\\d+\\.\\d+", ""));
        w.setBackgroundColor(getColor(R.color.bar));
        w.setWebViewClient(new Client());
        w.setWebChromeClient(new Chrome());
        WebViewCompat.addDocumentStartJavaScript(w, script, SCRIPT_ORIGINS);
        return w;
    }

    private String readScript() {
        try (InputStream in = getAssets().open("follow-only.js")) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        } catch (IOException e) {
            throw new IllegalStateException(e); // 絞り込みなしで動かすより、起動しない方がよい
        }
    }

    private static boolean isHost(String host, String domain) {
        return host.equals(domain) || host.endsWith("." + domain);
    }

    private static int siteOf(Uri u) {
        String h = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.ROOT);
        if (isHost(h, "x.com") || isHost(h, "twitter.com")) return X;
        if (h.equals("instagram.com") || h.equals("www.instagram.com")) return INSTAGRAM;
        return -1;
    }

    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            if (!req.isForMainFrame()) return false;
            Uri u = req.getUrl();
            String scheme = u.getScheme() == null ? "" : u.getScheme();
            String host = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.ROOT);
            if (!scheme.equals("https") && !scheme.equals("http")) return true; // 公式アプリを開かせるリンクは無視
            int site = siteOf(u);
            if (site >= 0 && scheme.equals("https")) {
                if (webs[site] == view) return false;
                show(site);
                webs[site].loadUrl(u.toString());
                return true;
            }
            // Instagramのログイン確認で使われるページ（リンク転送用の l. / lm. は外で開く）
            if (scheme.equals("https") && (host.equals("accountscenter.instagram.com") || host.equals("accountscenter.facebook.com")
                    || host.equals("www.facebook.com") || host.equals("m.facebook.com"))) return false;
            if (host.equals("accounts.google.com")) {
                Toast.makeText(MainActivity.this, R.string.no_google_login, Toast.LENGTH_LONG).show();
                return true;
            }
            if (host.equals("play.google.com")) return true;
            openOutside(u);
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap icon) {
            CookieManager.getInstance().flush();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
            if (req.isForMainFrame()) Toast.makeText(MainActivity.this, R.string.load_error, Toast.LENGTH_LONG).show();
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // メモリ不足などで表示が落ちたら、アプリごと落とさず作り直す
            for (int i = 0; i < webs.length; i++) {
                if (webs[i] != view) continue;
                stage.removeView(view);
                view.destroy();
                webs[i] = null;
                if (i == current) show(i);
            }
            return true;
        }
    }

    private void openOutside(Uri u) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, R.string.no_app, Toast.LENGTH_SHORT).show();
        }
    }

    private class Chrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (filePicker != null) filePicker.onReceiveValue(null);
            filePicker = callback;
            try {
                startActivityForResult(params.createIntent()
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE), PICK_FILE);
            } catch (ActivityNotFoundException e) {
                filePicker = null;
                Toast.makeText(MainActivity.this, R.string.no_app, Toast.LENGTH_SHORT).show();
                return false;
            }
            return true;
        }

        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            if (fullscreen != null) { callback.onCustomViewHidden(); return; }
            fullscreen = view;
            fullscreenDone = callback;
            root.addView(view, new FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
            main.setVisibility(View.GONE);
            setBars(false);
        }

        @Override
        public void onHideCustomView() {
            closeFullscreen();
        }
    }

    private void closeFullscreen() {
        if (fullscreen == null) return;
        root.removeView(fullscreen);
        fullscreen = null;
        main.setVisibility(View.VISIBLE);
        setBars(true);
        fullscreenDone.onCustomViewHidden();
        fullscreenDone = null;
    }

    private void setBars(boolean visible) {
        if (Build.VERSION.SDK_INT < 30) return;
        WindowInsetsController c = getWindow().getInsetsController();
        if (c == null) return;
        c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        if (visible) c.show(WindowInsets.Type.systemBars()); else c.hide(WindowInsets.Type.systemBars());
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != PICK_FILE || filePicker == null) return;
        Uri[] picked = null;
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                picked = new Uri[data.getClipData().getItemCount()];
                for (int i = 0; i < picked.length; i++) picked[i] = data.getClipData().getItemAt(i).getUri();
            } else picked = WebChromeClient.FileChooserParams.parseResult(result, data);
        }
        filePicker.onReceiveValue(picked);
        filePicker = null;
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush(); // ログイン状態を確実に残す
        if (current >= 0) webs[current].onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (current >= 0) webs[current].onResume();
    }

    @Override
    protected void onDestroy() {
        for (WebView w : webs) if (w != null) w.destroy();
        super.onDestroy();
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}

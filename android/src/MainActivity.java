package io.github.maplestoryidle.shapi;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

public final class MainActivity extends Activity {
    private FrameLayout root;
    private String origin;
    private WebView web;
    private Uploads uploads;
    private Downloads downloads;
    private boolean editing;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        root = new FrameLayout(this);
        if (Build.VERSION.SDK_INT >= 35) {
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets area = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(area.left, area.top, area.right, area.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(root);
        uploads = new Uploads(this);
        downloads = new Downloads(this);
        origin = Hub.origin(getPreferences(MODE_PRIVATE).getString("hub", null), true);
        if (origin == null) setup(false);
        else connect();
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private void setup(boolean failed) {
        editing = true;
        discardWeb();
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        LinearLayout form = new LinearLayout(this);
        form.setGravity(Gravity.CENTER);
        form.setOrientation(LinearLayout.VERTICAL);
        form.setPadding(dp(28), dp(32), dp(28), dp(32));
        scroll.addView(form);
        ImageView logo = new ImageView(this);
        logo.setImageResource(getApplicationInfo().icon);
        form.addView(logo, dp(76), dp(76));
        TextView title = new TextView(this);
        title.setText(failed ? "无法连接 Hub" : "SHAPI");
        title.setTextSize(27);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setPadding(0, dp(10), 0, dp(28));
        form.addView(title);
        EditText address = new EditText(this);
        address.setHint("https://你的 Hub 地址");
        address.setContentDescription("Hub 地址");
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setSingleLine();
        address.setImeOptions(EditorInfo.IME_ACTION_GO);
        address.setText(origin == null ? "" : origin);
        address.setSelectAllOnFocus(true);
        int width = Math.min(dp(400), getResources().getDisplayMetrics().widthPixels - dp(72));
        form.addView(address, width, dp(60));
        Button submit = new Button(this);
        submit.setText(failed ? "重新连接" : "连接 Hub");
        submit.setTextColor(Color.WHITE);
        submit.setTextSize(16);
        android.graphics.drawable.GradientDrawable shape = new android.graphics.drawable.GradientDrawable();
        shape.setColor(0xff5354d5);
        shape.setCornerRadius(dp(14));
        submit.setBackground(shape);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(width, dp(50));
        params.topMargin = dp(20);
        form.addView(submit, params);
        submit.setOnClickListener(v -> {
            String value = address.getText().toString().trim();
            String target = Hub.origin(value.contains("://") ? value : "https://" + value, true);
            if (target == null) {
                address.setError("请填写 HTTPS 域名，可带端口，不含路径或登录参数");
                return;
            }
            getSystemService(InputMethodManager.class).hideSoftInputFromWindow(address.getWindowToken(), 0);
            origin = target;
            connect();
        });
        address.setOnEditorActionListener((v, action, key) -> {
            if (action != EditorInfo.IME_ACTION_GO) return false;
            submit.performClick();
            return true;
        });
        root.addView(scroll);
    }

    @SuppressWarnings("SetJavaScriptEnabled")
    private void connect() {
        editing = false;
        root.removeAllViews();
        WebView page = new WebView(this);
        web = page;
        WebSettings settings = page.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(page, false);
        ProgressBar progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        page.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (view != web) return true;
                Uri url = request.getUrl();
                if (!request.isForMainFrame()) return !"https".equals(url.getScheme()) && !"about".equals(url.getScheme());
                String destination = Hub.origin(url.toString(), false);
                if (origin.equals(destination)) return false;
                if (destination != null && request.hasGesture()) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE)); }
                    catch (RuntimeException error) { message("没有可用的浏览器"); }
                } else message("已拦截非本站跳转");
                return true;
            }

            @Override public void onPageStarted(WebView view, String url, Bitmap icon) {
                if (view != web) return;
                downloads.detach();
                if (!origin.equals(Hub.origin(url, false))) {
                    view.stopLoading();
                    failed(view);
                }
            }

            @Override public void onPageFinished(WebView view, String url) {
                if (view != web || !origin.equals(Hub.origin(url, false))) return;
                downloads.attach(view, origin);
            }

            @Override public void onPageCommitVisible(WebView view, String url) {
                if (view == web && origin.equals(Hub.origin(url, false))) {
                    getPreferences(MODE_PRIVATE).edit().putString("hub", origin).apply();
                }
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) failed(view);
            }

            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request,
                                                     android.webkit.WebResourceResponse response) {
                if (request.isForMainFrame() && response.getStatusCode() >= 400) failed(view);
            }

            private void failed(WebView view) {
                root.post(() -> { if (view == web) setup(true); });
            }
        });
        page.setWebChromeClient(new WebChromeClient() {
            @Override public void onProgressChanged(WebView view, int percent) {
                progress.setProgress(percent);
                progress.setVisibility(percent == 100 ? View.GONE : View.VISIBLE);
            }

            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                return view == web && origin.equals(Hub.origin(view.getUrl(), false)) && uploads.choose(callback, params);
            }
        });
        page.setDownloadListener((url, agent, disposition, mime, size) -> {
            if (page == web) downloads.save(page, origin, url, URLUtil.guessFileName(url, disposition, mime));
        });
        root.addView(page);
        root.addView(progress, FrameLayout.LayoutParams.MATCH_PARENT, dp(3));
        page.loadUrl(origin + "/");
    }

    private void message(String text) { Toast.makeText(this, text, Toast.LENGTH_SHORT).show(); }

    @Override protected void onActivityResult(int request, int status, Intent data) {
        super.onActivityResult(request, status, data);
        if (request == Downloads.SAVE) downloads.result(status, data);
        else uploads.result(request, status, data);
    }

    @Override public void onBackPressed() {
        if (editing) { finish(); return; }
        if (web.canGoBack()) { web.goBack(); return; }
        new AlertDialog.Builder(this).setTitle("SHAPI").setMessage(origin)
                .setNeutralButton("切换 Hub", (dialog, which) -> setup(false))
                .setNegativeButton("取消", null)
                .setPositiveButton("退出", (dialog, which) -> finish()).show();
    }

    private void discardWeb() {
        root.removeAllViews();
        if (web != null) {
            WebView old = web;
            web = null;
            downloads.detach();
            uploads.close();
            old.destroy();
        }
    }

    @Override protected void onPause() {
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    @Override protected void onDestroy() {
        discardWeb();
        downloads.close();
        super.onDestroy();
    }
}

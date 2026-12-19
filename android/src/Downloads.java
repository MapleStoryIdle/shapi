package io.github.maplestoryidle.shapi;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.util.Base64;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;
import android.widget.Toast;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

// Origin-bound, write-only channel. Each document requires a system save dialog.
// The page never sees a local URI. Only one chunk may be outstanding.
final class Downloads {
    static final int SAVE = 12;
    private final Activity owner;
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private final String script;
    private WebMessagePort port;
    private boolean choosing, writing, ready;
    private int size;
    private OutputStream output;

    Downloads(Activity owner) {
        this.owner = owner;
        try (InputStream input = owner.getAssets().open("download.js")) {
            ByteArrayOutputStream data = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            for (int n; (n = input.read(buffer)) > 0;) data.write(buffer, 0, n);
            script = data.toString("UTF-8");
        } catch (IOException error) { throw new IllegalStateException(error); }
    }

    void attach(WebView web, String origin) {
        if (port != null) return;
        WebMessagePort[] channel = web.createWebMessageChannel();
        port = channel[0];
        port.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override public void onMessage(WebMessagePort source, WebMessage message) {
                if (source == port && origin.equals(Hub.origin(web.getUrl(), false))) receive(message.getData());
            }
        });
        web.evaluateJavascript(script, ignored -> {
            if (port == channel[0]) web.postWebMessage(new WebMessage("shapi:save",
                    new WebMessagePort[]{channel[1]}), Uri.parse(origin));
        });
    }

    void save(WebView web, String origin, String url, String name) {
        if (port == null || !origin.equals(Hub.origin(url, false))) {
            toast("请在浏览器中下载");
            return;
        }
        web.evaluateJavascript("window.shapiSave(" + JSONObject.quote(url) + "," + JSONObject.quote(name) + ")", null);
    }

    private void receive(String value) {
        if (value == null || value.length() > 65542 || choosing) return;
        if (!writing && value.startsWith("file:") && value.length() <= 165) {
            try {
                choosing = true;
                owner.startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE).setType("application/octet-stream")
                        .putExtra(Intent.EXTRA_TITLE, Hub.fileName(value.substring(5))), SAVE);
            } catch (RuntimeException unavailable) { finish("无法打开保存窗口"); }
        } else if (value.equals("error")) {
            finish("下载失败，请检查文件和网络（最大 64 MB）");
        } else if (ready && value.equals("done")) {
            ready = false;
            run(() -> { output.close(); output = null; }, true);
        } else if (ready && value.startsWith("bytes:")) {
            ready = false;
            run(() -> {
                byte[] chunk = Base64.decode(value.substring(6), Base64.NO_WRAP);
                size += chunk.length;
                if (size > 67108864 || chunk.length == 0) throw new IOException();
                output.write(chunk);
            }, false);
        }
    }

    void result(int status, Intent data) {
        if (!choosing) return;
        choosing = false;
        Uri uri = data == null ? null : data.getData();
        if (status != Activity.RESULT_OK || uri == null || !"content".equals(uri.getScheme())
                || (owner.getPackageName() + ".photo").equals(uri.getAuthority())
                || owner.checkUriPermission(uri, android.os.Process.myPid(), android.os.Process.myUid(),
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION) != PackageManager.PERMISSION_GRANTED) {
            finish(null);
            return;
        }
        writing = true;
        run(() -> {
            size = 0;
            output = owner.getContentResolver().openOutputStream(uri, "wt");
            if (output == null) throw new IOException();
        }, false);
    }

    private interface Work { void execute() throws IOException; }
    private void run(Work work, boolean done) {
        WebMessagePort current = port;
        writer.execute(() -> {
            try {
                work.execute();
                owner.runOnUiThread(() -> {
                    if (current != port || !writing) return;
                    if (done) finish("已保存");
                    else {
                        ready = true;
                        current.postMessage(new WebMessage("next"));
                    }
                });
            } catch (IOException | RuntimeException error) {
                owner.runOnUiThread(() -> { if (current == port) finish("保存失败"); });
            }
        });
    }

    private void toast(String text) { Toast.makeText(owner, text, Toast.LENGTH_SHORT).show(); }

    private void finish(String message) {
        if (writing) writer.execute(() -> {
            try { if (output != null) output.close(); } catch (IOException ignored) {}
            output = null;
        });
        choosing = writing = ready = false;
        if (port != null) port.postMessage(new WebMessage("reset"));
        if (message != null) toast(message);
    }

    void detach() {
        if (port != null) port.close();
        port = null;
        finish(null);
    }

    void close() {
        detach();
        writer.shutdown();
    }
}

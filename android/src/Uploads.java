package io.github.maplestoryidle.shapi;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.provider.MediaStore;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient.FileChooserParams;
import android.widget.Toast;
import java.io.File;
import java.util.ArrayList;
import java.util.List;

final class Uploads {
    private static final int PICK = 10, CAMERA = 11;
    private static final int READ = Intent.FLAG_GRANT_READ_URI_PERMISSION;
    private static final int GRANT = READ | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    private final Activity owner;
    private final List<File> photos = new ArrayList<>();
    private ValueCallback<Uri[]> callback;
    private Uri capture;

    Uploads(Activity owner) { this.owner = owner; }

    boolean choose(ValueCallback<Uri[]> result, FileChooserParams params) {
        if (callback != null) return false;
        callback = result;
        Intent files = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
        boolean images = params.getAcceptTypes().length == 0;
        for (String type : params.getAcceptTypes()) {
            if (type.isEmpty() || type.startsWith("image/") || type.equals("*/*")) images = true;
        }
        if (!images) {
            launch(files, PICK);
        } else {
            new AlertDialog.Builder(owner).setItems(new String[]{"选择文件", "拍照"}, (dialog, index) -> {
                if (index == 0) launch(files, PICK);
                else {
                    capture = PhotoProvider.prepare(owner);
                    Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                            .putExtra(MediaStore.EXTRA_OUTPUT, capture).addFlags(GRANT);
                    camera.setClipData(ClipData.newRawUri("photo", capture));
                    launch(camera, CAMERA);
                }
            }).setOnCancelListener(dialog -> finish(null)).show();
        }
        return true;
    }

    private void launch(Intent intent, int code) {
        try {
            owner.startActivityForResult(intent, code);
        } catch (RuntimeException unavailable) {
            finish(null);
            Toast.makeText(owner, "无法打开相机或文件选择器", Toast.LENGTH_SHORT).show();
        }
    }

    private boolean allowed(Uri uri) {
        return uri != null && "content".equals(uri.getScheme()) && uri.getAuthority() != null
                && !(owner.getPackageName() + ".photo").equals(uri.getAuthority())
                && owner.checkUriPermission(uri, android.os.Process.myPid(), android.os.Process.myUid(), READ)
                    == PackageManager.PERMISSION_GRANTED;
    }

    void result(int request, int status, Intent data) {
        if (callback == null || (request != PICK && request != CAMERA)) return;
        List<Uri> picked = new ArrayList<>();
        if (status == Activity.RESULT_OK) {
            if (request == CAMERA && capture != null) {
                File image = PhotoProvider.photo(owner, capture);
                if (image.length() > 0) {
                    photos.add(image);
                    picked.add(capture);
                }
            } else if (request == PICK && data != null) {
                ClipData clip = data.getClipData();
                if (clip == null) {
                    if (allowed(data.getData())) picked.add(data.getData());
                } else {
                    for (int i = 0; i < Math.min(32, clip.getItemCount()); i++) {
                        Uri uri = clip.getItemAt(i).getUri();
                        if (allowed(uri)) picked.add(uri);
                    }
                }
            }
        }
        finish(picked.isEmpty() ? null : picked.toArray(new Uri[0]));
    }

    private void finish(Uri[] files) {
        if (capture != null) {
            owner.revokeUriPermission(capture, GRANT);
            if (files == null) PhotoProvider.photo(owner, capture).delete();
            capture = null;
        }
        ValueCallback<Uri[]> current = callback;
        callback = null;
        if (current != null) current.onReceiveValue(files);
    }

    void close() {
        finish(null);
        for (File photo : photos) photo.delete();
        photos.clear();
    }
}

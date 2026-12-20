package io.github.maplestoryidle.shapi;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;
import java.util.UUID;

// The camera receives a grant for one private, random cache entry, never a filesystem path.
public final class PhotoProvider extends ContentProvider {
    static Uri prepare(Context context) {
        return Uri.parse("content://" + context.getPackageName() + ".photo/" + UUID.randomUUID() + ".jpg");
    }

    static File photo(Context context, Uri uri) {
        String name = uri.getLastPathSegment();
        if (!"content".equals(uri.getScheme()) || !(context.getPackageName() + ".photo").equals(uri.getAuthority())
                || name == null || !name.matches("[a-f0-9-]{36}\\.jpg")) throw new SecurityException();
        return new File(context.getCacheDir(), name);
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return "image/jpeg"; }
    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        int flags = mode.equals("r") ? ParcelFileDescriptor.MODE_READ_ONLY
                : ParcelFileDescriptor.MODE_CREATE | ParcelFileDescriptor.MODE_TRUNCATE | ParcelFileDescriptor.MODE_WRITE_ONLY;
        return ParcelFileDescriptor.open(photo(getContext(), uri), flags);
    }

    @Override public Cursor query(Uri uri, String[] projection, String where, String[] args, String order) {
        File file = photo(getContext(), uri);
        String[] columns = projection == null ? new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE} : projection;
        MatrixCursor result = new MatrixCursor(columns);
        MatrixCursor.RowBuilder row = result.newRow();
        for (String column : columns) {
            if (OpenableColumns.DISPLAY_NAME.equals(column)) row.add("photo.jpg");
            else if (OpenableColumns.SIZE.equals(column)) row.add(file.length());
            else row.add(null);
        }
        return result;
    }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String where, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) { throw new UnsupportedOperationException(); }
}

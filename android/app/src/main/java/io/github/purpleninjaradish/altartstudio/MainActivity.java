package io.github.purpleninjaradish.altartstudio;

import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;

/**
 * Receives things shared or opened into Alt-Art Studio from other apps:
 * decklists (.txt/.csv or plain text), PDFs and images. Each is copied to
 * files/incoming/ as "<time>-<n>__<original name>" and the web app is told
 * with an "altart-shared-image" event (it also checks the folder on start/resume).
 */
public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        handleIncoming(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncoming(intent);
    }

    @SuppressWarnings("deprecation")
    private void handleIncoming(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        final ArrayList<Uri> uris = new ArrayList<>();
        String text = null;
        if (Intent.ACTION_SEND.equals(action)) {
            Uri u = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (u != null) uris.add(u);
            else {
                CharSequence t = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
                if (t != null) text = t.toString();
            }
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) uris.addAll(list);
        } else if (Intent.ACTION_VIEW.equals(action) && intent.getData() != null) {
            uris.add(intent.getData());
        } else {
            return;
        }
        if (uris.isEmpty() && text == null) return;
        // don't handle the same intent again after a rotation/restart
        intent.setAction(Intent.ACTION_MAIN);
        final String sharedText = text;
        new Thread(() -> {
            File dir = new File(getFilesDir(), "incoming");
            if (!dir.exists()) dir.mkdirs();
            long stamp = System.currentTimeMillis();
            int saved = 0;
            if (sharedText != null) {
                File out = new File(dir, stamp + "-0__shared-text.txt");
                try (OutputStream os = new FileOutputStream(out)) {
                    os.write(sharedText.getBytes(StandardCharsets.UTF_8));
                    saved++;
                } catch (Exception e) {
                    out.delete();
                }
            }
            for (Uri uri : uris) {
                String name = displayName(uri);
                String mime = getContentResolver().getType(uri);
                if (name == null || !name.contains(".")) name = (name == null ? "shared" : name) + "." + extFor(mime);
                name = name.replaceAll("[^A-Za-z0-9 ._()'-]", "_");
                File out = new File(dir, stamp + "-" + saved + "__" + name);
                try (InputStream in = getContentResolver().openInputStream(uri); OutputStream os = new FileOutputStream(out)) {
                    if (in == null) continue;
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
                    saved++;
                } catch (Exception e) {
                    out.delete();
                }
            }
            final int count = saved;
            runOnUiThread(() -> {
                if (getBridge() != null && count > 0) {
                    getBridge().triggerWindowJSEvent("altart-shared-image", "{\"count\":" + count + "}");
                }
            });
        }).start();
    }

    private String displayName(Uri uri) {
        if ("file".equals(uri.getScheme())) return uri.getLastPathSegment();
        try (Cursor c = getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (i >= 0) return c.getString(i);
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private static String extFor(String mime) {
        if (mime == null) return "bin";
        if (mime.contains("pdf")) return "pdf";
        if (mime.contains("png")) return "png";
        if (mime.contains("webp")) return "webp";
        if (mime.startsWith("image/")) return "jpg";
        if (mime.contains("csv") || mime.contains("comma-separated")) return "csv";
        if (mime.startsWith("text/")) return "txt";
        return "bin";
    }
}

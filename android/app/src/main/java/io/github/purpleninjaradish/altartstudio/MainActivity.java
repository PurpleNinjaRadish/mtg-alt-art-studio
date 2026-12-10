package io.github.purpleninjaradish.altartstudio;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;

/**
 * Lets other apps (e.g. the Gemini app) share images into Alt-Art Studio.
 * Shared images are copied to files/incoming/ and the web app is told with an
 * "altart-shared-image" event; it also checks that folder on start and resume.
 */
public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        handleShare(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleShare(intent);
    }

    @SuppressWarnings("deprecation")
    private void handleShare(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        String type = intent.getType();
        if (type == null || !type.startsWith("image/")) return;
        final ArrayList<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri u = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (u != null) uris.add(u);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) uris.addAll(list);
        }
        if (uris.isEmpty()) return;
        // don't handle the same share again after a rotation/restart
        intent.setAction(Intent.ACTION_MAIN);
        new Thread(() -> {
            File dir = new File(getFilesDir(), "incoming");
            if (!dir.exists()) dir.mkdirs();
            int saved = 0;
            for (Uri uri : uris) {
                String mime = getContentResolver().getType(uri);
                String ext = mime != null && mime.contains("png") ? "png" : mime != null && mime.contains("webp") ? "webp" : "jpg";
                File out = new File(dir, System.currentTimeMillis() + "-" + saved + "." + ext);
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
}

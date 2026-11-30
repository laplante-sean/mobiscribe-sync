package local.mobiscribe.sync.companion;

import android.app.Activity;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.provider.DocumentsContract;
import android.util.TypedValue;
import android.view.View;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.text.DateFormat;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * One screen, e-ink friendly (black on white, big buttons):
 *  1. (once) pick nNote's backup folder with the system folder picker;
 *  2. "Send to computer via Bluetooth": bundles the .note files (optionally only changed ones) into one
 *     .msync file (keeps nNote's folders) and hands it to Android's Bluetooth sharing.
 * The desktop app imports .msync bundles from its Bluetooth inbox folder.
 */
public final class MainActivity extends Activity {
    private static final int REQ_TREE = 1;
    private static final String PREFS = "msync";
    private static final String KEY_TREE = "tree";
    private static final String SENT_PREFIX = "sent/";

    private TextView status;
    private Button sendButton;
    private CheckBox changedOnly;
    private SharedPreferences prefs;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        setContentView(buildUi());
        refresh();
    }

    // ------------------------------------------------------------------ UI

    private int dp(float v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    private TextView text(String s, float sp, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextColor(Color.BLACK);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setPadding(0, dp(6), 0, dp(6));
        return t;
    }

    private Button button(String label, View.OnClickListener l) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        b.setMinHeight(dp(64));
        b.setOnClickListener(l);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(10);
        b.setLayoutParams(lp);
        return b;
    }

    private View buildUi() {
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(28), dp(28), dp(28), dp(28));
        col.setBackgroundColor(Color.WHITE);

        col.addView(text("MobiScribe Sync", 30, true));
        col.addView(text("Send your nNote notebooks to your computer over Bluetooth. No Wi-Fi, no cloud. "
                + "This app has no internet permission.", 17, false));

        col.addView(text("1. In nNote, back up your notebooks to the tablet", 19, true));
        col.addView(text("In nNote, tap Notes, then the menu (\u2630, top right), then Backup all, then OK (Internal memory). "
                + "nNote saves one .note file per notebook in the nNote folder. Do this whenever you want to send new notes.", 16, false));

        col.addView(text("2. Choose that folder (once)", 19, true));
        col.addView(button("Choose nNote folder", v -> pickFolder()));

        col.addView(text("3. Send", 19, true));
        changedOnly = new CheckBox(this);
        changedOnly.setText("Only notebooks changed since the last send");
        changedOnly.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        changedOnly.setTextColor(Color.BLACK);
        changedOnly.setChecked(true);
        changedOnly.setOnCheckedChangeListener((b, c) -> refresh());
        col.addView(changedOnly);
        sendButton = button("Send to computer via Bluetooth", v -> send());
        col.addView(sendButton);
        col.addView(text("On the computer: turn on \"Receive files\" over Bluetooth first. MobiScribe Sync imports the file "
                + "automatically if its Bluetooth inbox is set to the folder where received files are saved.", 15, false));

        status = text("", 17, false);
        status.setPadding(0, dp(18), 0, 0);
        col.addView(status);

        ScrollView sv = new ScrollView(this);
        sv.setBackgroundColor(Color.WHITE);
        sv.addView(col);
        return sv;
    }

    // ------------------------------------------------------------------ folder

    private Uri treeUri() {
        String s = prefs.getString(KEY_TREE, null);
        return s == null ? null : Uri.parse(s);
    }

    private void pickFolder() {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        // Start in /sdcard/nNote (where nNote's Backup writes) when possible.
        i.putExtra(DocumentsContract.EXTRA_INITIAL_URI,
                DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", "primary:nNote"));
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(i, REQ_TREE);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_TREE || resultCode != RESULT_OK || data == null || data.getData() == null) return;
        Uri tree = data.getData();
        getContentResolver().takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        prefs.edit().putString(KEY_TREE, tree.toString()).apply();
        refresh();
    }

    // ------------------------------------------------------------------ state

    private String sentKey(NoteScanner.NoteFile f) {
        return f.modified + ":" + f.size;
    }

    private List<NoteScanner.NoteFile> toSend(List<NoteScanner.NoteFile> all) {
        if (!changedOnly.isChecked()) return all;
        List<NoteScanner.NoteFile> out = new ArrayList<>();
        for (NoteScanner.NoteFile f : all) {
            if (!sentKey(f).equals(prefs.getString(SENT_PREFIX + f.relPath, null))) out.add(f);
        }
        return out;
    }

    private void refresh() {
        Uri tree = treeUri();
        if (tree == null) {
            status.setText("Choose the nNote folder first.");
            sendButton.setEnabled(false);
            return;
        }
        status.setText("Looking for notebooks…");
        new Thread(() -> {
            String msg;
            boolean canSend;
            try {
                List<NoteScanner.NoteFile> all = NoteScanner.scan(getContentResolver(), tree);
                long newest = 0;
                for (NoteScanner.NoteFile f : all) newest = Math.max(newest, f.modified);
                int n = toSend(all).size();
                DateFormat df = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT);
                msg = all.isEmpty()
                        ? "No .note files in this folder. Back up your notebooks in nNote first (step 1)."
                        : all.size() + " notebooks found. Last nNote backup: " + df.format(new Date(newest)) + ".\n"
                                + (n == 0 ? "Nothing changed since the last send." : n + " to send.");
                canSend = n > 0;
            } catch (Exception e) {
                msg = "Can't read the folder (" + e.getMessage() + "). Choose it again.";
                canSend = false;
            }
            final String m = msg;
            final boolean c = canSend;
            runOnUiThread(() -> {
                status.setText(m);
                sendButton.setEnabled(c);
            });
        }).start();
    }

    // ------------------------------------------------------------------ send

    private void send() {
        Uri tree = treeUri();
        if (tree == null) return;
        sendButton.setEnabled(false);
        status.setText("Packing notebooks…");
        new Thread(() -> {
            try {
                List<NoteScanner.NoteFile> files = toSend(NoteScanner.scan(getContentResolver(), tree));
                if (files.isEmpty()) {
                    runOnUiThread(() -> status.setText("Nothing to send."));
                    return;
                }
                // Clear old bundles, then write the new one.
                File[] old = BundleProvider.dir(this).listFiles();
                if (old != null) for (File f : old) //noinspection ResultOfMethodCallIgnored
                    f.delete();
                String name = "MobiScribe-" + new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date()) + ".msync";
                File bundle = new File(BundleProvider.dir(this), name);
                long bytes = 0;
                try (TarWriter tar = new TarWriter(new FileOutputStream(bundle))) {
                    for (NoteScanner.NoteFile f : files) {
                        byte[] data = readAll(f.uri);
                        bytes += data.length;
                        String entry = f.relPath.toLowerCase(Locale.ROOT).startsWith("nnote/") ? f.relPath : "nNote/" + f.relPath;
                        tar.add(entry, data, f.modified);
                    }
                }
                SharedPreferences.Editor ed = prefs.edit();
                for (NoteScanner.NoteFile f : files) ed.putString(SENT_PREFIX + f.relPath, sentKey(f));
                ed.apply();
                final long total = bytes;
                runOnUiThread(() -> {
                    status.setText("Sending " + files.size() + " notebooks (" + (total / 1024) + " KB)…\n"
                            + "Pick your computer in the Bluetooth list.");
                    share(Uri.parse("content://" + BundleProvider.AUTHORITY + "/" + name));
                    sendButton.setEnabled(true);
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    status.setText("Couldn't pack the notebooks: " + e.getMessage());
                    sendButton.setEnabled(true);
                });
            }
        }).start();
    }

    private byte[] readAll(Uri uri) throws Exception {
        try (InputStream in = getContentResolver().openInputStream(uri); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            if (in == null) throw new IllegalStateException("can't open " + uri);
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    /** Hand the bundle to Android's own Bluetooth sharing (falls back to the share sheet). */
    private void share(Uri uri) {
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType("application/octet-stream");
        send.putExtra(Intent.EXTRA_STREAM, uri);
        send.setClipData(ClipData.newRawUri("bundle", uri));
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        PackageManager pm = getPackageManager();
        for (ResolveInfo ri : pm.queryIntentActivities(send, 0)) {
            if ("com.android.bluetooth".equals(ri.activityInfo.packageName)) {
                send.setComponent(new ComponentName(ri.activityInfo.packageName, ri.activityInfo.name));
                startActivity(send);
                return;
            }
        }
        startActivity(Intent.createChooser(send, "Send with Bluetooth"));
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (status != null) refresh();
    }
}

package local.mobiscribe.sync.companion;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.DocumentsContract;
import android.util.TypedValue;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.security.MessageDigest;
import java.text.DateFormat;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * One screen, e-ink friendly (black on white, big buttons):
 *  1. (once) pick nNote's backup folder with the system folder picker;
 *  2. "Start Bluetooth sync": the tablet waits for MobiScribe Sync on the computer, which connects over Bluetooth LE
 *     (no pairing) and pulls the .note files (optionally only changed ones) as one .msync bundle that keeps nNote's
 *     folders. See {@link SyncLink}.
 */
public final class MainActivity extends Activity implements SyncLink.Listener {
    private static final int REQ_TREE = 1, REQ_PERMISSIONS = 2, REQ_ENABLE_BT = 3;
    private static final String PREFS = "msync";
    private static final String KEY_TREE = "tree";
    private static final String SENT_PREFIX = "sent/";

    private TextView status;
    private Button sendButton;
    private CheckBox changedOnly;
    private SharedPreferences prefs;
    private SyncLink link;
    private SyncLink.Bundle lastBundle;
    private String lastBundleKey;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        link = new SyncLink(this, this);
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
        col.addView(text("Send your nNote notebooks to MobiScribe Sync on your computer over Bluetooth. No Wi-Fi, no cloud, "
                + "no pairing. This app has no internet permission.", 17, false));

        col.addView(text("1. In nNote, back up your notebooks to the tablet", 19, true));
        col.addView(text("In nNote, tap Notes, then the menu (\u2630, top right), then Backup all, then OK (Internal memory). "
                + "nNote saves one .note file per notebook in the nNote folder. Do this whenever you want to send new notes.", 16, false));

        col.addView(text("2. Choose that folder (once)", 19, true));
        col.addView(button("Choose nNote folder", v -> pickFolder()));

        col.addView(text("3. Send over Bluetooth", 19, true));
        changedOnly = new CheckBox(this);
        changedOnly.setText("Only notebooks changed since the last send");
        changedOnly.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        changedOnly.setTextColor(Color.BLACK);
        changedOnly.setChecked(true);
        changedOnly.setOnCheckedChangeListener((b, c) -> refresh());
        col.addView(changedOnly);
        sendButton = button("Start Bluetooth sync", v -> toggleBluetooth());
        col.addView(sendButton);
        col.addView(text("Keep MobiScribe Sync open on your computer: it finds the tablet by itself, takes the notebooks and "
                + "imports them. Nothing to do on the computer, and no pairing.", 15, false));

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
        if (requestCode == REQ_ENABLE_BT) {
            if (resultCode == RESULT_OK) toggleBluetooth();
            else status.setText("Bluetooth is off.");
            return;
        }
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
        if (link != null && link.isRunning()) return; // the link reports its own status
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
                canSend = true; // the computer is told when there's nothing new
            } catch (Exception e) {
                msg = "Can't read the folder (" + e.getMessage() + "). Choose it again.";
                canSend = false;
            }
            final String m = msg;
            final boolean c = canSend;
            runOnUiThread(() -> {
                if (link.isRunning()) return;
                status.setText(m);
                sendButton.setEnabled(c);
            });
        }).start();
    }

    // ------------------------------------------------------------------ Bluetooth sync

    private void toggleBluetooth() {
        if (link.isRunning()) {
            stopBluetooth();
            refresh();
            return;
        }
        if (Build.VERSION.SDK_INT >= 31) {
            String[] need = {Manifest.permission.BLUETOOTH_ADVERTISE, Manifest.permission.BLUETOOTH_CONNECT};
            for (String p : need) {
                if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(need, REQ_PERMISSIONS);
                    return;
                }
            }
        }
        BluetoothManager m = (BluetoothManager) getSystemService(BLUETOOTH_SERVICE);
        BluetoothAdapter a = m == null ? null : m.getAdapter();
        if (a == null) {
            status.setText("This tablet has no Bluetooth.");
            return;
        }
        try {
            if (!a.isEnabled()) {
                startActivityForResult(new Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE), REQ_ENABLE_BT);
                return;
            }
        } catch (SecurityException e) {
            status.setText("Bluetooth permission was not granted.");
            return;
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        sendButton.setText("Stop Bluetooth sync");
        link.start();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode != REQ_PERMISSIONS) return;
        for (int r : grantResults) {
            if (r != PackageManager.PERMISSION_GRANTED) {
                status.setText("Bluetooth sync needs the Nearby devices permission. It's used only to let your computer "
                        + "connect; the app has no internet access.");
                return;
            }
        }
        toggleBluetooth();
    }

    @Override
    public void onStatus(String s) {
        status.setText(s);
    }

    /** Sent and confirmed, or nothing new: end Bluetooth sync, keeping the last message on screen. */
    @Override
    public void onFinished() {
        stopBluetooth();
    }

    private void stopBluetooth() {
        link.stop();
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        sendButton.setText("Start Bluetooth sync");
    }

    /** Runs on SyncLink's sending thread: pack what should be sent into one .msync file. */
    @Override
    public SyncLink.Bundle makeBundle() throws Exception {
        Uri tree = treeUri();
        if (tree == null) throw new IllegalStateException("choose the nNote folder first (step 2)");
        List<NoteScanner.NoteFile> files = toSend(NoteScanner.scan(getContentResolver(), tree));
        if (files.isEmpty()) return null;
        // Same notebooks as the bundle already packed (e.g. the link dropped mid-transfer): reuse it, so the checksum
        // matches and the computer resumes where it stopped.
        StringBuilder key = new StringBuilder();
        for (NoteScanner.NoteFile f : files) key.append(f.relPath).append('|').append(sentKey(f)).append('\n');
        if (lastBundle != null && key.toString().equals(lastBundleKey) && lastBundle.file.exists()) return lastBundle;
        File dir = new File(getCacheDir(), "bundles");
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) //noinspection ResultOfMethodCallIgnored
            f.delete();
        String name = "MobiScribe-" + new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date()) + ".msync";
        File bundle = new File(dir, name);
        try (TarWriter tar = new TarWriter(new FileOutputStream(bundle))) {
            for (NoteScanner.NoteFile f : files) {
                String entry = f.relPath.toLowerCase(Locale.ROOT).startsWith("nnote/") ? f.relPath : "nNote/" + f.relPath;
                tar.add(entry, readAll(f.uri), f.modified);
            }
        }
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new java.io.FileInputStream(bundle)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
        }
        StringBuilder hex = new StringBuilder();
        for (byte b : md.digest()) hex.append(String.format(Locale.ROOT, "%02x", b));
        lastBundle = new SyncLink.Bundle(bundle, name, hex.toString(), files.size(), files);
        lastBundleKey = key.toString();
        return lastBundle;
    }

    /** The computer saved the bundle: remember these notebooks as sent (for "only changed"). */
    @Override
    @SuppressWarnings("unchecked")
    public void onDelivered(SyncLink.Bundle b) {
        SharedPreferences.Editor ed = prefs.edit();
        for (NoteScanner.NoteFile f : (List<NoteScanner.NoteFile>) b.tag) ed.putString(SENT_PREFIX + f.relPath, sentKey(f));
        ed.apply();
        //noinspection ResultOfMethodCallIgnored
        b.file.delete();
        lastBundle = null;
        lastBundleKey = null;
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

    @Override
    protected void onDestroy() {
        link.stop();
        super.onDestroy();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (status != null) refresh();
    }
}

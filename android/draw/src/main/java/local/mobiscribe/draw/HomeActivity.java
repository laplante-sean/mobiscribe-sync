package local.mobiscribe.draw;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/**
 * The launcher screen. Over USB there's nothing to do here: the computer app starts the drawing screen. Over Bluetooth,
 * the user picks how they hold the tablet and their screen's shape, then starts the Bluetooth pen. The "Nearby devices"
 * permission is asked for only then.
 */
public final class HomeActivity extends Activity {
    private static final int REQ_PERMISSIONS = 1, REQ_ENABLE_BT = 2;

    private TextView message;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(28);
        col.setPadding(pad, pad, pad, pad);
        col.setBackgroundColor(Color.WHITE);

        col.addView(text("MobiScribe Draw", 26, true));
        col.addView(text("Use this tablet's pen to draw on your computer.", 16, false));

        col.addView(heading("Over USB (Windows)"));
        col.addView(text("Nothing to do here: plug in the cable and press Start drawing in MobiScribe Draw on your computer. "
                + "It needs USB debugging turned on.", 15, false));

        col.addView(heading("Over Bluetooth (Windows)"));
        col.addView(text("No cable and no USB debugging. Tap Start Bluetooth pen here, then in MobiScribe Draw on your computer "
                + "choose Bluetooth and press Start drawing. There's no pairing: don't add the tablet in the computer's "
                + "Bluetooth settings. Which screen it draws on and how you hold the tablet are set on the computer.", 15, false));

        Button start = new Button(this);
        start.setText("Start Bluetooth pen");
        start.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        start.setAllCaps(false);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(20);
        start.setLayoutParams(lp);
        start.setTextColor(Color.BLACK);
        start.setOnClickListener(v -> startBluetooth());
        col.addView(start);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.addView(smallButton("Bluetooth settings", v -> {
            try {
                startActivity(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS));
            } catch (android.content.ActivityNotFoundException ignored) {
                // none
            }
        }));
        row.addView(smallButton("Close", v -> finish()));
        col.addView(row);

        message = text("", 15, false);
        message.setTextColor(Color.rgb(0x90, 0, 0));
        col.addView(message);


        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(Color.WHITE);
        scroll.addView(col);
        setContentView(scroll);
    }

    private void startBluetooth() {
        message.setText("");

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
            message.setText("This tablet has no Bluetooth.");
            return;
        }
        try {
            if (!a.isEnabled()) {
                startActivityForResult(new Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE), REQ_ENABLE_BT);
                return;
            }
        } catch (SecurityException e) {
            message.setText("Bluetooth permission was not granted.");
            return;
        }
        if (a.getBluetoothLeAdvertiser() == null) {
            message.setText("This tablet can't act as a Bluetooth LE device.");
            return;
        }
        Intent i = new Intent(this, SurfaceActivity.class);
        i.putExtra("mode", "bluetooth");
        startActivity(i);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode != REQ_PERMISSIONS) return;
        for (int r : grantResults) {
            if (r != PackageManager.PERMISSION_GRANTED) {
                message.setText("The Bluetooth pen needs the Nearby devices permission. It's used only to let your computer "
                        + "connect; the app has no internet access.");
                return;
            }
        }
        startBluetooth();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_ENABLE_BT) {
            if (resultCode == RESULT_OK) startBluetooth();
            else message.setText("Bluetooth is off.");
        }
    }

    // ------------------------------------------------------------------ views (plain black on white for E-Ink)

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private TextView text(String s, int sp, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(Color.BLACK);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setPadding(0, dp(6), 0, dp(6));
        return t;
    }

    private Button smallButton(String s, View.OnClickListener l) {
        Button b = new Button(this);
        b.setText(s);
        b.setAllCaps(false);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        b.setTextColor(Color.BLACK);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(8);
        lp.rightMargin = dp(12);
        b.setLayoutParams(lp);
        b.setOnClickListener(l);
        return b;
    }

    private TextView heading(String s) {
        TextView t = text(s, 20, true);
        t.setPadding(0, dp(22), 0, dp(4));
        return t;
    }


}

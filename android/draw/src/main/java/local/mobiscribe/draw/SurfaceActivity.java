package local.mobiscribe.draw;

import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.content.BroadcastReceiver;
import android.content.IntentFilter;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.RectF;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;

import java.util.ArrayList;
import java.util.List;

/**
 * The drawing surface. It takes every pen and finger event so nothing else on the tablet reacts, keeps the screen awake,
 * and shows the area that maps to the computer's screen, drawn once (E-Ink: no animation, no live ink).
 *
 * Two modes:
 *  - USB (started by the Windows app with `am start`): the computer reads the pen straight from the digitizer over adb;
 *    this screen only blanks the tablet.
 *  - Bluetooth ("mode" = "bluetooth", started from {@link HomeActivity}): this screen reads the pen and sends it to
 *    MobiScribe Draw on the computer over Bluetooth LE ({@link PenLink}), which chooses the orientation and screen shape.
 *
 * Buttons (top right; fingers only, so the pen can draw right through them): Stop, and in Bluetooth mode Bluetooth
 * settings. The WAVE has no hardware Back key, and the system bars are hidden here.
 *
 * Extras:
 *  - "orientation": landscape | landscape-flipped | portrait | portrait-flipped (how the user holds the tablet)
 *  - USB: "area": "left,top,right,bottom" as fractions of this screen (the part that maps to the computer's screen),
 *    "target": a short label for that screen, e.g. "display 1, 2560x1440"
 */
public final class SurfaceActivity extends Activity implements PenLink.Listener {
    private SurfaceView surface;
    private PenLink pen;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private byte[] lastReport;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON | WindowManager.LayoutParams.FLAG_FULLSCREEN);
        surface = new SurfaceView(this);
        setContentView(surface);
        apply(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        apply(intent);
    }

    @Override
    protected void onDestroy() {
        stopBluetooth();
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    private void apply(Intent intent) {
        String o = intent.getStringExtra("orientation");
        int req = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE;
        if ("landscape-flipped".equals(o)) req = ActivityInfo.SCREEN_ORIENTATION_REVERSE_LANDSCAPE;
        else if ("portrait".equals(o)) req = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT;
        else if ("portrait-flipped".equals(o)) req = ActivityInfo.SCREEN_ORIENTATION_REVERSE_PORTRAIT;
        setRequestedOrientation(req);

        if ("bluetooth".equals(intent.getStringExtra("mode"))) {
            surface.setBluetooth(0, null); // until the computer says which screen it draws on
            if (pen == null) {
                pen = new PenLink(this, this);
                pen.start();
                registerReceiver(adapterState, new IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED));
            }
            return;
        }

        // USB: the computer drives it.
        stopBluetooth();
        RectF area = new RectF(0, 0, 1, 1);
        String a = intent.getStringExtra("area");
        if (a != null) {
            String[] p = a.split(",");
            if (p.length == 4) {
                try {
                    RectF r = new RectF(Float.parseFloat(p[0]), Float.parseFloat(p[1]), Float.parseFloat(p[2]), Float.parseFloat(p[3]));
                    if (r.left >= 0 && r.top >= 0 && r.right <= 1 && r.bottom <= 1 && r.width() > 0.05f && r.height() > 0.05f) area = r;
                } catch (NumberFormatException ignored) {
                    // keep the full area
                }
            }
        }
        String target = intent.getStringExtra("target");
        surface.setUsb(area, target != null && target.length() <= 80 ? target : null, intent.hasExtra("area"));
    }

    private void stopBluetooth() {
        handler.removeCallbacks(leaveRange);
        if (pen != null) {
            pen.stop();
            pen = null;
            unregisterReceiver(adapterState);
        }
    }

    /** Bluetooth turned off and on (e.g. from the quick settings): start the pen again, or it would never be found. */
    private final BroadcastReceiver adapterState = new BroadcastReceiver() {
        @Override
        public void onReceive(Context c, Intent i) {
            if (pen == null) return;
            int state = i.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR);
            if (state == BluetoothAdapter.STATE_TURNING_OFF || state == BluetoothAdapter.STATE_OFF) {
                pen.stop();
                onStatus("Bluetooth is off. The pen starts again when Bluetooth is turned back on.", false);
            } else if (state == BluetoothAdapter.STATE_ON) {
                pen.start();
            }
        }
    };

    @Override
    public void onStatus(String status, boolean connected) {
        surface.setStatus(status);
    }

    @Override
    public void onSettings(String orientation, float aspect, String label) {
        int req = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE;
        if ("landscape-flipped".equals(orientation)) req = ActivityInfo.SCREEN_ORIENTATION_REVERSE_LANDSCAPE;
        else if ("portrait".equals(orientation)) req = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT;
        else if ("portrait-flipped".equals(orientation)) req = ActivityInfo.SCREEN_ORIENTATION_REVERSE_PORTRAIT;
        setRequestedOrientation(req);
        surface.setBluetooth(aspect < 0.2f || aspect > 5f ? 0 : aspect, label);
    }

    private void hideSystemBars() {
        View d = getWindow().getDecorView();
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = d.getWindowInsetsController();
            if (c != null) {
                c.hide(WindowInsets.Type.systemBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            d.setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
    }

    /**
     * Skip the firmware's touch hook. On the WAVE (Netronix/Allwinner), Activity.dispatchTouchEvent treats any drag as
     * scrolling: it switches the E-Ink panel to a fast mode (ntx.eink_control.GLOBAL_REFRESH, 0x40200010), and ~2 s after
     * the pen lifts the system does a full flashing refresh (GC16). Nothing is drawn here, so that refresh is pure waste.
     * Hand events straight to the window instead, which is what stock Android's Activity does (minus onUserInteraction,
     * which nothing here needs).
     */
    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        return getWindow().superDispatchTouchEvent(ev) || onTouchEvent(ev);
    }

    @Override
    public boolean dispatchGenericMotionEvent(MotionEvent ev) {
        return getWindow().superDispatchGenericMotionEvent(ev) || onGenericMotionEvent(ev);
    }

    // Volume and menu keys would otherwise pop up system UI over the surface; Back still leaves.
    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN || keyCode == KeyEvent.KEYCODE_MENU) return true;
        return super.onKeyDown(keyCode, event);
    }

    // ------------------------------------------------------------------ Bluetooth: pen events → HID reports

    /**
     * Android ends hover right before the pen touches down (HOVER_EXIT, then DOWN). Leaving range for that instant would
     * make the computer drop and re-create the pen, so leaving range waits a moment and a touch cancels it.
     */
    private final Runnable leaveRange = () -> {
        if (pen != null && lastReport != null) {
            byte[] r = lastReport.clone();
            r[0] = 0;
            r[5] = r[6] = 0;
            send(r);
        }
    };

    void onPen(MotionEvent e) {
        if (e.getActionMasked() == MotionEvent.ACTION_DOWN) surface.penDown(e.getX(), e.getY());
        if (pen == null) return;
        int tool = e.getToolType(0);
        if (tool != MotionEvent.TOOL_TYPE_STYLUS && tool != MotionEvent.TOOL_TYPE_ERASER) return; // fingers do nothing
        boolean eraser = tool == MotionEvent.TOOL_TYPE_ERASER;
        boolean contact;
        switch (e.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
            case MotionEvent.ACTION_MOVE:
                contact = true;
                break;
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL:
            case MotionEvent.ACTION_HOVER_ENTER:
            case MotionEvent.ACTION_HOVER_MOVE:
                contact = false;
                break;
            case MotionEvent.ACTION_HOVER_EXIT:
                handler.removeCallbacks(leaveRange);
                handler.postDelayed(leaveRange, 80);
                return;
            default:
                return;
        }
        handler.removeCallbacks(leaveRange);
        RectF area = surface.areaPixels();
        // The digitizer runs at ~320 Hz; send every sample (PenLink merges only what the link can't carry).
        for (int h = 0; h < e.getHistorySize(); h++) {
            send(sample(area, contact, eraser, e.getHistoricalX(h), e.getHistoricalY(h), e.getHistoricalPressure(h),
                    e.getHistoricalAxisValue(MotionEvent.AXIS_TILT, h), e.getHistoricalAxisValue(MotionEvent.AXIS_ORIENTATION, h)));
        }
        send(sample(area, contact, eraser, e.getX(), e.getY(), e.getPressure(),
                e.getAxisValue(MotionEvent.AXIS_TILT), e.getAxisValue(MotionEvent.AXIS_ORIENTATION)));
    }

    private void send(byte[] r) {
        lastReport = r;
        pen.send(r);
    }

    /**
     * Android gives tilt as an angle from vertical plus a direction; HID wants X and Y tilt. Android derives
     * orientation = atan2(-sin(tiltX), sin(tiltY)) and tilt = acos(cos(tiltX)·cos(tiltY)) from the digitizer, already
     * turned with the screen; this undoes that.
     */
    static byte[] sample(RectF area, boolean contact, boolean eraser, float x, float y, float pressure, float tilt, float orientation) {
        float u = area.width() > 0 ? (x - area.left) / area.width() : 0;
        float v = area.height() > 0 ? (y - area.top) / area.height() : 0;
        double t = Math.min(Math.abs(tilt), Math.toRadians(85));
        int tx = (int) Math.round(Math.toDegrees(Math.atan(Math.tan(t) * -Math.sin(orientation))));
        int ty = (int) Math.round(Math.toDegrees(Math.atan(Math.tan(t) * Math.cos(orientation))));
        return PenLink.report(true, contact, eraser, u, v, pressure, tx, ty);
    }

    void onButton(String id) {
        if ("stop".equals(id)) {
            if (pen != null) {
                // Bluetooth: back to the home screen (USB: whatever was there before the computer started this screen).
                Intent home = new Intent(this, HomeActivity.class);
                home.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                startActivity(home);
            }
            finish();
        } else if ("bluetooth".equals(id)) {
            try {
                startActivity(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS));
            } catch (android.content.ActivityNotFoundException ignored) {
                // no Bluetooth settings screen
            }
        }
    }

    /** Draws the mapped area and status once; swallows all input (and hands pen events to the activity in Bluetooth mode). */
    private final class SurfaceView extends View {
        private final Paint frame = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint dashed = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint outside = new Paint();
        private final Paint label = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint hint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint button = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint buttonText = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final List<String> buttonIds = new ArrayList<>();
        private final List<RectF> buttonRects = new ArrayList<>();
        private String pressed;
        private long hintUntil;
        private final Runnable clearHint = this::invalidate;
        private RectF area = new RectF(0, 0, 1, 1); // fractions of the view
        private String target, status;
        private boolean started, bluetooth;
        private float aspect;

        SurfaceView(Context c) {
            super(c);
            float d = c.getResources().getDisplayMetrics().density;
            frame.setStyle(Paint.Style.STROKE);
            frame.setStrokeWidth(2 * d);
            frame.setColor(Color.BLACK);
            dashed.setStyle(Paint.Style.STROKE);
            dashed.setStrokeWidth(1 * d);
            dashed.setColor(Color.GRAY);
            dashed.setPathEffect(new DashPathEffect(new float[] {6 * d, 6 * d}, 0));
            outside.setColor(Color.rgb(0xE8, 0xE8, 0xE8));
            label.setColor(Color.DKGRAY);
            label.setTextSize(13 * d);
            hint.setColor(Color.GRAY);
            hint.setTextSize(11 * d);
            button.setStyle(Paint.Style.STROKE);
            button.setStrokeWidth(1.5f * d);
            button.setColor(Color.BLACK);
            buttonText.setColor(Color.BLACK);
            buttonText.setTextSize(14 * d);
            setBackgroundColor(Color.WHITE);
            setKeepScreenOn(true);
            setFocusable(true);
        }

        void setUsb(RectF a, String t, boolean fromComputer) {
            bluetooth = false;
            area = a;
            target = t;
            started = fromComputer;
            invalidate();
        }

        void setBluetooth(float aspectRatio, String label) {
            bluetooth = true;
            aspect = aspectRatio;
            target = label;
            fitArea(getWidth(), getHeight());
            invalidate();
        }

        void setStatus(String s) {
            status = s;
            invalidate();
        }

        /** Bluetooth: the largest centered rectangle with the computer screen's shape (or the whole tablet). */
        private void fitArea(int w, int h) {
            if (!bluetooth) return;
            if (aspect <= 0 || w <= 0 || h <= 0) {
                area = new RectF(0, 0, 1, 1);
                return;
            }
            float view = (float) w / h;
            if (view > aspect) {
                float fw = aspect / view;
                area = new RectF((1 - fw) / 2, 0, (1 + fw) / 2, 1);
            } else {
                float fh = view / aspect;
                area = new RectF(0, (1 - fh) / 2, 1, (1 + fh) / 2);
            }
        }

        /** The pen touched a button: say that buttons take a finger (the pen keeps drawing on the computer). */
        void penDown(float x, float y) {
            if (buttonAt(x, y) == null) return;
            hintUntil = System.currentTimeMillis() + 4000;
            invalidate();
            removeCallbacks(clearHint);
            postDelayed(clearHint, 4100);
        }

        @Override
        protected void onAttachedToWindow() {
            super.onAttachedToWindow();
            // Deliver pen samples as they come (~320 a second) instead of batched once per display frame, which on
            // this E-Ink tablet is every ~60 ms and made the Bluetooth pen jumpy.
            if (Build.VERSION.SDK_INT >= 30) requestUnbufferedDispatch(InputDevice.SOURCE_CLASS_POINTER);
        }

        RectF areaPixels() {
            float w = getWidth(), h = getHeight();
            return new RectF(area.left * w, area.top * h, area.right * w, area.bottom * h);
        }

        @Override
        protected void onSizeChanged(int w, int h, int oldw, int oldh) {
            super.onSizeChanged(w, h, oldw, oldh);
            fitArea(w, h);
        }

        @Override
        protected void onDraw(Canvas c) {
            float w = getWidth(), h = getHeight();
            float d = getResources().getDisplayMetrics().density;
            RectF r = areaPixels();
            // Outside the mapped area: light grey (the pen still works there; it pins to the nearest edge).
            if (r.top > 0) c.drawRect(0, 0, w, r.top, outside);
            if (r.bottom < h) c.drawRect(0, r.bottom, w, h, outside);
            if (r.left > 0) c.drawRect(0, r.top, r.left, r.bottom, outside);
            if (r.right < w) c.drawRect(r.right, r.top, w, r.bottom, outside);
            float in = frame.getStrokeWidth() / 2;
            c.drawRect(r.left + in, r.top + in, r.right - in, r.bottom - in, frame);

            // A center cross helps aim without looking down.
            float t = 18 * d;
            c.drawLine(r.centerX() - t, r.centerY(), r.centerX() + t, r.centerY(), dashed);
            c.drawLine(r.centerX(), r.centerY() - t, r.centerX(), r.centerY() + t, dashed);

            drawButtons(c, d);
            float x = r.left + 12 * d, y = r.top + 22 * d, maxW = r.width() - 24 * d;
            if (!buttonRects.isEmpty() && buttonRects.get(buttonRects.size() - 1).bottom > r.top) {
                // keep the text clear of the buttons
                maxW = Math.min(maxW, buttonRects.get(buttonRects.size() - 1).left - x - 12 * d);
            }
            if (bluetooth) {
                c.drawText("MobiScribe Draw: Bluetooth pen" + (target != null ? " (" + target + ")" : ""), x, y, label);
                y += 18 * d;
                for (String line : wrap(status != null ? status : "Starting Bluetooth…", hint, maxW)) {
                    c.drawText(line, x, y, hint);
                    y += 15 * d;
                }
                c.drawText("Tap Stop with your finger to end. The buttons ignore the pen.", x, y, hint);
            } else if (started) {
                c.drawText("MobiScribe Draw: the pen is drawing on your computer" + (target != null ? " (" + target + ")" : ""), x, y, label);
                c.drawText("Stop from the computer, or tap Stop here with your finger.", x, y + 18 * d, hint);
            } else {
                c.drawText("MobiScribe Draw", x, y, label);
                c.drawText("Start it from MobiScribe Draw on your computer (USB cable, USB debugging on).", x, y + 18 * d, hint);
            }
        }

        /** Buttons at the top-right corner of the screen, laid out right to left. */
        private void drawButtons(Canvas c, float d) {
            buttonIds.clear();
            buttonRects.clear();
            List<String[]> b = new ArrayList<>();
            b.add(new String[] {"stop", "Stop"});
            if (bluetooth) b.add(new String[] {"bluetooth", "Bluetooth settings"});
            float right = getWidth() - 10 * d, top = 10 * d, h = 40 * d;
            for (String[] it : b) {
                float w = buttonText.measureText(it[1]) + 32 * d;
                RectF rect = new RectF(right - w, top, right, top + h);
                c.drawRect(rect, outside); // erase what's behind
                c.drawRoundRect(rect, 6 * d, 6 * d, button);
                c.drawText(it[1], rect.left + 16 * d, rect.centerY() + 5 * d, buttonText);
                buttonIds.add(it[0]);
                buttonRects.add(rect);
                right = rect.left - 10 * d;
            }
            if (System.currentTimeMillis() < hintUntil && !buttonRects.isEmpty()) {
                String msg = "Tap the buttons with your finger. The pen only draws, so it can't press them by accident.";
                float w = buttonText.measureText(msg) + 24 * d;
                RectF first = buttonRects.get(0);
                RectF box = new RectF(first.right - w, first.bottom + 8 * d, first.right, first.bottom + 44 * d);
                c.drawRect(box, outside);
                c.drawRoundRect(box, 6 * d, 6 * d, button);
                c.drawText(msg, box.left + 12 * d, box.centerY() + 5 * d, buttonText);
            }
        }

        private String buttonAt(float x, float y) {
            for (int i = 0; i < buttonRects.size(); i++) {
                RectF r = new RectF(buttonRects.get(i));
                r.inset(-8, -8);
                if (r.contains(x, y)) return buttonIds.get(i);
            }
            return null;
        }

        /** Fingers press the buttons; they do nothing else here. */
        private void onFinger(MotionEvent e) {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    pressed = buttonAt(e.getX(), e.getY());
                    break;
                case MotionEvent.ACTION_UP:
                    String id = buttonAt(e.getX(), e.getY());
                    if (id != null && id.equals(pressed)) onButton(id);
                    pressed = null;
                    break;
                case MotionEvent.ACTION_CANCEL:
                    pressed = null;
                    break;
                default:
                    break;
            }
        }

        private List<String> wrap(String s, Paint p, float maxW) {
            List<String> out = new ArrayList<>();
            String rest = s;
            while (!rest.isEmpty()) {
                int n = p.breakText(rest, true, Math.max(50, maxW), null);
                if (n < rest.length()) {
                    int sp = rest.lastIndexOf(' ', n);
                    if (sp > 0) n = sp + 1;
                }
                out.add(rest.substring(0, n).trim());
                rest = rest.substring(n);
            }
            return out;
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            if (e.getActionMasked() == MotionEvent.ACTION_DOWN && Build.VERSION.SDK_INT < 30) requestUnbufferedDispatch(e);
            if (e.getToolType(0) == MotionEvent.TOOL_TYPE_FINGER) onFinger(e);
            else onPen(e);
            return true; // swallow pen + finger
        }

        @Override
        public boolean onHoverEvent(MotionEvent e) {
            onPen(e);
            return true;
        }

        @Override
        public boolean onGenericMotionEvent(MotionEvent e) {
            return true;
        }
    }
}

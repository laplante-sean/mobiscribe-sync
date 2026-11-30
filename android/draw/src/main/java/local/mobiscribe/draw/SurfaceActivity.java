package local.mobiscribe.draw;

import android.app.Activity;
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
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;

/**
 * The drawing surface. While it is on screen the pen drives the computer: the computer app reads the pen straight from
 * the tablet's digitizer over USB (adb) and turns it into Windows pen input. This screen only
 *  - takes every pen and finger event so nothing else on the tablet reacts,
 *  - keeps the screen awake,
 *  - shows the area that maps to the computer's screen, drawn once (E-Ink: no animation, no live ink).
 *
 * Extras (set by the computer app when it starts this screen):
 *  - "orientation": landscape | landscape-flipped | portrait | portrait-flipped (how the user holds the tablet)
 *  - "area": "left,top,right,bottom" as fractions of this screen: the part that maps to the computer's screen
 *  - "target": a short label for that screen, e.g. "Display 1 · 2560×1440"
 */
public final class SurfaceActivity extends Activity {
    private SurfaceView surface;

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
        surface.set(area, target != null && target.length() <= 80 ? target : null, intent.hasExtra("area"));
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

    // Volume and menu keys would otherwise pop up system UI over the surface; Back still leaves.
    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN || keyCode == KeyEvent.KEYCODE_MENU) return true;
        return super.onKeyDown(keyCode, event);
    }

    /** Draws the mapped area once; swallows all input. */
    private static final class SurfaceView extends View {
        private final Paint frame = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint dashed = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint outside = new Paint();
        private final Paint label = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint hint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private RectF area = new RectF(0, 0, 1, 1);
        private String target;
        private boolean started;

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
            setBackgroundColor(Color.WHITE);
            setKeepScreenOn(true);
            setFocusable(true);
        }

        void set(RectF a, String t, boolean fromComputer) {
            area = a;
            target = t;
            started = fromComputer;
            invalidate();
        }

        @Override
        protected void onDraw(Canvas c) {
            float w = getWidth(), h = getHeight();
            float d = getResources().getDisplayMetrics().density;
            RectF r = new RectF(area.left * w, area.top * h, area.right * w, area.bottom * h);
            // Outside the mapped area: light grey (the pen still works there; it pins to the nearest edge).
            if (r.top > 0) c.drawRect(0, 0, w, r.top, outside);
            if (r.bottom < h) c.drawRect(0, r.bottom, w, h, outside);
            if (r.left > 0) c.drawRect(0, r.top, r.left, r.bottom, outside);
            if (r.right < w) c.drawRect(r.right, r.top, w, r.bottom, outside);
            float in = frame.getStrokeWidth() / 2;
            c.drawRect(r.left + in, r.top + in, r.right - in, r.bottom - in, frame);

            // Corner ticks help aim without looking down.
            float t = 18 * d;
            c.drawLine(r.centerX() - t, r.centerY(), r.centerX() + t, r.centerY(), dashed);
            c.drawLine(r.centerX(), r.centerY() - t, r.centerX(), r.centerY() + t, dashed);

            float x = r.left + 12 * d, y = r.top + 22 * d;
            if (started) {
                c.drawText("MobiScribe Draw: the pen is drawing on your computer" + (target != null ? " (" + target + ")" : ""), x, y, label);
                c.drawText("Stop from the computer, or press Back here.", x, y + 18 * d, hint);
            } else {
                c.drawText("MobiScribe Draw", x, y, label);
                c.drawText("Start it from MobiScribe Draw on your computer (USB cable, USB debugging on). Back to leave.", x, y + 18 * d, hint);
            }
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            return true; // swallow pen + finger
        }

        @Override
        public boolean onGenericMotionEvent(MotionEvent e) {
            return true; // swallow hover
        }

        @Override
        public boolean onHoverEvent(MotionEvent e) {
            return true;
        }
    }
}

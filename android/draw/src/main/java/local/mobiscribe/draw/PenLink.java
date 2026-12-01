package local.mobiscribe.draw;

import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattServer;
import android.bluetooth.BluetoothGattServerCallback;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.AdvertiseCallback;
import android.bluetooth.le.AdvertiseData;
import android.bluetooth.le.AdvertiseSettings;
import android.bluetooth.le.BluetoothLeAdvertiser;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;
import android.util.Log;

import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * The Bluetooth pen link to MobiScribe Draw for Windows: a small Bluetooth LE service, used without pairing.
 *
 * Why not a standard Bluetooth pen (HID over GATT)? That needs pairing, and once Windows had paired with the tablet it
 * could never reconnect (it gave up without reaching the tablet). Windows also took the tablet's classic profiles and
 * listed it as an audio device. Unpaired connections always worked, so the Windows app connects to this service
 * instead and injects the pen exactly as it does over USB.
 *
 * Service {@link #SERVICE}:
 *  - pen (notify): one 9-byte report per pen sample, see {@link #report}
 *  - settings (write): UTF-8 "orientation=landscape;aspect=1.7778;label=display 1, 2560x1440" from the computer
 *
 * Link speed: the computer asks for a short connection interval (the Windows app does, on Windows 11). The tablet can't
 * do it reliably: an app can only ask through a GATT client on the same link, and on this tablet such a client makes
 * the link drop (after ~30 s when left open, or soon after it closes).
 *
 * Callbacks to the listener run on the main thread.
 */
final class PenLink {
    interface Listener {
        void onStatus(String status, boolean connected);

        /** The computer chose how the tablet is held and the shape of the screen it draws on (aspect 0 = whole tablet). */
        void onSettings(String orientation, float aspect, String label);
    }

    static final UUID SERVICE = UUID.fromString("7a1e0001-8c2d-4b8e-9b6a-3d0c5e6f7a10");
    static final UUID PEN = UUID.fromString("7a1e0002-8c2d-4b8e-9b6a-3d0c5e6f7a10");
    static final UUID SETTINGS = UUID.fromString("7a1e0003-8c2d-4b8e-9b6a-3d0c5e6f7a10");
    private static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    static final int MAX_XY = 32767, MAX_PRESSURE = 4095;
    private static final String TAG = "MobiScribeDraw";

    /**
     * One pen sample, 9 bytes:
     *   byte 0: bit 0 tip touching, bit 2 eraser end (inverted), bit 3 eraser touching, bit 4 in range
     *   bytes 1-2 X, 3-4 Y (0..32767 across the mapped area), 5-6 pressure (0..4095), little-endian;
     *   byte 7 X tilt, byte 8 Y tilt (degrees, -90..90, signed)
     */
    static byte[] report(boolean inRange, boolean contact, boolean eraser, float x, float y, float pressure, int tiltX, int tiltY) {
        int bits = 0;
        if (inRange) {
            bits |= 0x10;
            if (eraser) bits |= 0x04 | (contact ? 0x08 : 0);
            else if (contact) bits |= 0x01;
        }
        int ix = Math.round(clamp(x, 0, 1) * MAX_XY), iy = Math.round(clamp(y, 0, 1) * MAX_XY);
        int p = contact ? Math.max(1, Math.round(clamp(pressure, 0, 1) * MAX_PRESSURE)) : 0;
        return new byte[] {(byte) bits, (byte) ix, (byte) (ix >> 8), (byte) iy, (byte) (iy >> 8), (byte) p, (byte) (p >> 8),
                (byte) Math.max(-90, Math.min(90, tiltX)), (byte) Math.max(-90, Math.min(90, tiltY))};
    }

    private static float clamp(float v, float lo, float hi) {
        return v < lo ? lo : v > hi ? hi : v;
    }

    private final Context context;
    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());
    private BluetoothManager manager;
    private BluetoothGattServer server;
    private BluetoothLeAdvertiser advertiser;
    private BluetoothGattCharacteristic pen;
    /** Computers that subscribed to the pen (the Windows app does; anything else that connects gets nothing). */
    private final Map<String, BluetoothDevice> subscribed = new HashMap<>();
    private final ArrayDeque<byte[]> queue = new ArrayDeque<>();
    private boolean inFlight, advertising, running;
    private long inFlightSince, secondStart;
    private int sentThisSecond, queuedThisSecond;

    PenLink(Context context, Listener listener) {
        this.context = context.getApplicationContext();
        this.listener = listener;
    }

    // ------------------------------------------------------------------ start / stop

    void start() {
        if (running) return;
        try {
            manager = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
            BluetoothAdapter adapter = manager == null ? null : manager.getAdapter();
            if (adapter == null) { status("This tablet has no Bluetooth.", false); return; }
            if (!adapter.isEnabled()) { status("Bluetooth is off. It starts again when Bluetooth is turned back on.", false); return; }
            advertiser = adapter.getBluetoothLeAdvertiser();
            if (advertiser == null) { status("This tablet can't act as a Bluetooth LE device.", false); return; }
            server = manager.openGattServer(context, serverCallback);
            if (server == null) { status("Couldn't start Bluetooth.", false); return; }
            running = true;
            BluetoothGattService s = new BluetoothGattService(SERVICE, BluetoothGattService.SERVICE_TYPE_PRIMARY);
            pen = new BluetoothGattCharacteristic(PEN, BluetoothGattCharacteristic.PROPERTY_NOTIFY, BluetoothGattCharacteristic.PERMISSION_READ);
            pen.addDescriptor(new BluetoothGattDescriptor(CCCD, BluetoothGattDescriptor.PERMISSION_READ | BluetoothGattDescriptor.PERMISSION_WRITE));
            s.addCharacteristic(pen);
            s.addCharacteristic(new BluetoothGattCharacteristic(SETTINGS, BluetoothGattCharacteristic.PROPERTY_WRITE,
                    BluetoothGattCharacteristic.PERMISSION_WRITE));
            if (!server.addService(s)) status("Couldn't start Bluetooth (service).", false);
            status("Starting Bluetooth…", false);
        } catch (SecurityException e) {
            status("Bluetooth permission was not granted.", false);
        }
    }

    void stop() {
        if (!running) return;
        running = false;
        main.removeCallbacksAndMessages(null);
        try {
            if (advertiser != null && advertising) advertiser.stopAdvertising(advertiseCallback);
            if (server != null) {
                for (BluetoothDevice d : manager.getConnectedDevices(BluetoothProfile.GATT_SERVER)) server.cancelConnection(d);
                server.close();
            }
        } catch (SecurityException ignored) {
            // permission revoked: nothing more to release
        }
        advertising = false;
        synchronized (this) {
            subscribed.clear();
            queue.clear();
            inFlight = false;
        }
        server = null;
    }

    private void startAdvertising() {
        if (!running || advertising) return;
        AdvertiseSettings settings = new AdvertiseSettings.Builder()
                .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
                .setConnectable(true)
                .setTimeout(0)
                .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_MEDIUM)
                .build();
        AdvertiseData data = new AdvertiseData.Builder().addServiceUuid(new ParcelUuid(SERVICE)).build();
        AdvertiseData scan = new AdvertiseData.Builder().setIncludeDeviceName(true).build();
        try {
            advertiser.startAdvertising(settings, data, scan, advertiseCallback);
        } catch (SecurityException e) {
            status("Bluetooth permission was not granted.", false);
        }
    }

    private final AdvertiseCallback advertiseCallback = new AdvertiseCallback() {
        @Override
        public void onStartSuccess(AdvertiseSettings settingsInEffect) {
            advertising = true;
            if (subscribed.isEmpty()) status(waitingText(), false);
        }

        @Override
        public void onStartFailure(int errorCode) {
            advertising = false;
            status("Couldn't advertise over Bluetooth (error " + errorCode + ").", false);
        }
    };

    private static String waitingText() {
        return "Waiting for your computer: in MobiScribe Draw on the computer, choose Bluetooth and press Start drawing. "
                + "No pairing needed.";
    }

    // ------------------------------------------------------------------ GATT server callbacks (binder threads)

    private final BluetoothGattServerCallback serverCallback = new BluetoothGattServerCallback() {
        @Override
        public void onServiceAdded(int status, BluetoothGattService service) {
            main.post(() -> {
                if (!running) return;
                if (status != BluetoothGatt.GATT_SUCCESS) status("Couldn't start Bluetooth (service error " + status + ").", false);
                else startAdvertising();
            });
        }

        @Override
        public void onConnectionStateChange(BluetoothDevice device, int status, int newState) {
            main.post(() -> onConnection(device, newState == BluetoothProfile.STATE_CONNECTED));
        }

        @Override
        public void onDescriptorReadRequest(BluetoothDevice device, int requestId, int offset, BluetoothGattDescriptor d) {
            boolean on;
            synchronized (PenLink.this) {
                on = subscribed.containsKey(device.getAddress());
            }
            respond(device, requestId, new byte[] {(byte) (on ? 1 : 0), 0});
        }

        @Override
        public void onDescriptorWriteRequest(BluetoothDevice device, int requestId, BluetoothGattDescriptor d, boolean preparedWrite,
                                             boolean responseNeeded, int offset, byte[] value) {
            boolean on = value != null && value.length > 0 && (value[0] & 1) != 0;
            main.post(() -> {
                if (!running) return;
                if (on) {
                    synchronized (PenLink.this) {
                        subscribed.put(device.getAddress(), device);
                    }
                    status("Connected to " + deviceName(device) + ". The pen is drawing on it.", true);
                } else {
                    synchronized (PenLink.this) {
                        subscribed.remove(device.getAddress());
                    }
                }
            });
            if (responseNeeded) respond(device, requestId, null);
        }

        @Override
        public void onCharacteristicWriteRequest(BluetoothDevice device, int requestId, BluetoothGattCharacteristic c, boolean preparedWrite,
                                                 boolean responseNeeded, int offset, byte[] value) {
            if (SETTINGS.equals(c.getUuid()) && value != null) applySettings(new String(value, StandardCharsets.UTF_8));
            if (responseNeeded) respond(device, requestId, null);
        }

        @Override
        public void onNotificationSent(BluetoothDevice device, int status) {
            synchronized (PenLink.this) {
                inFlight = false;
                sentThisSecond++;
                long now = System.currentTimeMillis();
                if (now - secondStart >= 1000) {
                    if (secondStart > 0 && queuedThisSecond > 0)
                        Log.d(TAG, "rate: " + queuedThisSecond + " samples in, " + sentThisSecond + " reports out per second");
                    secondStart = now;
                    sentThisSecond = queuedThisSecond = 0;
                }
            }
            pump();
        }
    };

    private void respond(BluetoothDevice device, int requestId, byte[] value) {
        try {
            if (server != null) server.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, 0, value);
        } catch (SecurityException ignored) {
            // permission revoked
        }
    }

    /** "orientation=landscape;aspect=1.7778;label=display 1, 2560x1440" (unknown keys are ignored). */
    private void applySettings(String s) {
        String orientation = "landscape", label = null;
        float aspect = 0;
        for (String part : s.split(";")) {
            int i = part.indexOf('=');
            if (i <= 0) continue;
            String k = part.substring(0, i).trim(), v = part.substring(i + 1).trim();
            if (k.equals("orientation")) orientation = v;
            else if (k.equals("label") && v.length() <= 80) label = v;
            else if (k.equals("aspect")) {
                try {
                    aspect = Float.parseFloat(v);
                } catch (NumberFormatException ignored) {
                    aspect = 0;
                }
            }
        }
        String o = orientation, l = label;
        float a = aspect;
        main.post(() -> {
            if (running) listener.onSettings(o, a, l);
        });
    }

    private void onConnection(BluetoothDevice device, boolean up) {
        if (!running) return;
        if (up) {
            main.removeCallbacks(confirmDisconnects);
            if (subscribed.isEmpty()) status("Connecting to " + deviceName(device) + "…", false);
        } else {
            // A "disconnected" for one link doesn't always mean the computer is gone (computers may open more than one
            // link to the same tablet): check what is really still connected.
            main.removeCallbacks(confirmDisconnects);
            main.postDelayed(confirmDisconnects, 700);
        }
    }

    private final Runnable confirmDisconnects = () -> {
        if (!running) return;
        try {
            List<BluetoothDevice> live = new ArrayList<>(manager.getConnectedDevices(BluetoothProfile.GATT_SERVER));
            boolean dropped = false;
            for (BluetoothDevice d : new ArrayList<>(subscribed.values())) {
                boolean still = false;
                for (BluetoothDevice l : live) still |= l.getAddress().equals(d.getAddress());
                if (still) continue;
                synchronized (this) {
                    subscribed.remove(d.getAddress());
                }
                dropped = true;
            }
            if (dropped) {
                synchronized (this) {
                    queue.clear();
                    inFlight = false;
                }
                if (subscribed.isEmpty()) status("Disconnected. " + waitingText(), false);
            }
            if (!advertising) startAdvertising();
        } catch (SecurityException e) {
            status("Bluetooth permission was not granted.", false);
        }
    };


    private static String deviceName(BluetoothDevice d) {
        try {
            String n = d.getName();
            return n != null && !n.isEmpty() ? n : "your computer";
        } catch (SecurityException e) {
            return "your computer";
        }
    }

    private void status(String s, boolean isConnected) {
        Log.i(TAG, s);
        main.post(() -> listener.onStatus(s, isConnected));
    }

    // ------------------------------------------------------------------ sending

    /**
     * Queues one report. Android allows one notification in flight. Every sample is sent while the link keeps up (a fast
     * link carries 300+ a second); only when it falls behind are consecutive moves with the same buttons merged (the
     * newest position wins). A change of tip/eraser/range state is never merged away.
     */
    void send(byte[] r) {
        if (subscribed.isEmpty()) return;
        synchronized (this) {
            queuedThisSecond++;
            byte[] tail = queue.peekLast();
            if (queue.size() >= 4 && tail != null && tail[0] == r[0]) queue.pollLast();
            queue.addLast(r);
            while (queue.size() > 64) queue.pollFirst();
        }
        pump();
    }

    @SuppressWarnings("deprecation") // the (device, characteristic, confirm, value) overload is API 33+
    private void pump() {
        byte[] r;
        BluetoothDevice target = null;
        synchronized (this) {
            // A notification that never completes (link went away mid-send) must not stall the pen for good.
            if (inFlight && System.currentTimeMillis() - inFlightSince > 1000) inFlight = false;
            if (inFlight || queue.isEmpty() || server == null) return;
            for (BluetoothDevice d : subscribed.values()) { target = d; break; } // one computer at a time
            if (target == null) return;
            r = queue.pollFirst();
            inFlight = true;
            inFlightSince = System.currentTimeMillis();
        }
        boolean ok = false;
        try {
            BluetoothGattServer s = server;
            if (s != null) {
                pen.setValue(r);
                ok = s.notifyCharacteristicChanged(target, pen, false);
            }
        } catch (SecurityException ignored) {
            // permission revoked
        }
        if (!ok) {
            synchronized (this) {
                inFlight = false;
            }
        }
    }
}

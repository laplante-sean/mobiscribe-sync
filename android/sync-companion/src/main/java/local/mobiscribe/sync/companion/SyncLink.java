package local.mobiscribe.sync.companion;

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

import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/**
 * Sends a bundle of notebooks to MobiScribe Sync on the computer over Bluetooth LE, without pairing (MobiScribe Sync
 * connects and pulls). Replaces Android's Bluetooth file sharing, which needed "Receive files" on the computer each time.
 *
 * Service {@link #SERVICE}:
 *  - control (write): "send" (the computer wants the notebooks), "from &lt;offset&gt;" (start streaming there),
 *    "ack &lt;sha256&gt;" (saved; mark them sent), "cancel"
 *  - data (notify): after "send", a header:
 *      "MSYNC1 size=&lt;bytes&gt; sha256=&lt;hex&gt; notebooks=&lt;n&gt; name=&lt;file name&gt;" (size=0: nothing new)
 *    then, once the computer answers "from &lt;offset&gt;", the bundle from that offset in chunks, each prefixed with its
 *    offset (4 bytes, little-endian). Windows can lose notifications under load, so the computer checks the offsets and
 *    asks "from &lt;offset&gt;" again on a gap or a stall; that works mid-stream and after the end, until it sends "ack".
 *    A computer that kept part of the same bundle (same SHA-256) after a dropped link resumes instead of starting over.
 *    The SHA-256 checks the whole bundle.
 *
 * Speed: the link runs at the computer's choice of interval (Windows: 60 ms, about 15-40 KB/s here). The tablet can't
 * ask for a faster one reliably (an app can only ask through a GATT client on the same link, and on this tablet that
 * makes the link drop), and Chromium's Web Bluetooth can't either. Transfers resume after a dropped link, and only
 * changed notebooks are sent by default, so a typical sync is small.
 *
 * Callbacks to the listener run on the main thread; {@link Listener#makeBundle} runs on a worker thread.
 */
final class SyncLink {
    interface Listener {
        void onStatus(String status);

        /** Pack what should be sent into a file; null when nothing is new. */
        Bundle makeBundle() throws Exception;

        /** The computer saved the bundle with this checksum: mark its notebooks as sent. */
        void onDelivered(Bundle b);

        /** Nothing more to do (sent and confirmed, or nothing new): Bluetooth sync can end. */
        void onFinished();
    }

    static final class Bundle {
        final File file;
        final String name, sha256;
        final int notebooks;
        final Object tag; // what the listener needs to mark as sent

        Bundle(File file, String name, String sha256, int notebooks, Object tag) {
            this.file = file;
            this.name = name;
            this.sha256 = sha256;
            this.notebooks = notebooks;
            this.tag = tag;
        }
    }

    static final UUID SERVICE = UUID.fromString("7a1e0101-8c2d-4b8e-9b6a-3d0c5e6f7a10");
    static final UUID CONTROL = UUID.fromString("7a1e0102-8c2d-4b8e-9b6a-3d0c5e6f7a10");
    static final UUID DATA = UUID.fromString("7a1e0103-8c2d-4b8e-9b6a-3d0c5e6f7a10");
    private static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    private static final String TAG = "MobiScribeSync";
    /** Upper bound on the stream rate (the link itself is usually slower), so other Bluetooth traffic keeps a share. */
    static int maxBytesPerSecond = 64 * 1024;
    /** Largest notification. Large ones are split into many radio packets (this link negotiates 27-byte packets). */
    static int maxChunk = 509;
    /**
     * Flow control: send this much, then wait for the computer's next "from". A continuous stream of notifications
     * starves the other direction (the computer's requests took seconds to arrive), so the computer could neither ask
     * for a lost piece in time nor keep up; with windows it asks for each next window and gaps are repaired at once.
     */
    static int window = 64 * 1024;

    private final Context context;
    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());
    private BluetoothManager manager;
    private BluetoothGattServer server;
    private BluetoothLeAdvertiser advertiser;
    private BluetoothGattCharacteristic data;
    private boolean running, advertising;

    // One transfer at a time.
    private volatile BluetoothDevice peer;
    private volatile Thread sender;
    private volatile Bundle sending;
    private volatile int mtu = 23;
    private final Object sent = new Object();
    private boolean notificationDone;
    private volatile int debugCount;
    private final Object resume = new Object();
    private long resumeFrom = -1;
    private volatile long lastAsk = -1;
    private volatile int repeatAsks;
    private boolean acked;

    SyncLink(Context context, Listener listener) {
        this.context = context.getApplicationContext();
        this.listener = listener;
    }

    /** True from start() until stop(): the user wants the tablet visible (survives internal restarts). */
    private volatile boolean wanted;

    void start() {
        wanted = true;
        setUp();
    }

    void stop() {
        wanted = false;
        tearDown();
    }

    private void setUp() {
        if (running) return;
        try {
            manager = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
            BluetoothAdapter adapter = manager == null ? null : manager.getAdapter();
            if (adapter == null) { status("This tablet has no Bluetooth."); return; }
            if (!adapter.isEnabled()) { status("Bluetooth is off."); return; }
            advertiser = adapter.getBluetoothLeAdvertiser();
            if (advertiser == null) { status("This tablet can't act as a Bluetooth LE device."); return; }
            server = manager.openGattServer(context, callback);
            if (server == null) { status("Couldn't start Bluetooth."); return; }
            running = true;
            BluetoothGattService s = new BluetoothGattService(SERVICE, BluetoothGattService.SERVICE_TYPE_PRIMARY);
            s.addCharacteristic(new BluetoothGattCharacteristic(CONTROL, BluetoothGattCharacteristic.PROPERTY_WRITE,
                    BluetoothGattCharacteristic.PERMISSION_WRITE));
            data = new BluetoothGattCharacteristic(DATA, BluetoothGattCharacteristic.PROPERTY_NOTIFY, BluetoothGattCharacteristic.PERMISSION_READ);
            data.addDescriptor(new BluetoothGattDescriptor(CCCD, BluetoothGattDescriptor.PERMISSION_READ | BluetoothGattDescriptor.PERMISSION_WRITE));
            s.addCharacteristic(data);
            if (!server.addService(s)) status("Couldn't start Bluetooth (service).");
        } catch (SecurityException e) {
            status("Bluetooth permission was not granted.");
        }
    }

    private void tearDown() {
        if (!running) return;
        running = false;
        cancelTransfer();
        try {
            if (advertiser != null && advertising) advertiser.stopAdvertising(advertiseCallback);
            if (server != null) {
                for (BluetoothDevice d : manager.getConnectedDevices(BluetoothProfile.GATT_SERVER)) server.cancelConnection(d);
                server.close();
            }
        } catch (SecurityException ignored) {
            // permission revoked
        }
        advertising = false;
        server = null;
    }

    boolean isRunning() {
        return wanted;
    }

    private void startAdvertising() {
        if (!running || advertising) return;
        AdvertiseSettings settings = new AdvertiseSettings.Builder()
                .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
                .setConnectable(true)
                .setTimeout(0)
                .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_MEDIUM)
                .build();
        AdvertiseData adv = new AdvertiseData.Builder().addServiceUuid(new ParcelUuid(SERVICE)).build();
        AdvertiseData scan = new AdvertiseData.Builder().setIncludeDeviceName(true).build();
        try {
            advertiser.startAdvertising(settings, adv, scan, advertiseCallback);
        } catch (SecurityException e) {
            status("Bluetooth permission was not granted.");
        }
    }

    private final AdvertiseCallback advertiseCallback = new AdvertiseCallback() {
        @Override
        public void onStartSuccess(AdvertiseSettings s) {
            advertising = true;
            status("Waiting for MobiScribe Sync on your computer. Keep this screen open; the computer finds the tablet by itself.");
        }

        @Override
        public void onStartFailure(int errorCode) {
            advertising = false;
            status("Couldn't advertise over Bluetooth (error " + errorCode + ").");
        }
    };

    // ------------------------------------------------------------------ GATT server (binder threads)

    private final BluetoothGattServerCallback callback = new BluetoothGattServerCallback() {
        @Override
        public void onServiceAdded(int status, BluetoothGattService service) {
            main.post(() -> {
                if (running && status == BluetoothGatt.GATT_SUCCESS) startAdvertising();
                else if (running) status("Couldn't start Bluetooth (service error " + status + ").");
            });
        }

        @Override
        public void onConnectionStateChange(BluetoothDevice device, int status, int newState) {
            if (newState == BluetoothProfile.STATE_CONNECTED) {
                // nothing yet: the computer subscribes and asks for "send"
            } else {
                // Computers may open more than one link; only act when this computer is really gone.
                main.postDelayed(() -> {
                    try {
                        for (BluetoothDevice d : manager.getConnectedDevices(BluetoothProfile.GATT_SERVER))
                            if (d.getAddress().equals(device.getAddress())) return;
                    } catch (SecurityException ignored) {
                        // treat as gone
                    }
                    BluetoothDevice p = peer;
                    boolean midTransfer = p != null && p.getAddress().equals(device.getAddress()) && sender != null;
                    if (p != null && p.getAddress().equals(device.getAddress())) cancelTransfer();
                    if (midTransfer && running) restart("The link dropped; the computer picks up where it left off when it reconnects.");
                }, 700);
            }
        }

        @Override
        public void onMtuChanged(BluetoothDevice device, int m) {
            mtu = m;
        }

        @Override
        public void onDescriptorReadRequest(BluetoothDevice device, int requestId, int offset, BluetoothGattDescriptor d) {
            respond(device, requestId, new byte[] {0, 0});
        }

        @Override
        public void onDescriptorWriteRequest(BluetoothDevice device, int requestId, BluetoothGattDescriptor d, boolean preparedWrite,
                                             boolean responseNeeded, int offset, byte[] value) {
            if (responseNeeded) respond(device, requestId, null);
        }

        @Override
        public void onCharacteristicWriteRequest(BluetoothDevice device, int requestId, BluetoothGattCharacteristic c, boolean preparedWrite,
                                                 boolean responseNeeded, int offset, byte[] value) {
            if (responseNeeded) respond(device, requestId, null);
            if (!CONTROL.equals(c.getUuid()) || value == null) return;
            String cmd = new String(value, StandardCharsets.UTF_8).trim();
            if (cmd.equals("send")) beginTransfer(device);
            else if (cmd.startsWith("from ")) {
                long at;
                try {
                    at = Math.max(0, Long.parseLong(cmd.substring(5).trim()));
                } catch (NumberFormatException e) {
                    at = 0;
                }
                // The same offset asked for again and again: what we send isn't arriving (this tablet's Bluetooth chip
                // sometimes jams its outgoing data while the link stays up). Restart; the computer reconnects and resumes.
                repeatAsks = at == lastAsk ? repeatAsks + 1 : 0;
                lastAsk = at;
                if (repeatAsks >= 3) {
                    repeatAsks = 0;
                    Log.i(TAG, "the computer keeps asking for " + at + ": restarting the Bluetooth service");
                    main.post(() -> restart("The connection got stuck; reconnecting…"));
                    return;
                }
                synchronized (resume) {
                    resumeFrom = at;
                    resume.notifyAll();
                }
            }
            else if (cmd.startsWith("ack ")) delivered(cmd.substring(4).trim());
            else if (cmd.equals("cancel")) cancelTransfer();
        }

        @Override
        public void onNotificationSent(BluetoothDevice device, int status) {
            if (status != BluetoothGatt.GATT_SUCCESS || debugCount < 3) Log.d(TAG, "notification sent, status " + status);
            synchronized (sent) {
                notificationDone = true;
                sent.notifyAll();
            }
        }
    };

    private void respond(BluetoothDevice device, int requestId, byte[] value) {
        try {
            if (server != null) server.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, 0, value);
        } catch (SecurityException ignored) {
            // permission revoked
        }
    }

    /** A GATT client on the same link is the only way an app can ask for a short connection interval (faster transfer). */


    // ------------------------------------------------------------------ transfer

    private synchronized void beginTransfer(BluetoothDevice device) {
        if (sender != null) return; // already sending
        peer = device;
        lastAsk = -1;
        repeatAsks = 0;
        Thread t = new Thread(() -> runTransfer(device), "msync-send");
        sender = t;
        t.start();
    }

    private void runTransfer(BluetoothDevice device) {
        try {
            status("The computer asked for your notebooks. Packing…");
            Bundle b = listener.makeBundle();
            sending = b;
            if (b == null) {
                notify(device, "MSYNC1 size=0 notebooks=0".getBytes(StandardCharsets.UTF_8));
                status("Nothing new to send. Your computer is up to date.");
                finishSoon();
                return;
            }
            long size = b.file.length();
            synchronized (resume) {
                resumeFrom = -1;
                acked = false;
            }
            notify(device, ("MSYNC1 size=" + size + " window=" + window + " sha256=" + b.sha256 + " notebooks=" + b.notebooks + " name=" + b.name)
                    .getBytes(StandardCharsets.UTF_8));
            long pos = -1;
            synchronized (resume) {
                long until = System.currentTimeMillis() + 15000;
                while (resumeFrom < 0 && System.currentTimeMillis() < until && Thread.currentThread() == sender) resume.wait(500);
            }
            debugCount = 0;
            long start = System.currentTimeMillis(), lastStatus = 0, streamed = 0, windowEnd = 0;
            boolean first = true;
            try (RandomAccessFile raf = new RandomAccessFile(b.file, "r")) {
                while (Thread.currentThread() == sender) {
                    synchronized (resume) {
                        if (acked) break;
                        if (resumeFrom >= 0) {
                            // "from": the start, a resume after a dropped link, or a gap the computer noticed.
                            if (!first) Log.d(TAG, "resend from " + resumeFrom + " (was at " + pos + ")");
                            pos = Math.min(resumeFrom, size);
                            resumeFrom = -1;
                            windowEnd = Math.min(size, pos + window);
                            if (first && pos > 0) Log.i(TAG, "resuming at " + pos + " of " + size);
                            first = false;
                        }
                    }
                    if (pos < 0) throw new IOException("the computer didn't answer");
                    if (pos >= windowEnd) {
                        // Window sent (or everything): wait for the computer to ask for the next one (or a piece again),
                        // or to confirm the whole bundle.
                        if (pos >= size) status("Sent " + b.notebooks + " notebooks (" + size / 1024 + " KB). Waiting for the computer to confirm…");
                        synchronized (resume) {
                            long until = System.currentTimeMillis() + (pos >= size ? 30000 : 10000);
                            while (!acked && resumeFrom < 0 && System.currentTimeMillis() < until && Thread.currentThread() == sender)
                                resume.wait(200);
                            if (acked) break;
                            if (resumeFrom < 0) throw new IOException(pos >= size ? "the computer didn't confirm" : "the computer stopped asking");
                        }
                        continue;
                    }
                    int payload = Math.max(16, Math.min(maxChunk, mtu - 3)) - 4;
                    int n = (int) Math.min(payload, windowEnd - pos);
                    byte[] pkt = new byte[4 + n];
                    pkt[0] = (byte) pos;
                    pkt[1] = (byte) (pos >> 8);
                    pkt[2] = (byte) (pos >> 16);
                    pkt[3] = (byte) (pos >> 24);
                    raf.seek(pos);
                    raf.readFully(pkt, 4, n);
                    notify(device, pkt);
                    pos += n;
                    streamed += n;
                    // Pacing: stay at or under maxBytesPerSecond on average.
                    long ahead = streamed * 1000 / maxBytesPerSecond - (System.currentTimeMillis() - start);
                    if (ahead > 0) Thread.sleep(ahead);
                    long now = System.currentTimeMillis();
                    if (now - lastStatus > 1000) {
                        lastStatus = now;
                        long kbps = (now - start) > 0 ? streamed * 1000 / (now - start) / 1024 : 0;
                        status("Sending " + b.notebooks + " notebooks: " + (pos * 100 / Math.max(1, size)) + "% (" + kbps + " KB/s)…");
                    }
                }
            }
            Log.i(TAG, "transfer finished: " + streamed + " bytes streamed for a " + size + "-byte bundle in "
                    + (System.currentTimeMillis() - start) / 1000 + " s, mtu " + mtu);
        } catch (Exception e) {
            if (Thread.currentThread() == sender) {
                status("Sending failed: " + e.getMessage());
                // A failed transfer can leave the stack stuck (the next notification never goes out): start afresh.
                main.post(() -> restart("Sending failed (" + e.getMessage() + "); reconnecting…"));
            }
        } finally {
            synchronized (this) {
                if (sender == Thread.currentThread()) sender = null;
            }
        }
    }

    /** One notification, waiting for the previous one to go out (Android allows one in flight). */
    @SuppressWarnings("deprecation") // the (device, characteristic, confirm, value) overload is API 33+
    private void notify(BluetoothDevice device, byte[] value) throws IOException, InterruptedException {
        for (int attempt = 0; ; attempt++) {
            BluetoothGattServer s = server;
            if (s == null) throw new IOException("Bluetooth stopped");
            boolean ok;
            synchronized (sent) {
                notificationDone = false;
                try {
                    data.setValue(value);
                    ok = s.notifyCharacteristicChanged(device, data, false);
                    if (debugCount++ < 3 || !ok) Log.d(TAG, "notify " + value.length + " bytes -> " + ok + " (attempt " + attempt + ", mtu " + mtu + ")");
                } catch (SecurityException e) {
                    throw new IOException("Bluetooth permission was not granted");
                }
                if (ok) {
                    long until = System.currentTimeMillis() + 5000;
                    while (!notificationDone) {
                        long left = until - System.currentTimeMillis();
                        if (left <= 0) throw new IOException("the computer stopped answering");
                        sent.wait(left);
                    }
                    return;
                }
            }
            if (attempt > 50) throw new IOException("the link is busy");
            Thread.sleep(20); // stack busy: try again shortly
        }
    }

    private void delivered(String sha) {
        Bundle b = sending;
        if (b == null || !b.sha256.equalsIgnoreCase(sha)) return;
        sending = null;
        synchronized (resume) {
            acked = true;
            resume.notifyAll();
        }
        main.post(() -> {
            listener.onDelivered(b);
            status("Done: " + b.notebooks + " notebooks are on your computer.");
        });
        finishSoon();
    }

    private void cancelTransfer() {
        synchronized (this) {
            sender = null; // the sending thread notices and stops
        }
        peer = null;
        synchronized (sent) {
            notificationDone = true;
            sent.notifyAll();
        }
        synchronized (resume) {
            resume.notifyAll();
        }
    }

    /** End Bluetooth sync shortly (the computer gets the last reply and disconnects first). */
    private void finishSoon() {
        main.postDelayed(() -> {
            if (wanted) listener.onFinished();
        }, 1500);
    }

    /** Stop and start the Bluetooth service (clears a stuck stack); the computer reconnects and resumes. */
    private void restart(String why) {
        if (!running) return;
        Log.i(TAG, "restarting the Bluetooth service: " + why);
        tearDown();
        main.postDelayed(() -> {
            if (!wanted) return;
            setUp();
            status(why);
        }, 1000);
    }

    private void status(String s) {
        Log.i(TAG, s);
        main.post(() -> listener.onStatus(s));
    }
}

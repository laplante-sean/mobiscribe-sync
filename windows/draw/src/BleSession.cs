// A drawing session over Bluetooth LE: the tablet app (MobiScribe Draw, "Start Bluetooth pen") reads its own pen and
// sends one 9-byte report per sample over a small GATT service, used without pairing. This side finds the tablet,
// tells it how it's held and the shape of the screen, injects the reports as a Windows pen, and reconnects by itself
// whenever the link drops, until stopped.
//
// Why not a standard Bluetooth pen (HID over GATT)? Once Windows had paired with the tablet it could never reconnect
// to it (it gave up without reaching the tablet); unpaired connections always worked. See docs/development.md.
using System;
using System.Drawing;
using System.Reflection;
using System.Threading;
using Windows.Devices.Bluetooth;
using Windows.Devices.Bluetooth.Advertisement;
using Windows.Devices.Bluetooth.GenericAttributeProfile;
using Windows.Foundation;
using Windows.Security.Cryptography;

namespace MobiScribeDraw
{
    public sealed class BleSession : IPenSession
    {
        // Must match android/draw/.../PenLink.java.
        public static readonly Guid Service = new Guid("7a1e0001-8c2d-4b8e-9b6a-3d0c5e6f7a10");
        static readonly Guid PenUuid = new Guid("7a1e0002-8c2d-4b8e-9b6a-3d0c5e6f7a10");
        static readonly Guid SettingsUuid = new Guid("7a1e0003-8c2d-4b8e-9b6a-3d0c5e6f7a10");
        const int MaxXY = 32767, MaxPressure = 4095;

        readonly SessionOptions opt;
        readonly Action<string> log, status;
        readonly AutoResetEvent wake = new AutoResetEvent(false);
        readonly object gate = new object();
        PenInjector injector;
        Thread worker;
        volatile bool stopping;
        bool finished;
        public event Action<string> Stopped;
        public int Reports;     // received so far (diagnostics)
        public bool CountOnly;  // diagnostics: count reports, don't move the pointer

        public BleSession(SessionOptions opt, Action<string> log, Action<string> status)
        {
            this.opt = opt;
            this.log = log;
            this.status = status;
        }

        public void Start()
        {
            BluetoothAdapter a = Wait(BluetoothAdapter.GetDefaultAsync(), 5000);
            if (a == null || !a.IsLowEnergySupported) throw new Exception("This computer has no Bluetooth LE.");
            injector = new PenInjector();
            worker = new Thread(Run);
            worker.IsBackground = true;
            worker.Name = "bluetooth-pen";
            worker.Start();
        }

        public void Stop()
        {
            lock (gate)
            {
                if (finished) return;
                finished = true;
                stopping = true;
            }
            wake.Set();
            if (worker != null && worker != Thread.CurrentThread) worker.Join(5000);
            if (injector != null) { injector.Dispose(); injector = null; }
            Action<string> h = Stopped;
            if (h != null) h(null);
        }

        public void Dispose() { Stop(); }

        // ------------------------------------------------------------------ connection loop

        void Run()
        {
            bool told = false;
            while (!stopping)
            {
                if (!told) status("Looking for the tablet: open MobiScribe Draw on it and tap Start Bluetooth pen.");
                ulong addr = Find(8000);
                if (addr == 0)
                {
                    told = true;
                    continue;
                }
                told = false;
                try
                {
                    Connect(addr);
                }
                catch (Exception e)
                {
                    if (!stopping) log("Bluetooth: " + Message(e));
                }
                if (!stopping)
                {
                    if (injector != null) injector.Release();
                    status("The tablet disconnected. Reconnecting when it's back…");
                    wake.WaitOne(1500);
                }
            }
        }

        /// <summary>Scan for the tablet's advertisement; 0 if not seen within the time.</summary>
        ulong Find(int ms)
        {
            long found = 0;
            ManualResetEvent seen = new ManualResetEvent(false);
            BluetoothLEAdvertisementWatcher w = new BluetoothLEAdvertisementWatcher();
            w.ScanningMode = BluetoothLEScanningMode.Active;
            w.AdvertisementFilter.Advertisement.ServiceUuids.Add(Service);
            w.Received += new TypedEventHandler<BluetoothLEAdvertisementWatcher, BluetoothLEAdvertisementReceivedEventArgs>((s, e) =>
            {
                if (Interlocked.CompareExchange(ref found, (long)e.BluetoothAddress, 0) == 0) seen.Set();
            });
            w.Start();
            int waited = 0;
            while (!stopping && waited < ms && !seen.WaitOne(200)) waited += 200;
            w.Stop();
            return (ulong)Interlocked.Read(ref found);
        }

        void Connect(ulong addr)
        {
            BluetoothLEDevice device = Wait(BluetoothLEDevice.FromBluetoothAddressAsync(addr), 10000);
            if (device == null) throw new Exception("couldn't open the tablet.");
            GattDeviceService service = null;
            GattCharacteristic pen = null;
            TypedEventHandler<GattCharacteristic, GattValueChangedEventArgs> onValue = (c, e) => OnReport(e);
            TypedEventHandler<BluetoothLEDevice, object> onStatus = (d, e) => wake.Set();
            IDisposable fast = null;
            try
            {
                GattDeviceServicesResult sr = Wait(device.GetGattServicesForUuidAsync(Service, BluetoothCacheMode.Uncached), 20000);
                if (sr.Status != GattCommunicationStatus.Success || sr.Services.Count == 0)
                    throw new Exception("the tablet didn't answer (" + sr.Status + ").");
                service = sr.Services[0];
                pen = One(Wait(service.GetCharacteristicsForUuidAsync(PenUuid, BluetoothCacheMode.Uncached), 10000));
                GattCharacteristic settings = One(Wait(service.GetCharacteristicsForUuidAsync(SettingsUuid, BluetoothCacheMode.Uncached), 10000));

                // How the tablet is held and the screen's shape: the tablet turns its screen and frames the matching area.
                double aspect = opt.KeepProportions ? (double)opt.Target.Width / opt.Target.Height : 0;
                string text = string.Format(System.Globalization.CultureInfo.InvariantCulture, "orientation={0};aspect={1:0.####};label={2}",
                    opt.Orientation, aspect, (opt.TargetLabel ?? "").Replace(";", ","));
                GattCommunicationStatus ws = Wait(settings.WriteValueAsync(CryptographicBuffer.ConvertStringToBinary(text, BinaryStringEncoding.Utf8)), 10000);
                if (ws != GattCommunicationStatus.Success) throw new Exception("couldn't send the settings (" + ws + ").");

                pen.ValueChanged += onValue;
                device.ConnectionStatusChanged += onStatus;
                GattCommunicationStatus ns = Wait(pen.WriteClientCharacteristicConfigurationDescriptorAsync(
                    GattClientCharacteristicConfigurationDescriptorValue.Notify), 10000);
                if (ns != GattCommunicationStatus.Success) throw new Exception("couldn't subscribe to the pen (" + ns + ").");

                fast = RequestFastLink(device);
                log("Connected to the tablet over Bluetooth" + (fast != null ? " (fast link requested)." : "."));
                status("Drawing over Bluetooth. The pen controls " + opt.TargetLabel + ".");
                while (!stopping && device.ConnectionStatus == BluetoothConnectionStatus.Connected) wake.WaitOne(1000);
                if (!stopping) log("The tablet disconnected.");
            }
            finally
            {
                if (fast != null) try { fast.Dispose(); } catch { }
                if (pen != null) pen.ValueChanged -= onValue;
                device.ConnectionStatusChanged -= onStatus;
                if (service != null) service.Dispose();
                device.Dispose();
            }
        }

        /// <summary>
        /// Ask Windows for a short connection interval: by default it slows a new link to 60 ms, which caps the pen at
        /// ~16 updates a second. BluetoothLEDevice.RequestPreferredConnectionParameters is Windows 11 only, so it's looked
        /// up at run time (this compiles against older Windows metadata too); elsewhere the link keeps Windows' default.
        /// The request lasts until it's disposed.
        /// </summary>
        static IDisposable RequestFastLink(BluetoothLEDevice device)
        {
            try
            {
                MethodInfo m = typeof(BluetoothLEDevice).GetMethod("RequestPreferredConnectionParameters");
                Type p = typeof(BluetoothLEDevice).Assembly.GetType("Windows.Devices.Bluetooth.BluetoothLEPreferredConnectionParameters");
                if (m == null || p == null) return null;
                object throughput = p.GetProperty("ThroughputOptimized").GetValue(null, null);
                return m.Invoke(device, new[] { throughput }) as IDisposable;
            }
            catch
            {
                return null;
            }
        }

        static GattCharacteristic One(GattCharacteristicsResult r)
        {
            if (r.Status != GattCommunicationStatus.Success || r.Characteristics.Count == 0)
                throw new Exception("the tablet's Bluetooth service is incomplete (" + r.Status + "). Update the tablet app.");
            return r.Characteristics[0];
        }

        // ------------------------------------------------------------------ reports

        void OnReport(GattValueChangedEventArgs e)
        {
            PenInjector inj = injector;
            if (inj == null || stopping) return;
            byte[] b;
            CryptographicBuffer.CopyToByteArray(e.CharacteristicValue, out b);
            if (b == null || b.Length < 9) return;
            Interlocked.Increment(ref Reports);
            if (CountOnly) return;
            int bits = b[0];
            PenFrame f = new PenFrame();
            f.InRange = (bits & 0x10) != 0;
            f.Contact = (bits & (0x01 | 0x08)) != 0;
            f.Eraser = (bits & 0x04) != 0;
            double u = BitConverter.ToUInt16(b, 1) / (double)MaxXY, v = BitConverter.ToUInt16(b, 3) / (double)MaxXY;
            Point pt = Mapping.ToScreen(u, v, new RectangleF(0, 0, 1, 1), opt.Target); // the tablet already framed the area
            f.X = pt.X;
            f.Y = pt.Y;
            f.Pressure = f.Contact ? Mapping.Pressure(BitConverter.ToUInt16(b, 5), MaxPressure, opt.PressureGamma) : 0;
            f.TiltX = (sbyte)b[7];
            f.TiltY = (sbyte)b[8];
            lock (gate)
            {
                if (!finished) inj.Send(f);
            }
        }

        // ------------------------------------------------------------------ WinRT async without await (C# 5, .NET Framework)

        static T Wait<T>(IAsyncOperation<T> op, int timeoutMs)
        {
            int start = Environment.TickCount;
            while (op.Status == AsyncStatus.Started)
            {
                if (Environment.TickCount - start > timeoutMs)
                {
                    op.Cancel();
                    throw new TimeoutException("timed out");
                }
                Thread.Sleep(15);
            }
            if (op.Status == AsyncStatus.Error) throw op.ErrorCode;
            if (op.Status == AsyncStatus.Canceled) throw new OperationCanceledException();
            return op.GetResults();
        }

        static string Message(Exception e)
        {
            return e is TimeoutException ? "the tablet stopped answering." : e.Message;
        }
    }
}

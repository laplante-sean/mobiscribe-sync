// One drawing session: put the drawing screen on the tablet, stream the raw pen events over adb, inject them as a
// Windows pen. Stops by itself if the cable is pulled or the drawing screen is left on the tablet.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Threading;

namespace MobiScribeDraw
{
    public sealed class SessionOptions
    {
        public Rectangle Target;        // virtual-screen pixels
        public string TargetLabel;      // shown on the tablet
        public string Orientation;      // landscape | landscape-flipped | portrait | portrait-flipped
        public bool KeepProportions;
        public double PressureGamma;    // 1 = linear; < 1 softer
    }

    /// <summary>A running pen session: USB (<see cref="Session"/>) or Bluetooth (<see cref="BleSession"/>).</summary>
    public interface IPenSession : IDisposable
    {
        void Start();
        void Stop();
        event Action<string> Stopped; // reason (null when stopped by the user)
    }

    public sealed class Session : IPenSession
    {
        public const string Package = "local.mobiscribe.draw";
        const string Activity = Package + "/.SurfaceActivity";

        // Linux input event codes
        const int EV_SYN = 0, EV_KEY = 1, EV_ABS = 3;
        const int SYN_REPORT = 0, SYN_DROPPED = 3;
        const int ABS_X = 0, ABS_Y = 1, ABS_PRESSURE = 0x18, ABS_TILT_X = 0x1a, ABS_TILT_Y = 0x1b;
        // The WAVE's digitizer also declares BTN_STYLUS/BTN_STYLUS2, but its pen has no side buttons: tip and eraser only.
        const int BTN_TOOL_PEN = 0x140, BTN_TOOL_RUBBER = 0x141, BTN_TOUCH = 0x14a;

        readonly Adb adb;
        readonly SessionOptions opt;
        readonly Action<string> log;
        PenDevice pen;
        PenInjector injector;
        Process stream;
        Thread reader, watchdog;
        volatile bool stopping;
        volatile int rotation;
        RectangleF area;
        public event Action<string> Stopped; // reason (null when stopped by the user)

        public Session(Adb adb, SessionOptions opt, Action<string> log)
        {
            this.adb = adb;
            this.opt = opt;
            this.log = log;
        }

        /// <summary>Set up and start. Throws with a user-facing message on failure.</summary>
        public void Start()
        {
            pen = adb.FindPen();
            if (pen == null) throw new Exception("No pen digitizer found on this device.");
            log("Pen: " + pen.Name + " (" + (pen.MaxX + 1) + "x" + (pen.MaxY + 1) + ", " + (pen.MaxPressure + 1) + " pressure levels)");

            EnsureTabletApp();

            bool portrait = opt.Orientation.StartsWith("portrait");
            double viewW = portrait ? pen.MaxY + 1 : pen.MaxX + 1, viewH = portrait ? pen.MaxX + 1 : pen.MaxY + 1;
            area = Mapping.ActiveArea(viewW, viewH, opt.Target.Width, opt.Target.Height, opt.KeepProportions);
            string areaArg = string.Format(System.Globalization.CultureInfo.InvariantCulture, "{0:0.####},{1:0.####},{2:0.####},{3:0.####}",
                area.Left, area.Top, area.Right, area.Bottom);
            string label = (opt.TargetLabel ?? "").Replace("'", "").Replace("\"", "");
            string o = adb.Shell("am start -W -n " + Activity + " --es orientation " + opt.Orientation + " --es area " + areaArg + " --es target '" + label + "'", 20000);
            if (o.Contains("Error")) throw new Exception("Couldn't open the drawing screen on the tablet: " + o.Trim());

            // The screen turns to the requested orientation; read the rotation Android actually applied.
            int r = -1;
            for (int i = 0; i < 20 && r < 0; i++)
            {
                r = adb.Rotation();
                if (r < 0) Thread.Sleep(150);
            }
            rotation = r < 0 ? (portrait ? 3 : 0) : r;
            Thread.Sleep(400);
            int again = adb.Rotation();
            if (again >= 0) rotation = again;

            injector = new PenInjector();
            stream = adb.Stream("exec-out", "cat " + pen.Path);
            reader = new Thread(ReadLoop);
            reader.IsBackground = true;
            reader.Name = "pen-reader";
            reader.Priority = ThreadPriority.AboveNormal;
            reader.Start();
            watchdog = new Thread(WatchLoop);
            watchdog.IsBackground = true;
            watchdog.Start();
            log("Drawing: tablet " + (portrait ? "portrait" : "landscape") + " (rotation " + rotation * 90 + "°) → " + opt.TargetLabel);
        }

        void EnsureTabletApp()
        {
            // Install whenever the tablet's copy differs from the one inside this exe (byte for byte), so a new exe
            // always brings its own tablet app without anyone having to bump a version number.
            string have = adb.InstalledApkHash(Package);
            byte[] apk = EmbeddedApk();
            if (apk == null)
            {
                if (have == null) throw new Exception("The tablet app isn't installed, and this build doesn't include it. Install MobiScribe-Draw.apk with adb.");
                return;
            }
            string want;
            using (System.Security.Cryptography.SHA256 sha = System.Security.Cryptography.SHA256.Create())
                want = BitConverter.ToString(sha.ComputeHash(apk)).Replace("-", "").ToLowerInvariant();
            if (have == want) return;
            string tmp = Path.Combine(Path.GetTempPath(), "MobiScribe-Draw-tablet-" + want.Substring(0, 12) + ".apk");
            File.WriteAllBytes(tmp, apk);
            try
            {
                log(have == null ? "Installing the tablet app…" : "Updating the tablet app…");
                string o = adb.Run(120000, "install", "-r", tmp);
                if (o.Contains("INSTALL_FAILED_UPDATE_INCOMPATIBLE") || o.Contains("signatures do not match"))
                {
                    // Each release is signed with its own throwaway key; the app keeps no data, so replace it.
                    adb.Run(60000, "uninstall", Package);
                    o = adb.Run(120000, "install", tmp);
                }
                if (!o.Contains("Success")) throw new Exception("Couldn't install the tablet app: " + o.Trim());
                log("Tablet app installed.");
            }
            finally
            {
                try { File.Delete(tmp); } catch { }
            }
        }

        static byte[] EmbeddedApk()
        {
            using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("MobiScribeDraw.tablet.apk"))
            {
                if (s == null) return null;
                MemoryStream m = new MemoryStream();
                s.CopyTo(m);
                return m.ToArray();
            }
        }

        // ------------------------------------------------------------------ streaming

        void ReadLoop()
        {
            string reason = null;
            try
            {
                Stream s = stream.StandardOutput.BaseStream;
                int size = pen.EventSize, off = size - 8; // type/code/value are the last 8 bytes of struct input_event
                byte[] buf = new byte[size * 64];
                int have = 0;
                bool tool = false, rubber = false, touch = false;
                int x = 0, y = 0, p = 0, tx = 0, ty = 0;
                while (!stopping)
                {
                    int n = s.Read(buf, have, buf.Length - have);
                    if (n <= 0) { reason = "The tablet was disconnected."; break; }
                    have += n;
                    int i = 0;
                    for (; i + size <= have; i += size)
                    {
                        int type = BitConverter.ToUInt16(buf, i + off), code = BitConverter.ToUInt16(buf, i + off + 2), value = BitConverter.ToInt32(buf, i + off + 4);
                        if (type == EV_ABS)
                        {
                            if (code == ABS_X) x = value;
                            else if (code == ABS_Y) y = value;
                            else if (code == ABS_PRESSURE) p = value;
                            else if (code == ABS_TILT_X) tx = value;
                            else if (code == ABS_TILT_Y) ty = value;
                        }
                        else if (type == EV_KEY)
                        {
                            bool down = value != 0;
                            if (code == BTN_TOOL_PEN) tool = down;
                            else if (code == BTN_TOOL_RUBBER) rubber = down;
                            else if (code == BTN_TOUCH) touch = down;
                        }
                        else if (type == EV_SYN && code == SYN_REPORT)
                        {
                            Emit(tool, rubber, touch, x, y, p, tx, ty);
                        }
                        else if (type == EV_SYN && code == SYN_DROPPED)
                        {
                            // The kernel buffer overflowed; the next report carries fresh absolute values.
                        }
                    }
                    if (i > 0)
                    {
                        Buffer.BlockCopy(buf, i, buf, 0, have - i);
                        have -= i;
                    }
                }
            }
            catch (Exception e)
            {
                if (!stopping) reason = "Pen stream ended: " + e.Message;
            }
            if (!stopping) Finish(reason);
        }

        void Emit(bool tool, bool rubber, bool touch, int x, int y, int p, int tx, int ty)
        {
            PenFrame f = new PenFrame();
            f.InRange = tool || rubber || touch;
            f.Contact = touch;
            f.Eraser = rubber;
            double u, v, vx, vy;
            Mapping.RawToView((double)x / pen.MaxX, (double)y / pen.MaxY, rotation, out u, out v);
            Point pt = Mapping.ToScreen(u, v, area, opt.Target);
            f.X = pt.X;
            f.Y = pt.Y;
            f.Pressure = touch ? Mapping.Pressure(p, pen.MaxPressure, opt.PressureGamma) : 0;
            Mapping.TiltToView(tx, ty, rotation, out vx, out vy); // the WAVE reports whole degrees
            f.TiltX = (int)Math.Round(vx);
            f.TiltY = (int)Math.Round(vy);
            injector.Send(f);
        }

        void WatchLoop()
        {
            int away = 0;
            while (!stopping)
            {
                Thread.Sleep(1500);
                if (stopping) return;
                try
                {
                    string top = adb.ResumedActivity();
                    if (top.Length > 0 && !top.StartsWith(Package + "/")) away++;
                    else away = 0;
                    if (away >= 2)
                    {
                        Finish("The drawing screen was closed on the tablet.");
                        return;
                    }
                    int r = adb.Rotation();
                    if (r >= 0 && r != rotation)
                    {
                        rotation = r;
                        log("Tablet rotation is now " + r * 90 + "°.");
                    }
                    if (injector != null && injector.Errors > 0)
                    {
                        log("Windows rejected " + injector.Errors + " pen event(s) (error " + injector.LastError + ").");
                        injector.Errors = 0;
                    }
                }
                catch (Exception e)
                {
                    if (!stopping) log("Tablet check failed: " + e.Message);
                }
            }
        }

        // ------------------------------------------------------------------ stopping

        readonly object gate = new object();
        bool finished;

        void Finish(string reason)
        {
            lock (gate)
            {
                if (finished) return;
                finished = true;
                stopping = true;
            }
            try { if (stream != null && !stream.HasExited) stream.Kill(); } catch { }
            if (reader != null && reader != Thread.CurrentThread) reader.Join(2000);
            if (injector != null) { injector.Dispose(); injector = null; }
            if (reason == null)
            {
                // Stopped from the computer: leave the drawing screen on the tablet.
                try { adb.Shell("am force-stop " + Package); } catch { }
            }
            Action<string> h = Stopped;
            if (h != null) h(reason);
        }

        public void Stop() { Finish(null); }

        public void Dispose() { Finish(null); }
    }
}

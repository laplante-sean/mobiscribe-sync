// MobiScribe Draw: use a MobiScribe tablet's pen as a Windows pen tablet over USB.
using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace MobiScribeDraw
{
    static class Program
    {
        [DllImport("user32.dll")] static extern bool GetCursorPos(out PenInjector.POINT p);
        [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);

        // Diagnostic: hover the synthetic pen over known points and print where Windows put the cursor.
        static void Probe()
        {
            PenInjector.POINT home;
            GetCursorPos(out home);
            Console.WriteLine("virtual screen " + SystemInformation.VirtualScreen);
            using (PenInjector inj = new PenInjector())
            {
                foreach (Screen sc in Screen.AllScreens)
                {
                    Console.WriteLine(sc.DeviceName + " " + sc.Bounds + (sc.Primary ? " primary" : ""));
                    System.Drawing.Rectangle b = sc.Bounds;
                    int[][] pts = { new[] { b.Left + 10, b.Top + 10 }, new[] { b.Left + b.Width / 2, b.Top + b.Height / 2 }, new[] { b.Right - 10, b.Bottom - 10 } };
                    foreach (int[] q in pts)
                    {
                        PenFrame f = new PenFrame();
                        f.InRange = true;
                        for (int k = 4; k >= 0; k--)
                        {
                            f.X = q[0] + k;
                            f.Y = q[1] + k;
                            inj.Send(f);
                            Thread.Sleep(30);
                        }
                        Thread.Sleep(150);
                        PenInjector.POINT c;
                        GetCursorPos(out c);
                        Console.WriteLine(string.Format("  sent {0},{1} -> cursor {2},{3}  (delta {4},{5})", q[0], q[1], c.x, c.y, c.x - q[0], c.y - q[1]) + (inj.Errors > 0 ? "  errors " + inj.Errors + " (" + inj.LastError + ")" : ""));
                        inj.Errors = 0;
                    }
                }
                inj.Release();
            }
            SetCursorPos(home.x, home.y);
        }

        [DllImport("user32.dll")]
        static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("kernel32.dll")]
        static extern bool AttachConsole(int pid);

        [STAThread]
        static int Main(string[] args)
        {
            if (args.Length > 0 && args[0] == "--selftest")
            {
                AttachConsole(-1);
                try
                {
                    Mapping.SelfTest();
                    Console.WriteLine("MobiScribe Draw " + BuildInfo.Version + " self-test OK (tablet app " + (BuildInfo.TabletAppEmbedded ? "embedded" : "not embedded") + ")");
                    return 0;
                }
                catch (Exception e)
                {
                    Console.WriteLine(e.Message);
                    return 1;
                }
            }

            // Physical pixels everywhere: pen positions must land on the right pixel on every display, whatever its scaling.
            try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { } // PER_MONITOR_AWARE_V2 (Windows 10 1703+)

            if (args.Length > 0 && args[0] == "--ble-probe")
            {
                // Diagnostic: connect to the tablet's Bluetooth pen for N seconds (default 20) and count the reports
                // (without moving the pointer).
                AttachConsole(-1);
                int secs = args.Length > 1 ? int.Parse(args[1]) : 20;
                SessionOptions o = new SessionOptions();
                o.Target = Screen.PrimaryScreen.Bounds;
                o.TargetLabel = "main display";
                o.Orientation = "landscape";
                o.KeepProportions = true;
                o.PressureGamma = 1;
                BleSession s = new BleSession(o, m => Console.WriteLine("log: " + m), m => Console.WriteLine("status: " + m));
                s.CountOnly = true; // never touches the pointer
                s.Start();
                for (int i = 0; i < secs; i++)
                {
                    Thread.Sleep(1000);
                    Console.WriteLine(i + 1 + " s: " + s.Reports + " reports");
                }
                s.Stop();
                return 0;
            }

            if (args.Length > 0 && args[0] == "--probe")
            {
                AttachConsole(-1);
                Probe();
                return 0;
            }

            bool first;
            using (new Mutex(true, "Local\\MobiScribeDraw", out first))
            {
                if (!first)
                {
                    MessageBox.Show("MobiScribe Draw is already running (look in the tray).", "MobiScribe Draw");
                    return 0;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm());
            }
            return 0;
        }
    }
}

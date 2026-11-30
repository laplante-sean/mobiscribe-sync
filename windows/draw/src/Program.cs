// MobiScribe Draw: use a MobiScribe tablet's pen as a Windows pen tablet over USB.
using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace MobiScribeDraw
{
    static class Program
    {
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
                    Console.WriteLine("MobiScribe Draw " + BuildInfo.Version + " self-test OK (tablet app " + (BuildInfo.ApkVersionCode > 0 ? "embedded, versionCode " + BuildInfo.ApkVersionCode : "not embedded") + ")");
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

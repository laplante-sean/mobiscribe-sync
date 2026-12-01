// The window: where the pen draws, pen options, Start/Stop, and a short log. Minimizes to the tray.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Threading;
using System.Windows.Forms;

namespace MobiScribeDraw
{
    public sealed class MainForm : Form
    {
        sealed class Choice
        {
            public readonly string Value, Text;
            public Choice(string v, string t) { Value = v; Text = t; }
            public override string ToString() { return Text; }
        }

        readonly Settings settings = Settings.Load();
        readonly Label status = new Label();
        readonly ComboBox connection = Combo(), display = Combo(), orientation = Combo(), areaMode = Combo(), pressure = Combo();
        readonly Button startStop = new Button();
        readonly TextBox logBox = new TextBox();
        readonly NotifyIcon tray = new NotifyIcon();
        readonly System.Windows.Forms.Timer poll = new System.Windows.Forms.Timer();
        Adb adb;
        IPenSession session;
        bool busy, checking;

        static ComboBox Combo()
        {
            ComboBox c = new ComboBox();
            c.DropDownStyle = ComboBoxStyle.DropDownList;
            c.Width = 260;
            return c;
        }

        public MainForm()
        {
            Text = "MobiScribe Draw";
            Font = new Font("Segoe UI", 9f);
            AutoScaleMode = AutoScaleMode.Dpi;
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            TableLayoutPanel t = new TableLayoutPanel();
            t.Dock = DockStyle.Fill;
            t.Padding = new Padding(14);
            t.ColumnCount = 2;
            t.AutoSize = true;
            t.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            t.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));

            status.AutoSize = true;
            status.MaximumSize = new Size(420, 0);
            status.Margin = new Padding(0, 0, 0, 10);
            status.Font = new Font(Font, FontStyle.Bold);
            t.Controls.Add(status, 0, 0);
            t.SetColumnSpan(status, 2);

            int row = 1;
            Row(t, "Connection", connection, ref row);
            Heading(t, "Where the pen draws", ref row);
            Row(t, "Computer screen", display, ref row);
            Row(t, "Hold the tablet", orientation, ref row);
            Row(t, "Shape", areaMode, ref row);
            Heading(t, "Pen", ref row);
            Row(t, "Pressure", pressure, ref row);

            startStop.Text = "Start drawing";
            startStop.AutoSize = true;
            startStop.Padding = new Padding(16, 4, 16, 4);
            startStop.Margin = new Padding(0, 14, 0, 8);
            startStop.Click += delegate { Toggle(); };
            LinkLabel test = new LinkLabel();
            test.Text = "Test pen…";
            test.AutoSize = true;
            test.Margin = new Padding(12, 22, 0, 8);
            test.LinkClicked += delegate { new PenTestForm(Log).Show(); };
            FlowLayoutPanel actions = new FlowLayoutPanel();
            actions.AutoSize = true;
            actions.Margin = Padding.Empty;
            actions.Controls.Add(startStop);
            actions.Controls.Add(test);
            t.Controls.Add(actions, 0, row);
            t.SetColumnSpan(actions, 2);
            row++;

            logBox.Multiline = true;
            logBox.ReadOnly = true;
            logBox.ScrollBars = ScrollBars.Vertical;
            logBox.Size = new Size(420, 120);
            logBox.BackColor = SystemColors.Window;
            t.Controls.Add(logBox, 0, row);
            t.SetColumnSpan(logBox, 2);

            Controls.Add(t);
            AutoSize = true;
            AutoSizeMode = AutoSizeMode.GrowAndShrink;

            Fill();
            foreach (ComboBox c in new[] { connection, display, orientation, areaMode, pressure })
                c.SelectedIndexChanged += delegate { SaveChoices(); };
            connection.SelectedIndexChanged += delegate { CheckTablet(); };

            tray.Icon = Icon ?? SystemIcons.Application;
            tray.Text = "MobiScribe Draw";
            tray.Visible = true;
            tray.DoubleClick += delegate { ShowFromTray(); };
            ContextMenuStrip menu = new ContextMenuStrip();
            menu.Items.Add("Show", null, delegate { ShowFromTray(); });
            menu.Items.Add("Start / stop drawing", null, delegate { Toggle(); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Exit", null, delegate { Close(); });
            tray.ContextMenuStrip = menu;
            Resize += delegate { if (WindowState == FormWindowState.Minimized) Hide(); };

            poll.Interval = 3000;
            poll.Tick += delegate { CheckTablet(); };
            poll.Start();
            Shown += delegate { CheckTablet(); };
            PrepareLogFile();
            Log("MobiScribe Draw " + BuildInfo.Version + " started.");
        }

        static void Heading(TableLayoutPanel t, string text, ref int row)
        {
            Label l = new Label();
            l.Text = text;
            l.AutoSize = true;
            l.Font = new Font("Segoe UI", 9f, FontStyle.Bold);
            l.ForeColor = SystemColors.GrayText;
            l.Margin = new Padding(0, 10, 0, 4);
            t.Controls.Add(l, 0, row);
            t.SetColumnSpan(l, 2);
            row++;
        }

        static void Row(TableLayoutPanel t, string label, Control c, ref int row)
        {
            Label l = new Label();
            l.Text = label;
            l.AutoSize = true;
            l.Anchor = AnchorStyles.Left;
            l.Margin = new Padding(0, 4, 12, 4);
            t.Controls.Add(l, 0, row);
            t.Controls.Add(c, 1, row);
            row++;
        }

        static void Select(ComboBox c, string value)
        {
            for (int i = 0; i < c.Items.Count; i++)
                if (((Choice)c.Items[i]).Value == value) { c.SelectedIndex = i; return; }
            if (c.Items.Count > 0) c.SelectedIndex = 0;
        }

        static string Value(ComboBox c)
        {
            Choice ch = c.SelectedItem as Choice;
            return ch == null ? "" : ch.Value;
        }

        /// <summary>Displays left to right, numbered like that; the main one marked.</summary>
        static List<Screen> Screens()
        {
            return Screen.AllScreens.OrderBy(s => s.Bounds.X).ThenBy(s => s.Bounds.Y).ToList();
        }

        static string ScreenText(Screen s, int i)
        {
            return "Display " + (i + 1) + (s.Primary ? " (main)" : "") + ": " + s.Bounds.Width + " × " + s.Bounds.Height
                + (s.Bounds.Height > s.Bounds.Width ? ", portrait" : "");
        }

        bool Bluetooth { get { return Value(connection) == "bluetooth"; } }

        void Fill()
        {
            connection.Items.Add(new Choice("usb", "USB cable"));
            connection.Items.Add(new Choice("bluetooth", "Bluetooth"));
            Select(connection, settings.Connection);

            List<Screen> screens = Screens();
            for (int i = 0; i < screens.Count; i++) display.Items.Add(new Choice(screens[i].DeviceName, ScreenText(screens[i], i)));
            if (screens.Count > 1) display.Items.Add(new Choice("*", "All displays"));
            string want = settings.Display;
            if (want == "") { Screen p = Screen.PrimaryScreen; want = p == null ? "" : p.DeviceName; }
            Select(display, want);

            orientation.Items.Add(new Choice("landscape", "Landscape"));
            orientation.Items.Add(new Choice("landscape-flipped", "Landscape, upside down"));
            orientation.Items.Add(new Choice("portrait", "Portrait"));
            orientation.Items.Add(new Choice("portrait-flipped", "Portrait, upside down"));
            Select(orientation, settings.Orientation);

            areaMode.Items.Add(new Choice("keep", "Keep proportions (circles stay round)"));
            areaMode.Items.Add(new Choice("stretch", "Stretch to fill the whole tablet"));
            Select(areaMode, settings.KeepProportions ? "keep" : "stretch");

            pressure.Items.Add(new Choice("0.6", "Soft: light touch draws dark"));
            pressure.Items.Add(new Choice("1", "Normal"));
            pressure.Items.Add(new Choice("1.6", "Firm: press harder for dark"));
            Select(pressure, settings.PressureGamma < 0.8 ? "0.6" : settings.PressureGamma > 1.3 ? "1.6" : "1");
        }

        void SaveChoices()
        {
            settings.Connection = Value(connection);
            settings.Display = Value(display);
            settings.Orientation = Value(orientation);
            settings.KeepProportions = Value(areaMode) != "stretch";
            double g;
            if (double.TryParse(Value(pressure), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out g)) settings.PressureGamma = g;
            settings.Save();
        }

        void ShowFromTray()
        {
            Show();
            WindowState = FormWindowState.Normal;
            Activate();
        }

        public void Log(string msg)
        {
            if (InvokeRequired) { BeginInvoke(new Action<string>(Log), msg); return; }
            if (logBox.TextLength > 20000) logBox.Text = logBox.Text.Substring(logBox.TextLength - 10000);
            string line = DateTime.Now.ToString("HH:mm:ss") + "  " + msg + Environment.NewLine;
            logBox.AppendText(line);
            try { System.IO.File.AppendAllText(LogFile, DateTime.Now.ToString("yyyy-MM-dd ") + line); } catch { }
        }

        /// <summary>%APPDATA%\MobiScribe Draw\log.txt (started fresh past 1 MB).</summary>
        static readonly string LogFile = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "MobiScribe Draw", "log.txt");

        static void PrepareLogFile()
        {
            try
            {
                System.IO.Directory.CreateDirectory(System.IO.Path.GetDirectoryName(LogFile));
                System.IO.FileInfo f = new System.IO.FileInfo(LogFile);
                if (f.Exists && f.Length > 1024 * 1024) f.Delete();
            }
            catch { }
        }

        void SetStatus(string s)
        {
            status.Text = s;
            tray.Text = ("MobiScribe Draw: " + s).Length > 63 ? "MobiScribe Draw" : "MobiScribe Draw: " + s;
        }

        // ------------------------------------------------------------------ tablet detection

        void CheckTablet()
        {
            if (busy || session != null || checking) return;
            if (Bluetooth)
            {
                // No way to see the tablet before connecting: Start looks for it.
                SetStatus("Bluetooth: on the tablet, open MobiScribe Draw and tap Start Bluetooth pen. Then press Start drawing here.");
                startStop.Enabled = true;
                return;
            }
            checking = true;
            ThreadPool.QueueUserWorkItem(delegate
            {
                string text;
                bool ready = false;
                try
                {
                    if (adb == null)
                    {
                        string exe = Adb.Find(settings.AdbPath);
                        if (exe != null) adb = new Adb(exe);
                    }
                    if (adb == null) text = "adb not found. Install Android platform-tools (winget install Google.PlatformTools).";
                    else
                    {
                        string problem;
                        List<string> devs = adb.Devices(out problem);
                        if (devs.Count > 0)
                        {
                            adb.Serial = devs[0];
                            text = "Tablet connected" + (devs.Count > 1 ? " (" + devs.Count + " devices; using " + devs[0] + ")" : "") + ".";
                            ready = true;
                        }
                        else text = problem ?? "No tablet. Connect it with a USB cable and turn on USB debugging.";
                    }
                }
                catch (Exception e)
                {
                    text = "adb problem: " + e.Message;
                }
                BeginInvoke(new Action(delegate
                {
                    checking = false;
                    if (session != null || busy || Bluetooth) return;
                    SetStatus(text);
                    startStop.Enabled = ready;
                }));
            });
        }

        // ------------------------------------------------------------------ start / stop

        void Toggle()
        {
            if (busy) return;
            if (session != null)
            {
                IPenSession running = session;
                startStop.Enabled = false;
                ThreadPool.QueueUserWorkItem(delegate { running.Stop(); }); // adb calls: keep the window responsive
                return;
            }
            bool bt = Bluetooth;
            if (!bt && (adb == null || adb.Serial == null)) { CheckTablet(); return; }

            SessionOptions o = new SessionOptions();
            string d = Value(display);
            List<Screen> screens = Screens();
            if (d == "*")
            {
                o.Target = SystemInformation.VirtualScreen;
                o.TargetLabel = "all displays";
            }
            else
            {
                int i = Math.Max(0, screens.FindIndex(x => x.DeviceName == d));
                o.Target = screens[i].Bounds;
                o.TargetLabel = "display " + (i + 1) + ", " + o.Target.Width + "x" + o.Target.Height;
            }
            o.Orientation = Value(orientation);
            o.KeepProportions = Value(areaMode) != "stretch";
            o.PressureGamma = settings.PressureGamma;

            busy = true;
            SetControls(false);
            startStop.Enabled = false;
            SetStatus("Starting…");
            IPenSession s = bt
                ? (IPenSession)new BleSession(o, Log, msg => BeginInvoke(new Action(delegate { if (session != null) SetStatus(msg); })))
                : new Session(adb, o, Log);
            s.Stopped += reason => BeginInvoke(new Action(delegate { OnStopped(reason); }));
            ThreadPool.QueueUserWorkItem(delegate
            {
                string error = null;
                try { s.Start(); }
                catch (Exception e) { error = e.Message; }
                BeginInvoke(new Action(delegate
                {
                    busy = false;
                    startStop.Enabled = true;
                    if (error != null)
                    {
                        Log(error);
                        SetStatus(error);
                        SetControls(true);
                        return;
                    }
                    session = s;
                    startStop.Text = "Stop drawing";
                    if (!bt) SetStatus("Drawing. The pen controls " + o.TargetLabel + ".");
                    else if (status.Text == "Starting…") SetStatus("Looking for the tablet over Bluetooth…");
                }));
            });
        }

        void OnStopped(string reason)
        {
            session = null;
            startStop.Enabled = true;
            startStop.Text = "Start drawing";
            SetControls(true);
            SetStatus(reason ?? "Stopped.");
            Log(reason ?? "Stopped.");
            if (reason != null && !Visible) tray.ShowBalloonTip(4000, "MobiScribe Draw", reason, ToolTipIcon.Info);
            CheckTablet();
        }

        void SetControls(bool on)
        {
            foreach (ComboBox c in new[] { connection, display, orientation, areaMode, pressure }) c.Enabled = on;
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            poll.Stop();
            if (session != null) session.Stop();
            tray.Visible = false;
            base.OnFormClosing(e);
        }
    }
}

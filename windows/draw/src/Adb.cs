// adb: find it, run commands, and discover the tablet's pen digitizer. Talks only to the local adb server over USB.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

namespace MobiScribeDraw
{
    public sealed class PenDevice
    {
        public string Path;     // /dev/input/eventN
        public string Name;     // e.g. Wacom_I2C_Digitizer
        public int MaxX, MaxY, MaxPressure;
        public int EventSize;   // 16 (32-bit userspace) or 24 (64-bit)
    }

    public sealed class Adb
    {
        public readonly string Exe;
        public string Serial;

        public Adb(string exe) { Exe = exe; }

        /// <summary>Settings override, then WinGet / Android SDK locations, then PATH (same order as MobiScribe Sync).</summary>
        public static string Find(string overridePath)
        {
            List<string> c = new List<string>();
            if (!string.IsNullOrEmpty(overridePath)) c.Add(overridePath);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string winget = System.IO.Path.Combine(local, @"Microsoft\WinGet\Packages");
            try
            {
                if (Directory.Exists(winget))
                    foreach (string d in Directory.GetDirectories(winget, "Google.PlatformTools*"))
                        c.Add(System.IO.Path.Combine(d, @"platform-tools\adb.exe"));
            }
            catch { }
            c.Add(System.IO.Path.Combine(local, @"Android\Sdk\platform-tools\adb.exe"));
            foreach (string env in new[] { "ANDROID_HOME", "ANDROID_SDK_ROOT" })
            {
                string v = Environment.GetEnvironmentVariable(env);
                if (!string.IsNullOrEmpty(v)) c.Add(System.IO.Path.Combine(v, @"platform-tools\adb.exe"));
            }
            string path = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string d in path.Split(';'))
                if (d.Trim().Length > 0) c.Add(System.IO.Path.Combine(d.Trim().Trim('"'), "adb.exe"));
            foreach (string p in c)
                try { if (File.Exists(p)) return p; } catch { }
            return null;
        }

        static string Quote(string a)
        {
            return a.IndexOfAny(new[] { ' ', '\t', '"' }) < 0 && a.Length > 0 ? a : "\"" + a.Replace("\"", "\\\"") + "\"";
        }

        ProcessStartInfo Info(string[] args)
        {
            StringBuilder sb = new StringBuilder();
            if (Serial != null) sb.Append("-s ").Append(Quote(Serial)).Append(' ');
            foreach (string a in args) sb.Append(Quote(a)).Append(' ');
            ProcessStartInfo i = new ProcessStartInfo(Exe, sb.ToString().TrimEnd());
            i.UseShellExecute = false;
            i.CreateNoWindow = true;
            i.RedirectStandardOutput = true;
            i.RedirectStandardError = true;
            i.StandardOutputEncoding = Encoding.UTF8;
            return i;
        }

        /// <summary>Run adb and return stdout+stderr (CRs removed). Throws on timeout.</summary>
        public string Run(int timeoutMs, params string[] args)
        {
            using (Process p = Process.Start(Info(args)))
            {
                var err = p.StandardError.ReadToEndAsync();
                var outp = p.StandardOutput.ReadToEndAsync();
                if (!p.WaitForExit(timeoutMs))
                {
                    try { p.Kill(); } catch { }
                    throw new TimeoutException("adb " + string.Join(" ", args) + " timed out");
                }
                return (outp.Result + err.Result).Replace("\r", "");
            }
        }

        /// <summary>A long-running binary stream (adb exec-out ...).</summary>
        public Process Stream(params string[] args)
        {
            ProcessStartInfo i = Info(args);
            i.StandardOutputEncoding = null;
            return Process.Start(i);
        }

        /// <summary>Connected devices in the "device" state (not unauthorized/offline).</summary>
        public List<string> Devices(out string problem)
        {
            problem = null;
            string saved = Serial;
            Serial = null;
            string o;
            try { o = Run(10000, "devices"); }
            finally { Serial = saved; }
            List<string> ok = new List<string>();
            foreach (string line in o.Split('\n'))
            {
                string[] p = line.Split('\t');
                if (p.Length < 2) continue;
                if (p[1].Trim() == "device") ok.Add(p[0].Trim());
                else if (p[1].Trim() == "unauthorized") problem = "Allow USB debugging on the tablet (tap Allow on its screen).";
                else if (p[1].Trim() == "offline") problem = "The tablet is offline to adb: unplug and replug the cable.";
            }
            return ok;
        }

        public string Shell(string command, int timeoutMs = 10000)
        {
            return Run(timeoutMs, "shell", command);
        }

        /// <summary>Find the pen digitizer (a device with pressure and a pen tool) and its ranges.</summary>
        public PenDevice FindPen()
        {
            string o = Shell("getevent -lp", 15000);
            PenDevice best = null;
            foreach (string block in Regex.Split(o, @"(?=add device \d+:)"))
            {
                Match dev = Regex.Match(block, @"add device \d+:\s*(\S+)");
                if (!dev.Success) continue;
                Match name = Regex.Match(block, "name:\\s*\"([^\"]*)\"");
                bool pen = Regex.IsMatch(block, @"\b(BTN_TOOL_PEN|BTN_DIGI|BTN_STYLUS)\b");
                Dictionary<string, int> max = new Dictionary<string, int>();
                foreach (Match m in Regex.Matches(block, @"\b(ABS_[A-Z_]+)\s*:\s*value\s+-?\d+,\s*min\s+-?\d+,\s*max\s+(-?\d+)"))
                    max[m.Groups[1].Value] = int.Parse(m.Groups[2].Value);
                if (!pen || !max.ContainsKey("ABS_PRESSURE") || !max.ContainsKey("ABS_X") || !max.ContainsKey("ABS_Y")) continue;
                PenDevice d = new PenDevice();
                d.Path = dev.Groups[1].Value;
                d.Name = name.Success ? name.Groups[1].Value : d.Path;
                d.MaxX = max["ABS_X"];
                d.MaxY = max["ABS_Y"];
                d.MaxPressure = max["ABS_PRESSURE"];
                if (best == null || d.Name.IndexOf("wacom", StringComparison.OrdinalIgnoreCase) >= 0) best = d;
            }
            if (best == null) return null;
            string abi = Shell("getprop ro.product.cpu.abi").Trim();
            best.EventSize = abi.Contains("64") ? 24 : 16;
            return best;
        }

        /// <summary>Display rotation (Surface.ROTATION_0..3), or -1 if unknown.</summary>
        public int Rotation()
        {
            Match m = Regex.Match(Shell("dumpsys input | grep -m1 SurfaceOrientation"), @"SurfaceOrientation:\s*(\d)");
            return m.Success ? int.Parse(m.Groups[1].Value) : -1;
        }

        /// <summary>The activity in front ("pkg/.Activity"), or "" if unknown.</summary>
        public string ResumedActivity()
        {
            Match m = Regex.Match(Shell("dumpsys activity activities | grep -m1 mResumedActivity"), @"\s(\S+/\S+)\s");
            return m.Success ? m.Groups[1].Value : "";
        }

        /// <summary>Installed versionCode of a package, or -1 when not installed.</summary>
        /// <summary>SHA-256 (lowercase hex) of the installed APK, or null when the app isn't installed.</summary>
        public string InstalledApkHash(string pkg)
        {
            Match m = Regex.Match(Shell("p=$(pm path " + pkg + ") && sha256sum ${p#package:}"), @"^([0-9a-f]{64})\s", RegexOptions.Multiline);
            return m.Success ? m.Groups[1].Value : null;
        }
    }
}

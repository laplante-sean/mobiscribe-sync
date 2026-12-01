// Settings: %APPDATA%\MobiScribe Draw\settings.txt (key=value lines).
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;

namespace MobiScribeDraw
{
    public sealed class Settings
    {
        public string Connection = "usb";      // usb | bluetooth
        public string Display = "";            // Screen.DeviceName, or "*" for all displays; "" = primary
        public string Orientation = "landscape";
        public bool KeepProportions = true;
        public double PressureGamma = 1.0;
        public string AdbPath = "";

        static string File_
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "MobiScribe Draw", "settings.txt"); }
        }

        static readonly string[] Orientations = { "landscape", "landscape-flipped", "portrait", "portrait-flipped" };

        public static Settings Load()
        {
            Settings s = new Settings();
            try
            {
                if (!File.Exists(File_)) return s;
                Dictionary<string, string> kv = new Dictionary<string, string>();
                foreach (string line in File.ReadAllLines(File_, Encoding.UTF8))
                {
                    int i = line.IndexOf('=');
                    if (i > 0) kv[line.Substring(0, i).Trim()] = line.Substring(i + 1).Trim();
                }
                string v;
                if (kv.TryGetValue("connection", out v) && (v == "usb" || v == "bluetooth")) s.Connection = v;
                if (kv.TryGetValue("display", out v)) s.Display = v;
                if (kv.TryGetValue("orientation", out v) && Array.IndexOf(Orientations, v) >= 0) s.Orientation = v;
                if (kv.TryGetValue("keepProportions", out v)) s.KeepProportions = v != "false";
                double g;
                if (kv.TryGetValue("pressureGamma", out v) && double.TryParse(v, NumberStyles.Float, CultureInfo.InvariantCulture, out g) && g >= 0.3 && g <= 3) s.PressureGamma = g;
                if (kv.TryGetValue("adb", out v)) s.AdbPath = v;
            }
            catch
            {
                // unreadable: defaults
            }
            return s;
        }

        public void Save()
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(File_));
                File.WriteAllLines(File_, new[]
                {
                    "connection=" + Connection,
                    "display=" + Display,
                    "orientation=" + Orientation,
                    "keepProportions=" + (KeepProportions ? "true" : "false"),
                    "pressureGamma=" + PressureGamma.ToString(CultureInfo.InvariantCulture),
                    "adb=" + AdbPath,
                }, Encoding.UTF8);
            }
            catch
            {
                // read-only profile: settings just don't persist
            }
        }
    }
}

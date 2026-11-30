// Pen position on the tablet -> pixel on the computer. Pure math, checked by `MobiScribe-Draw.exe --selftest` (CI).
using System;
using System.Drawing;

namespace MobiScribeDraw
{
    public static class Mapping
    {
        /// <summary>
        /// Raw digitizer coordinates -> the tablet screen as the user sees it, as fractions 0..1 (u right, v down).
        /// The digitizer's axes are the display's natural (rotation 0) axes, so this applies the display rotation the
        /// same way Android's InputReader does (Surface.ROTATION_0..3).
        /// </summary>
        public static void RawToView(double nx, double ny, int rotation, out double u, out double v)
        {
            switch (rotation & 3)
            {
                case 1: u = ny; v = 1 - nx; break;
                case 2: u = 1 - nx; v = 1 - ny; break;
                case 3: u = 1 - ny; v = nx; break;
                default: u = nx; v = ny; break;
            }
        }

        /// <summary>Tilt vector (degrees, along the raw axes) rotated like the coordinates.</summary>
        public static void TiltToView(double tx, double ty, int rotation, out double x, out double y)
        {
            switch (rotation & 3)
            {
                case 1: x = ty; y = -tx; break;
                case 2: x = -tx; y = -ty; break;
                case 3: x = -ty; y = tx; break;
                default: x = tx; y = ty; break;
            }
        }

        /// <summary>
        /// The part of the tablet screen (fractions of the view) that maps to a target of size targetW x targetH.
        /// viewW/viewH: the tablet screen as seen (e.g. 1872x1404 in landscape). Keep proportions = the largest centered
        /// rectangle with the target's aspect, so circles stay round; otherwise the whole surface.
        /// </summary>
        public static RectangleF ActiveArea(double viewW, double viewH, double targetW, double targetH, bool keepProportions)
        {
            if (!keepProportions || viewW <= 0 || viewH <= 0 || targetW <= 0 || targetH <= 0) return new RectangleF(0, 0, 1, 1);
            double va = viewW / viewH, ta = targetW / targetH;
            if (ta > va)
            {
                double h = va / ta; // full width, shorter height
                return new RectangleF(0, (float)((1 - h) / 2), 1, (float)h);
            }
            double w = ta / va; // full height, narrower width
            return new RectangleF((float)((1 - w) / 2), 0, (float)w, 1);
        }

        /// <summary>View fraction -> pixel inside the target rectangle (points outside the area pin to its edge).</summary>
        public static Point ToScreen(double u, double v, RectangleF area, Rectangle target)
        {
            double fx = (u - area.X) / area.Width, fy = (v - area.Y) / area.Height;
            fx = Math.Max(0, Math.Min(1, fx));
            fy = Math.Max(0, Math.Min(1, fy));
            return new Point(target.X + (int)Math.Round(fx * (target.Width - 1)), target.Y + (int)Math.Round(fy * (target.Height - 1)));
        }

        /// <summary>Raw pressure -> Windows pressure 0..1024 through a curve: firmness &lt; 1 = softer (less force for dark lines).</summary>
        public static int Pressure(int raw, int max, double gamma)
        {
            if (raw <= 0 || max <= 0) return 0;
            double p = Math.Min(1.0, (double)raw / max);
            return Math.Max(1, (int)Math.Round(Math.Pow(p, gamma) * 1024));
        }

        // ------------------------------------------------------------------ self-test (no Windows input involved)

        static void Check(bool ok, string what)
        {
            if (!ok) throw new Exception("self-test failed: " + what);
        }

        static bool Near(double a, double b) { return Math.Abs(a - b) < 1e-6; }

        public static void SelfTest()
        {
            double u, v;
            // Natural landscape: identity.
            RawToView(0.25, 0.75, 0, out u, out v); Check(Near(u, 0.25) && Near(v, 0.75), "rotation 0");
            // Portrait on this tablet is ROTATION_270: the raw top-left (0,0) is the view's top-right.
            RawToView(0, 0, 3, out u, out v); Check(Near(u, 1) && Near(v, 0), "rotation 270 corner");
            RawToView(1, 0, 3, out u, out v); Check(Near(u, 1) && Near(v, 1), "rotation 270 corner 2");
            RawToView(0, 0, 1, out u, out v); Check(Near(u, 0) && Near(v, 1), "rotation 90 corner");
            RawToView(0.2, 0.3, 2, out u, out v); Check(Near(u, 0.8) && Near(v, 0.7), "rotation 180");
            // Each rotation is a bijection of the corners, and tilt follows the coordinates.
            for (int r = 0; r < 4; r++)
            {
                double x0, y0, x1, y1, tx, ty;
                RawToView(0.5, 0.5, r, out x0, out y0);
                RawToView(0.6, 0.5, r, out x1, out y1);
                TiltToView(10, 0, r, out tx, out ty);
                Check(Near((x1 - x0) * 100, tx) && Near((y1 - y0) * 100, ty), "tilt follows rotation " + r);
            }
            // 4:3 tablet onto 16:9: full width, centered band.
            RectangleF a = ActiveArea(1872, 1404, 2560, 1440, true);
            Check(Near(a.X, 0) && Near(a.Width, 1) && Math.Abs(a.Height - 0.75) < 1e-3 && Math.Abs(a.Y - 0.125) < 1e-3, "16:9 area");
            // Portrait tablet onto a portrait 1440x2560 screen: full height... 1404/1872 = .75 > .5625: narrower width.
            a = ActiveArea(1404, 1872, 1440, 2560, true);
            Check(Near(a.Y, 0) && Near(a.Height, 1) && Math.Abs(a.Width - 0.75) < 1e-3, "portrait area");
            Check(ActiveArea(1872, 1404, 2560, 1440, false).Width == 1, "stretch");
            Rectangle mon = new Rectangle(-1440, -441, 1440, 2560);
            Point p = ToScreen(0, 0, new RectangleF(0, 0, 1, 1), mon); Check(p.X == -1440 && p.Y == -441, "negative monitor origin");
            p = ToScreen(1, 1, new RectangleF(0, 0, 1, 1), mon); Check(p.X == -1 && p.Y == 2118, "far corner");
            p = ToScreen(0.5, 0.01, new RectangleF(0, 0.125f, 1, 0.75f), new Rectangle(0, 0, 2560, 1440)); Check(p.Y == 0, "pins to edge");
            Check(Pressure(0, 4095, 1) == 0 && Pressure(4095, 4095, 1) == 1024 && Pressure(1, 4095, 1) == 1, "pressure ends");
            Check(Pressure(1024, 4095, 0.6) > Pressure(1024, 4095, 1), "softer curve");
            Check(PenInjector.TypeInfoSize == 152 && PenInjector.PenInfoSize == 120, "POINTER_TYPE_INFO is " + PenInjector.TypeInfoSize + " bytes (x64 needs 152)");
        }
    }
}

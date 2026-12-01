// Windows pen input: a synthetic pen device (Windows 10 1809+). Apps see a real pen with pressure, tilt and the
// eraser (Windows Ink, Krita, Photoshop, OneNote...).
// Compiled with the C# 5 compiler that ships with Windows (.NET Framework 4.x), x64 only (struct layout below).
using System;
using System.Runtime.InteropServices;

namespace MobiScribeDraw
{
    /// <summary>One pen sample in screen pixels, ready to inject.</summary>
    public struct PenFrame
    {
        public bool InRange;   // pen (or eraser) near the surface
        public bool Contact;   // touching
        public bool Eraser;    // eraser end
        public int X, Y;       // virtual-screen pixels
        public int Pressure;   // 0..1024
        public int TiltX, TiltY; // degrees, -90..90
    }

    public sealed class PenInjector : IDisposable
    {
        const int PT_PEN = 3;
        const int POINTER_FEEDBACK_DEFAULT = 1;
        const int POINTER_FEEDBACK_INDIRECT = 2;

        const uint POINTER_FLAG_NEW = 0x1;
        const uint POINTER_FLAG_INRANGE = 0x2;
        const uint POINTER_FLAG_INCONTACT = 0x4;
        const uint POINTER_FLAG_FIRSTBUTTON = 0x10;
        const uint POINTER_FLAG_PRIMARY = 0x2000;
        const uint POINTER_FLAG_DOWN = 0x10000;
        const uint POINTER_FLAG_UPDATE = 0x20000;
        const uint POINTER_FLAG_UP = 0x40000;

        const uint PEN_FLAG_INVERTED = 0x2;
        const uint PEN_FLAG_ERASER = 0x4;
        const uint PEN_MASK_PRESSURE = 0x1;
        const uint PEN_MASK_TILT_X = 0x4;
        const uint PEN_MASK_TILT_Y = 0x8;

        const int POINTER_CHANGE_NONE = 0;
        const int POINTER_CHANGE_FIRSTBUTTON_DOWN = 1;
        const int POINTER_CHANGE_FIRSTBUTTON_UP = 2;

        [StructLayout(LayoutKind.Sequential)]
        public struct POINT { public int x, y; }

        [StructLayout(LayoutKind.Sequential)]
        public struct POINTER_INFO
        {
            public int pointerType;
            public uint pointerId;
            public uint frameId;
            public uint pointerFlags;
            public IntPtr sourceDevice;
            public IntPtr hwndTarget;
            public POINT ptPixelLocation;
            public POINT ptHimetricLocation;
            public POINT ptPixelLocationRaw;
            public POINT ptHimetricLocationRaw;
            public uint dwTime;
            public uint historyCount;
            public int InputData;
            public uint dwKeyStates;
            public ulong PerformanceCount;
            public int ButtonChangeType;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct POINTER_PEN_INFO
        {
            public POINTER_INFO pointerInfo;
            public uint penFlags;
            public uint penMask;
            public uint pressure;
            public uint rotation;
            public int tiltX;
            public int tiltY;
        }

        // POINTER_TYPE_INFO: { POINTER_INPUT_TYPE type; union { POINTER_TOUCH_INFO; POINTER_PEN_INFO; } }.
        // x64: the union is 8-aligned (offset 8) and as large as POINTER_TOUCH_INFO (144), so 152 bytes in all.
        [StructLayout(LayoutKind.Explicit, Size = 152)]
        public struct POINTER_TYPE_INFO
        {
            [FieldOffset(0)] public int type;
            [FieldOffset(8)] public POINTER_PEN_INFO penInfo;
        }

        [DllImport("user32.dll", SetLastError = true)]
        static extern IntPtr CreateSyntheticPointerDevice(int pointerType, uint maxCount, int mode);

        [DllImport("user32.dll", SetLastError = true)]
        static extern bool InjectSyntheticPointerInput(IntPtr device, [In] POINTER_TYPE_INFO[] pointerInfo, uint count);

        [DllImport("user32.dll")]
        static extern void DestroySyntheticPointerDevice(IntPtr device);

        [DllImport("user32.dll")]
        static extern int GetSystemMetrics(int index);
        const int SM_XVIRTUALSCREEN = 76, SM_YVIRTUALSCREEN = 77;

        IntPtr device;
        PenFrame last;
        bool lockedEraser; // eraser state can't change mid-stroke
        readonly POINTER_TYPE_INFO[] buf = new POINTER_TYPE_INFO[1];
        public int Errors;
        public int LastError;

        public PenInjector()
        {
            device = CreateSyntheticPointerDevice(PT_PEN, 1, POINTER_FEEDBACK_INDIRECT);
            if (device == IntPtr.Zero)
                throw new InvalidOperationException("Windows refused to create a pen device (error " + Marshal.GetLastWin32Error() + "). Windows 10 version 1809 or later is needed.");
        }

        /// <summary>Feed one sample; turns state changes into the down/update/up sequence Windows expects.</summary>
        public void Send(PenFrame f)
        {
            if (!f.InRange)
            {
                if (last.Contact) Emit(last, POINTER_FLAG_INRANGE | POINTER_FLAG_UP, POINTER_CHANGE_FIRSTBUTTON_UP, lockedEraser);
                if (last.InRange) Emit(last, POINTER_FLAG_UPDATE, POINTER_CHANGE_NONE, last.Eraser); // leaves range
                last = f;
                return;
            }
            if (f.Contact && !last.Contact)
            {
                lockedEraser = f.Eraser;
                Emit(f, POINTER_FLAG_INRANGE | POINTER_FLAG_INCONTACT | POINTER_FLAG_FIRSTBUTTON | POINTER_FLAG_DOWN, POINTER_CHANGE_FIRSTBUTTON_DOWN, lockedEraser);
            }
            else if (f.Contact)
                Emit(f, POINTER_FLAG_INRANGE | POINTER_FLAG_INCONTACT | POINTER_FLAG_FIRSTBUTTON | POINTER_FLAG_UPDATE, POINTER_CHANGE_NONE, lockedEraser);
            else if (last.Contact)
                Emit(f, POINTER_FLAG_INRANGE | POINTER_FLAG_UP, POINTER_CHANGE_FIRSTBUTTON_UP, lockedEraser);
            else
                Emit(f, POINTER_FLAG_INRANGE | POINTER_FLAG_UPDATE | (last.InRange ? 0 : POINTER_FLAG_NEW), POINTER_CHANGE_NONE, f.Eraser);
            last = f;
        }

        /// <summary>Lift the pen and leave range (on stop, disconnect, or leaving the drawing screen).</summary>
        public void Release()
        {
            PenFrame f = last;
            f.InRange = false;
            f.Contact = false;
            Send(f);
        }

        void Emit(PenFrame f, uint flags, int change, bool eraser)
        {
            POINTER_TYPE_INFO t = new POINTER_TYPE_INFO();
            t.type = PT_PEN;
            t.penInfo.pointerInfo.pointerType = PT_PEN;
            t.penInfo.pointerInfo.pointerId = 0;
            t.penInfo.pointerInfo.pointerFlags = flags | POINTER_FLAG_PRIMARY;
            // Synthetic pen positions are measured from the virtual screen's top-left corner, not from the main display's
            // (measured: with a display left of / above the main one, uncorrected points land that far up and left).
            t.penInfo.pointerInfo.ptPixelLocation.x = f.X - GetSystemMetrics(SM_XVIRTUALSCREEN);
            t.penInfo.pointerInfo.ptPixelLocation.y = f.Y - GetSystemMetrics(SM_YVIRTUALSCREEN);
            t.penInfo.pointerInfo.ButtonChangeType = change;
            uint pf = 0;
            if (eraser) pf |= ((flags & POINTER_FLAG_INCONTACT) != 0) ? (PEN_FLAG_INVERTED | PEN_FLAG_ERASER) : PEN_FLAG_INVERTED;
            t.penInfo.penFlags = pf;
            t.penInfo.penMask = PEN_MASK_PRESSURE | PEN_MASK_TILT_X | PEN_MASK_TILT_Y;
            t.penInfo.pressure = (uint)((flags & POINTER_FLAG_INCONTACT) != 0 ? Math.Max(1, Math.Min(1024, f.Pressure)) : 0);
            t.penInfo.tiltX = Math.Max(-90, Math.Min(90, f.TiltX));
            t.penInfo.tiltY = Math.Max(-90, Math.Min(90, f.TiltY));
            buf[0] = t;
            if (!InjectSyntheticPointerInput(device, buf, 1))
            {
                Errors++;
                LastError = Marshal.GetLastWin32Error();
            }
        }

        public static int TypeInfoSize { get { return Marshal.SizeOf(typeof(POINTER_TYPE_INFO)); } }
        public static int PenInfoSize { get { return Marshal.SizeOf(typeof(POINTER_PEN_INFO)); } }

        public void Dispose()
        {
            if (device == IntPtr.Zero) return;
            try { Release(); } catch { }
            DestroySyntheticPointerDevice(device);
            device = IntPtr.Zero;
        }
    }
}

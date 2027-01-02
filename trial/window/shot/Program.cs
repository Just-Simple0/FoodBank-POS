// 시험에서만 쓰는 도구: 화면 크기와 배율을 바꾸고, 창을 눌러 보고, 화면에 보이는 그대로 찍는다.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class P {
  [DllImport("user32")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32")] static extern bool EnumChildWindows(IntPtr h, EnumProc f, IntPtr l);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int t, uint f);
  [DllImport("user32")] static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32")] static extern uint GetDpiForSystem();
  [DllImport("user32")] static extern IntPtr SendMessage(IntPtr h, int m, IntPtr w, IntPtr l);
  [DllImport("user32")] static extern bool PostMessage(IntPtr h, int m, IntPtr w, IntPtr l);
  [DllImport("user32", CharSet = CharSet.Unicode, EntryPoint = "SendMessageW")] static extern IntPtr SendText(IntPtr h, int m, IntPtr w, string l);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("dwmapi")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int n);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [DllImport("user32")] static extern int GetDisplayConfigBufferSizes(uint f, out uint p, out uint m);
  [DllImport("user32")] static extern int QueryDisplayConfig(uint f, ref uint p, byte[] ps, ref uint m, byte[] ms, IntPtr t);
  [DllImport("user32")] static extern int DisplayConfigGetDeviceInfo(byte[] b);
  [DllImport("user32")] static extern int DisplayConfigSetDeviceInfo(byte[] b);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettings(string d, int i, byte[] m);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettingsEx(string d, byte[] m, IntPtr h, uint f, IntPtr l);

  [DllImport("user32")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32")] static extern void keybd_event(byte k, byte s, uint f, IntPtr e);
  static string Title(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
  static IntPtr Find(string t, int wait = 30000) {
    for (var end = Environment.TickCount + wait; Environment.TickCount < end; Thread.Sleep(200)) {
      var hit = IntPtr.Zero;
      EnumWindows((h, _) => { if (IsWindowVisible(h) && Title(h) == t && DwmGetWindowAttribute(h, 9, out var r, 16) == 0 && r.R - r.L > 200) { hit = h; return false; } return true; }, IntPtr.Zero);
      if (hit != IntPtr.Zero) return hit;
    }
    throw new Exception("no window: " + t);
  }
  static int Main(string[] a) {
    Console.OutputEncoding = Encoding.UTF8;
    SetThreadDpiAwarenessContext((IntPtr)(-4));
    try { return Run(a); } catch (Exception e) { Console.WriteLine("ERR " + e.Message); return 1; }
  }
  static int Run(string[] a) {
    // 갓 로그인한 윈도우 11은 시작 메뉴를 열어 둔다. 앞에 있는 것이 시작 메뉴나 찾기일 때만 Esc로 닫는다.
    for (var i = 0; i < 4; i++) {
      var s = new StringBuilder(99); var f = GetForegroundWindow(); GetClassName(f, s, 99); var t = Title(f);
      if (a[0] == "esc") Console.WriteLine("front " + s + " / " + t);
      if (s.ToString() != "Windows.UI.Core.CoreWindow") break;
      keybd_event(0x1B, 0, 0, IntPtr.Zero); keybd_event(0x1B, 0, 2, IntPtr.Zero); Thread.Sleep(900);
    }
    if (a[0] == "esc") return 0;
    switch (a[0]) {
      case "res": {
        int w = int.Parse(a[1]), h = int.Parse(a[2]); var sizes = new List<string>(); byte[] want = null;
        for (var i = 0; ; i++) { var m = new byte[220]; BitConverter.GetBytes((short)220).CopyTo(m, 68); if (!EnumDisplaySettings(null, i, m)) break; int x = BitConverter.ToInt32(m, 172), y = BitConverter.ToInt32(m, 176); sizes.Add(x + "x" + y); if (x == w && y == h) want = m; }
        Console.WriteLine("modes " + string.Join(" ", sizes.Distinct()));
        if (want == null) { Console.WriteLine("no such mode"); return 1; }
        Console.WriteLine("change " + ChangeDisplaySettingsEx(null, want, IntPtr.Zero, 0, IntPtr.Zero)); return 0;
      }
      case "scale": {
        int[] v = { 100, 125, 150, 175, 200, 225, 250, 300, 350, 400, 450, 500 };
        Console.WriteLine("sizes " + GetDisplayConfigBufferSizes(2, out var p, out var m)); var ps = new byte[p * 72]; var ms = new byte[m * 64];
        Console.WriteLine("query " + QueryDisplayConfig(2, ref p, ps, ref m, ms, IntPtr.Zero) + " paths " + p);
        if (p == 0) return 1;
        var g = new byte[32]; BitConverter.GetBytes(-3).CopyTo(g, 0); BitConverter.GetBytes(32).CopyTo(g, 4); Array.Copy(ps, 0, g, 8, 12);
        var r = DisplayConfigGetDeviceInfo(g); int min = BitConverter.ToInt32(g, 20), cur = BitConverter.ToInt32(g, 24), max = BitConverter.ToInt32(g, 28);
        Console.WriteLine($"get {r} min {min} cur {cur} max {max}"); if (r != 0) return 1;
        var s = new byte[24]; BitConverter.GetBytes(-4).CopyTo(s, 0); BitConverter.GetBytes(24).CopyTo(s, 4); Array.Copy(ps, 0, s, 8, 12); BitConverter.GetBytes(Array.IndexOf(v, int.Parse(a[1])) + min).CopyTo(s, 20);
        r = DisplayConfigSetDeviceInfo(s); Thread.Sleep(1500); Console.WriteLine("set " + r); return r == 0 ? 0 : 1;
      }
      case "click": {
        var h = Find(a[1]); var hit = IntPtr.Zero;
        for (var i = 0; i < 50 && hit == IntPtr.Zero; i++) { EnumChildWindows(h, (c, _) => { if (IsWindowVisible(c) && IsWindowEnabled(c) && Title(c).Replace("&", "").StartsWith(a[2])) { hit = c; return false; } return true; }, IntPtr.Zero); Thread.Sleep(200); }
        if (hit == IntPtr.Zero) throw new Exception("no button: " + a[2]);
        PostMessage(hit, 0x00F5, IntPtr.Zero, IntPtr.Zero); Thread.Sleep(900); return 0;
      }
      case "type": {
        var h = Find(a[1]); var n = 2;
        EnumChildWindows(h, (c, _) => { var s = new StringBuilder(99); GetClassName(c, s, 99); if (IsWindowVisible(c) && s.ToString().Contains("Edit") && n < a.Length) SendText(c, 0x000C, IntPtr.Zero, a[n++]); return true; }, IntPtr.Zero); return 0;
      }
      case "shot": {
        // 뒤에 단색 바탕을 깔아 창과 그림자, 모서리만 보이게 한다.
        var h = Find(a[1]); var back = new Form { FormBorderStyle = FormBorderStyle.None, ShowInTaskbar = false, BackColor = Color.FromArgb(0xC9, 0xD3, 0xC2), StartPosition = FormStartPosition.Manual, Bounds = Screen.PrimaryScreen.Bounds, TopMost = true };
        back.Show(); SetWindowPos(h, (IntPtr)(-1), 0, 0, 0, 0, 0x43); SetForegroundWindow(h);
        for (var i = 0; i < 12; i++) { Application.DoEvents(); Thread.Sleep(100); }
        DwmGetWindowAttribute(h, 9, out var r, 16); var k = 24; var b = Rectangle.Intersect(Screen.PrimaryScreen.Bounds, Rectangle.FromLTRB(r.L - k, r.T - k, r.R + k, r.B + k));
        using (var img = new Bitmap(b.Width, b.Height)) { using (var gr = Graphics.FromImage(img)) gr.CopyFromScreen(b.Location, Point.Empty, b.Size); img.Save(a[2], ImageFormat.Png); }
        Console.WriteLine($"shot {a[2]} window {r.R - r.L}x{r.B - r.T} dpi {GetDpiForWindow(h)} screen {Screen.PrimaryScreen.Bounds.Width}x{Screen.PrimaryScreen.Bounds.Height}");
        SetWindowPos(h, (IntPtr)(-2), 0, 0, 0, 0, 0x43); back.Close(); return 0;
      }
    }
    return 2;
  }
}

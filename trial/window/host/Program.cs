// 시험용 창: 윈도우에 이미 있는 .NET Framework 4.8과 WebView2로 화면 파일(ui 폴더)을 보여 준다. 진짜 앱이나 데이터는 건드리지 않는다.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Trial {
  static class Program {
    public static readonly Stopwatch Clock = Stopwatch.StartNew();
    static readonly Dictionary<string, string> A = new Dictionary<string, string>();
    public static string Arg(string k, string d = null) => A.TryGetValue(k, out var v) ? v : d;
    public static void Log(string s) {
      var f = Arg("log");
      if (f != null) File.AppendAllText(f, Clock.ElapsedMilliseconds + "ms " + s + Environment.NewLine);
    }
    [STAThread] static int Main(string[] a) {
      foreach (var s in a) { var i = s.IndexOf('='); A[(i < 0 ? s : s.Substring(0, i)).TrimStart('-')] = i < 0 ? "1" : s.Substring(i + 1); }
      Application.EnableVisualStyles();
      Application.SetCompatibleTextRenderingDefault(false);
      var w = new Win();
      Application.Run(w);
      return w.Code;
    }
  }

  sealed class Win : Form {
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int value, int size);
    new const string Site = "https://foodbank-pos.local/";
    public int Code;
    readonly bool setup = Program.Arg("view", "tool") == "setup";
    readonly string data = Path.Combine(Path.GetTempPath(), "FoodBankPOS-Window-" + Guid.NewGuid().ToString("N"));
    WebView2 web;

    public Win() {
      Text = setup ? "FoodBank POS 설치" : "FoodBank POS 관리 도구";
      Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
      BackColor = Color.White;
      AutoScaleMode = AutoScaleMode.None;
      StartPosition = FormStartPosition.CenterScreen;
      MaximizeBox = false;
      FormBorderStyle = FormBorderStyle.FixedSingle;
      // 글자 배율에 맞춰 창도 함께 커진다. --scale은 화면 배율을 바꿀 수 없는 PC에서 흉내 낼 때만.
      var k = Program.Arg("scale") is string s ? double.Parse(s, System.Globalization.CultureInfo.InvariantCulture) : DeviceDpi / 96.0;
      ClientSize = new Size((int)Math.Round(900 * k), (int)Math.Round(640 * k));
      Program.Log("dpi=" + DeviceDpi + " client=" + ClientSize);
      Shown += async (_, __) => {
        try { await Open(); }
        catch (WebView2RuntimeNotFoundException e) { Program.Log("no-runtime " + e.Message); Missing(); }
        catch (Exception e) { Program.Log("fail " + e); Missing(); }
      };
      FormClosed += (_, __) => { try { web?.Dispose(); Directory.Delete(data, true); } catch { } };
    }

    protected override void OnHandleCreated(EventArgs e) {
      base.OnHandleCreated(e);
      // 윈도우 11에서는 제목 줄을 옆 메뉴와 같은 색으로. 윈도우 10은 이 설정을 몰라서 흰 제목 줄이 된다.
      int color = 0xF1F7F4, text = 0x1A1F1B, round = 2;
      DwmSetWindowAttribute(Handle, 33, ref round, 4);
      Program.Log("caption hr=0x" + DwmSetWindowAttribute(Handle, 35, ref color, 4).ToString("x") + " text hr=0x" + DwmSetWindowAttribute(Handle, 36, ref text, 4).ToString("x"));
    }

    async System.Threading.Tasks.Task Open() {
      var opt = new CoreWebView2EnvironmentOptions();
      if (Program.Arg("scale") is string s) opt.AdditionalBrowserArguments = "--force-device-scale-factor=" + s;
      var env = await CoreWebView2Environment.CreateAsync(Program.Arg("runtime"), data, opt);
      Program.Log("webview2=" + env.BrowserVersionString);
      web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.White };
      Controls.Add(web);
      await web.EnsureCoreWebView2Async(env);
      var c = web.CoreWebView2;
      c.Settings.AreDevToolsEnabled = c.Settings.AreDefaultContextMenusEnabled = c.Settings.IsZoomControlEnabled = c.Settings.IsStatusBarEnabled = false;
      c.Settings.AreBrowserAcceleratorKeysEnabled = c.Settings.IsGeneralAutofillEnabled = c.Settings.IsPasswordAutosaveEnabled = false;
      // 함께 넣은 화면 파일만 연다. 바깥 주소는 이 창에서 열지 않는다.
      c.SetVirtualHostNameToFolderMapping("foodbank-pos.local", Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "ui"), CoreWebView2HostResourceAccessKind.Deny);
      c.NavigationStarting += (_, e) => { if (!e.Uri.StartsWith(Site)) e.Cancel = true; };
      c.NewWindowRequested += (_, e) => e.Handled = true;
      c.WebMessageReceived += (_, e) => { var m = e.TryGetWebMessageAsString(); Program.Log("page " + m); if (m == "install") Install(); };
      c.Navigate(Site + "index.html?" + Program.Arg("query", "view=" + (setup ? "setup" : "tool")));
    }

    /// 숨은 설치 엔진(Inno)을 조용히 돌리고 진행을 화면에 전한다. 실패하면 엔진이 깔던 것을 스스로 되돌린다.
    void Install() {
      var status = Path.Combine(Path.GetTempPath(), "foodbank-trial-" + Guid.NewGuid().ToString("N") + ".txt");
      var p = Process.Start(new ProcessStartInfo(Program.Arg("engine"), "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART " + (Program.Arg("log") is string l ? "\"/LOG=" + l + ".engine.txt\" " : "") + "/STATUS=\"" + status + "\" " + Program.Arg("engine-args", "")) { UseShellExecute = false });
      var t = new Timer { Interval = 120 };
      t.Tick += (_, __) => {
        var pct = 0;
        try { int.TryParse(File.ReadAllText(status).Trim(), out pct); } catch { }
        if (!p.HasExited) { Post("{\"pct\":" + Math.Min(pct, 99) + "}"); return; }
        t.Stop();
        Program.Log("engine exit=" + p.ExitCode);
        try { File.Delete(status); } catch { }
        Post(p.ExitCode == 0 ? "{\"pct\":100,\"done\":true}" : "{\"fail\":true}");
      };
      t.Start();
    }
    void Post(string json) { if (!IsDisposed) web.CoreWebView2.PostWebMessageAsJson(json); }

    /// WebView2가 없거나 못 켤 때. 설치할 때는 코드 3으로 끝내 지금의 설치 마법사가 이어받게 하고, 관리 도구는 까닭과 할 일을 보인다.
    void Missing() {
      if (setup) { Code = 3; Close(); return; }
      var k = ClientSize.Width / 900f;
      var f = new Font("Malgun Gothic", 11f * k * 96 / DeviceDpi * DeviceDpi / 96, GraphicsUnit.Point);
      var box = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding((int)(40 * k)), ColumnCount = 1 };
      box.Controls.Add(new Label { AutoSize = true, Font = new Font(f.FontFamily, 15f, FontStyle.Bold), Text = "화면을 보여 줄 부품이 이 PC에 없어요", Margin = new Padding(0, 0, 0, (int)(12 * k)) });
      box.Controls.Add(new Label { AutoSize = true, Font = new Font(f.FontFamily, 11f), Text = "마이크로소프트의 WebView2 런타임을 깔면 이 창이 열려요.\n앱과 데이터는 그대로예요.", Margin = new Padding(0, 0, 0, (int)(18 * k)) });
      box.Controls.Add(new Button { AutoSize = true, Font = new Font(f.FontFamily, 11f), Padding = new Padding((int)(10 * k), (int)(4 * k), (int)(10 * k), (int)(4 * k)), Text = "내려받아 깔기" });
      Controls.Clear();
      Controls.Add(box);
      Program.Log("missing shown");
    }
  }
}

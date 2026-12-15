# 「陪伴提醒」用：每隔几秒看一眼前台是哪个程序、多久没碰键盘鼠标、是不是全屏，一行一条 JSON 输出给服务（care.js）。
# 只读程序名和路径，不读窗口标题、不截图、不碰别的程序的内存。标准输入关掉（服务退出）它就退出。
param([int]$Every = 10)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -TypeDefinition @"
using System; using System.Text; using System.Threading; using System.Runtime.InteropServices;
public static class AdAct {
  [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int s);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint a, bool b, uint p);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, uint f, StringBuilder b, ref uint n);
  [StructLayout(LayoutKind.Sequential)] struct LII { public uint cb; public uint t; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LII i);
  static string Esc(string s) { return s.Replace("\\", "\\\\").Replace("\"", "\\\""); }
  public static void Run(int every) {
    var t = new Thread(() => { try { while (Console.In.Read() >= 0) { } } catch { } Environment.Exit(0); }); t.IsBackground = true; t.Start();
    string lastPath = null, desc = "";
    while (true) {
      int st = 0; SHQueryUserNotificationState(out st);
      uint pid = 0; GetWindowThreadProcessId(GetForegroundWindow(), out pid);
      string path = "";
      IntPtr h = pid == 0 ? IntPtr.Zero : OpenProcess(0x1000, false, pid);   // 只要"查询有限信息"这个最小权限
      if (h != IntPtr.Zero) { var b = new StringBuilder(1024); uint n = 1024; if (QueryFullProcessImageName(h, 0, b, ref n)) path = b.ToString(); CloseHandle(h); }
      if (path != lastPath) { lastPath = path; desc = ""; try { if (path != "") desc = System.Diagnostics.FileVersionInfo.GetVersionInfo(path).FileDescription ?? ""; } catch { } }
      var i = new LII(); i.cb = 8; long idle = GetLastInputInfo(ref i) ? ((long)(uint)Environment.TickCount - i.t) & 0xFFFFFFFF : -1;
      Console.Out.WriteLine("{\"state\":" + st + ",\"pid\":" + pid + ",\"path\":\"" + Esc(path) + "\",\"desc\":\"" + Esc(desc.Trim()) + "\",\"idle\":" + (idle / 1000) + "}");
      Console.Out.Flush();
      Thread.Sleep(every * 1000);
    }
  }
}
"@
[AdAct]::Run($Every)

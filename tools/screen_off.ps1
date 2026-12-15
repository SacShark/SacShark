# 关显示器并守着：只有用户真的动了键盘/鼠标才让屏幕亮。
# 别的程序（视频、通知、无线鼠标休眠时报的微小位移等）把屏幕弄亮时，没检测到真的键鼠输入就马上再关。
# 保险（分不清就让屏幕亮）：①有输入却收不到原始输入（前台是管理员程序/锁屏）→退出 ②输入桌面变成锁屏/UAC→退出
# ③一分钟内被点亮 3 次→退出 ④最多守 16 小时。再运行一次 = 直接关屏（旧的守护还在）。
param([double]$Delay = 1, [string]$Log = "")
$src = @"
using System; using System.IO; using System.Threading; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class AdScreenOff {
  delegate IntPtr WndProcD(IntPtr h, uint m, IntPtr w, IntPtr l);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct WNDCLASS { public uint style; public WndProcD proc; public int ce, we; public IntPtr inst, icon, cursor, bg; public string menu, cls; }
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint msg; public IntPtr w, l; public uint time; public int x, y; }
  [StructLayout(LayoutKind.Sequential)] struct RID { public ushort page, usage; public uint flags; public IntPtr target; }
  [StructLayout(LayoutKind.Sequential)] struct LII { public uint size, time; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern ushort RegisterClassW(ref WNDCLASS c);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowExW(uint ex, string cls, string name, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr p);
  [DllImport("user32.dll")] static extern IntPtr DefWindowProcW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern int GetMessageW(out MSG m, IntPtr h, uint a, uint b);
  [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG m);
  [DllImport("user32.dll")] static extern IntPtr DispatchMessageW(ref MSG m);
  [DllImport("user32.dll")] static extern void PostQuitMessage(int c);
  [DllImport("user32.dll")] static extern IntPtr SetTimer(IntPtr h, IntPtr id, uint ms, IntPtr f);
  [DllImport("user32.dll")] static extern bool RegisterRawInputDevices(RID[] d, uint n, uint size);
  [DllImport("user32.dll")] static extern uint GetRawInputData(IntPtr h, uint cmd, IntPtr data, ref uint size, uint hdr);
  [DllImport("user32.dll")] static extern IntPtr RegisterPowerSettingNotification(IntPtr h, ref Guid g, uint flags);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LII i);
  [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint f, bool inh, uint acc);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformationW(IntPtr h, int idx, System.Text.StringBuilder buf, uint len, out uint need);
  [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandleW(IntPtr n);

  static string logPath; static WndProcD keep;
  static uint baseT; static bool real, legacy; static double started, lastRaw, checkAt; static bool? deskOk;
  static int rewakes, fakes; static List<double> rewakeTimes = new List<double>(); static List<KeyValuePair<double,int>> moves = new List<KeyValuePair<double,int>>();
  static double Now() { return DateTime.UtcNow.Ticks / 1e7; }
  static void Log(string s) { if (logPath == "") return; try { File.AppendAllText(logPath, DateTime.Now.ToString("MM-dd HH:mm:ss ") + s + "\n"); } catch { } }
  static void Off() { PostMessageW((IntPtr)0xFFFF, 0x0112, (IntPtr)0xF170, (IntPtr)2); }
  static uint LastInput() { var i = new LII(); i.size = 8; GetLastInputInfo(ref i); return i.time; }
  static string DeskName() {
    IntPtr h = OpenInputDesktop(0, false, 1); if (h == IntPtr.Zero) return null;
    try { var b = new System.Text.StringBuilder(256); uint n; GetUserObjectInformationW(h, 2, b, 512, out n); return b.ToString(); } finally { CloseDesktop(h); }
  }
  static void QuitSafe(string why) { Log("保险退出：" + why); real = true; PostQuitMessage(0); }

  static void OnInput(IntPtr l) {
    lastRaw = Now();
    uint hdr = (uint)(8 + 2 * IntPtr.Size), size = 0;
    GetRawInputData(l, 0x10000003, IntPtr.Zero, ref size, hdr);
    IntPtr buf = Marshal.AllocHGlobal((int)Math.Max(size, 64));
    try {
      if (GetRawInputData(l, 0x10000003, buf, ref size, hdr) == 0xFFFFFFFF) return;
      uint type = (uint)Marshal.ReadInt32(buf, 0); IntPtr dev = Marshal.ReadIntPtr(buf, 8);
      int o = (int)hdr;
      if (type == 0) {   // 鼠标
        ushort flags = (ushort)Marshal.ReadInt16(buf, o), btn = (ushort)Marshal.ReadInt16(buf, o + 4);
        if ((btn & 0x0555) != 0 || (btn & 0x0C00) != 0) { real = true; return; }   // 按键按下 / 滚轮
        if ((flags & 1) != 0) { if (dev != IntPtr.Zero) real = true; return; }    // 绝对坐标（远程桌面/触控）
        int d = Math.Abs(Marshal.ReadInt32(buf, o + 12)) + Math.Abs(Marshal.ReadInt32(buf, o + 16));
        double now = Now(); moves.Add(new KeyValuePair<double,int>(now, d));
        moves.RemoveAll(x => now - x.Key > 1); int sum = 0; foreach (var x in moves) sum += x.Value;
        if (dev != IntPtr.Zero && sum > 20) real = true;
      } else if (type == 1) {   // 键盘：按下键且来自真设备
        uint msg = (uint)Marshal.ReadInt32(buf, o + 8);
        if ((msg == 0x100 || msg == 0x104) && dev != IntPtr.Zero) real = true;
      }
    } finally { Marshal.FreeHGlobal(buf); }
  }
  static void Judge() {
    uint cur = LastInput();
    if (cur == baseT && !real) return;
    if (real || legacy) { PostQuitMessage(0); return; }
    if (Now() - lastRaw > 1.0) { QuitSafe("有键鼠输入但收不到原始输入（前台可能是管理员程序或锁屏）"); return; }
    baseT = cur; fakes++;
  }
  static IntPtr Proc(IntPtr h, uint m, IntPtr w, IntPtr l) {
    if (m == 0x00FF) { try { OnInput(l); } catch (Exception e) { Log("读原始输入出错 " + e.Message); } return DefWindowProcW(h, m, w, l); }
    if (m == 0x218 && (long)w == 0x8013) {
      Guid g = (Guid)Marshal.PtrToStructure(l, typeof(Guid)); uint data = (uint)Marshal.ReadInt32(l, 20);
      if (g == new Guid("6FE69556-704A-47A0-8F24-C28D936FDA47") && data == 1) checkAt = Now() + 0.5;   // 屏幕亮了：等排队的输入先处理完再判定
      return (IntPtr)1;
    }
    if (m == 0x113) {
      Judge();
      string name = DeskName();
      if (name != null && name.ToLower() == "default") deskOk = true;
      else if (deskOk == true) { QuitSafe("输入桌面变成 " + (name ?? "打不开") + "（锁屏或 UAC）"); return IntPtr.Zero; }
      if (checkAt > 0 && Now() >= checkAt) {
        checkAt = 0;
        if (!real) {
          double now = Now(); rewakeTimes.RemoveAll(t => now - t >= 60); rewakeTimes.Add(now);
          if (rewakeTimes.Count >= 3) { QuitSafe("一分钟内屏幕被点亮 3 次"); return IntPtr.Zero; }
          rewakes++; Off();
        }
      }
      if (Now() - started > 16 * 3600) PostQuitMessage(0);
      return IntPtr.Zero;
    }
    return DefWindowProcW(h, m, w, l);
  }
  public static void Run(double delay, string log) {
    logPath = log ?? "";
    bool created; var mutex = new Mutex(false, "Local\\AgentDeskScreenOff", out created);
    if (!created) { Off(); return; }
    Thread.Sleep((int)(delay * 1000));
    Off(); Thread.Sleep(1000);
    baseT = LastInput(); started = Now();
    keep = Proc;
    var wc = new WNDCLASS(); wc.proc = keep; wc.inst = GetModuleHandleW(IntPtr.Zero); wc.cls = "AgentDeskScreenOff";
    RegisterClassW(ref wc);
    IntPtr hwnd = CreateWindowExW(0, "AgentDeskScreenOff", "AgentDeskScreenOff", 0, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, wc.inst, IntPtr.Zero);
    Guid g = new Guid("6FE69556-704A-47A0-8F24-C28D936FDA47");
    RegisterPowerSettingNotification(hwnd, ref g, 0);
    var rid = new RID[] { new RID { page = 1, usage = 2, flags = 0x100, target = hwnd }, new RID { page = 1, usage = 6, flags = 0x100, target = hwnd } };
    if (!RegisterRawInputDevices(rid, 2, (uint)Marshal.SizeOf(typeof(RID)))) { Log("注册原始输入失败，任何输入都会让屏幕亮"); legacy = true; }
    SetTimer(hwnd, (IntPtr)1, 250, IntPtr.Zero);
    MSG msg;
    while (GetMessageW(out msg, IntPtr.Zero, 0, 0) > 0) { TranslateMessage(ref msg); DispatchMessageW(ref msg); }
    Log(string.Format("关屏 {0:0} 分钟，挡掉亮屏 {1} 次，忽略假输入 {2} 次", (Now() - started) / 60, rewakes, fakes));
    GC.KeepAlive(mutex);
  }
}
"@
Add-Type -TypeDefinition $src -Language CSharp -ErrorAction Stop
[Console]::Out.WriteLine("ready"); [Console]::Out.Flush()   # 告诉服务：脚本真的跑起来了
[AdScreenOff]::Run($Delay, $Log)

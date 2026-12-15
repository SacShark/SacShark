# 电脑上按住一个键说话（默认 End），松开把录音存成 wav 交给服务识别；服务发来的语音也由它在电脑上播放。
# 只用 Windows 自带的接口（GetAsyncKeyState 看按键、winmm 的 waveIn 录音、MCI 播放），不用装别的东西。
# 和服务之间用标准输入输出一行一条：
#   它输出：mics <设备1>|<设备2>…（所有录音设备）/ mic <正在用的设备> / ready / down / up <毫秒> <wav路径> / short（按太短）/ timeout（按了 5 分钟没松）/ played / err <说明>
#   它接收：play <音量0~1000> <文件> / stop（停止播放、清空队列）/ vol <0~1>（提示音音量）/ press、release（当成按下、松开，测试用）
# 标准输入关掉（服务退出）它就退出。
param([int]$Vk = 0x23, [string]$Dir = "$env:TEMP", [string]$Mic = "")
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System; using System.IO; using System.Text; using System.Threading; using System.Globalization;
using System.Collections.Generic; using System.Collections.Concurrent; using System.Runtime.InteropServices;
public static class AdPtt {
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("winmm.dll", CharSet = CharSet.Unicode)] static extern int mciSendString(string cmd, StringBuilder ret, int len, IntPtr cb);
  [DllImport("winmm.dll", CharSet = CharSet.Unicode)] static extern bool mciGetErrorString(int err, StringBuilder buf, int len);
  static ConcurrentQueue<string> inbox = new ConcurrentQueue<string>();
  static volatile bool eof = false;
  static double vol = 1.0;
  static void Out(string s) { Console.Out.WriteLine(s); Console.Out.Flush(); }
  static string Mci(string cmd) {
    var sb = new StringBuilder(256);
    int e = mciSendString(cmd, sb, 256, IntPtr.Zero);
    if (e != 0) { var eb = new StringBuilder(256); mciGetErrorString(e, eb, 256); throw new Exception(eb.ToString()); }
    return sb.ToString();
  }
  static void Try(string cmd) { try { Mci(cmd); } catch { } }
  static byte[] Tone(double f, int ms, double v) {
    int sr = 24000, n = sr * ms / 1000;
    var m = new MemoryStream(); var w = new BinaryWriter(m);
    w.Write(Encoding.ASCII.GetBytes("RIFF")); w.Write(36 + n * 2); w.Write(Encoding.ASCII.GetBytes("WAVEfmt "));
    w.Write(16); w.Write((short)1); w.Write((short)1); w.Write(sr); w.Write(sr * 2); w.Write((short)2); w.Write((short)16);
    w.Write(Encoding.ASCII.GetBytes("data")); w.Write(n * 2);
    for (int i = 0; i < n; i++) { double h = 0.5 - 0.5 * Math.Cos(2 * Math.PI * i / (n - 1)); w.Write((short)(Math.Sin(2 * Math.PI * f * i / sr) * v * h * 32767)); }
    w.Flush(); m.Position = 0; return m.ToArray();
  }
  static void Beep(double f, int ms) {
    if (vol <= 0) return;
    try { var sp = new System.Media.SoundPlayer(new MemoryStream(Tone(f, ms, 0.15 * vol))); sp.Play(); } catch { }
  }
  // ---- 录音：waveIn（比 MCI 快：MCI 开始录要一秒，前面说的话会丢）。16kHz 单声道 16 位，每块 50ms，轮询取数据
  [StructLayout(LayoutKind.Sequential, Pack = 2)] struct WFX { public ushort tag, ch; public uint rate, bps; public ushort align, bits, cb; }
  [StructLayout(LayoutKind.Sequential)] struct WHDR { public IntPtr data; public uint len, rec; public IntPtr user; public uint flags, loops; public IntPtr next, res; }
  [DllImport("winmm.dll")] static extern int waveInOpen(out IntPtr h, uint dev, ref WFX f, IntPtr cb, IntPtr inst, uint flags);
  [DllImport("winmm.dll")] static extern int waveInPrepareHeader(IntPtr h, IntPtr hdr, uint size);
  [DllImport("winmm.dll")] static extern int waveInUnprepareHeader(IntPtr h, IntPtr hdr, uint size);
  [DllImport("winmm.dll")] static extern int waveInAddBuffer(IntPtr h, IntPtr hdr, uint size);
  [DllImport("winmm.dll")] static extern int waveInStart(IntPtr h);
  [DllImport("winmm.dll")] static extern int waveInStop(IntPtr h);
  [DllImport("winmm.dll")] static extern int waveInReset(IntPtr h);
  [DllImport("winmm.dll")] static extern int waveInClose(IntPtr h);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct CAPS { public ushort mid, pid; public uint ver; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string name; public uint fmts; public ushort ch, res; }
  [DllImport("winmm.dll")] static extern int waveInGetNumDevs();
  [DllImport("winmm.dll", CharSet = CharSet.Unicode)] static extern int waveInGetDevCapsW(IntPtr id, ref CAPS c, uint sz);
  static string[] Mics() {
    int n = waveInGetNumDevs(); var r = new string[n];
    for (int i = 0; i < n; i++) { var c = new CAPS(); waveInGetDevCapsW((IntPtr)i, ref c, (uint)Marshal.SizeOf(typeof(CAPS))); r[i] = c.name; }
    return r;
  }
  // 用哪个麦克风：设置了名字就找名字里含这几个字的（设备名最多 31 个字），没设或找不到用系统默认
  static string micWant = ""; static uint micDev = 0xFFFFFFFF;
  static void PickMic() {
    var m = Mics(); micDev = 0xFFFFFFFF;
    Out("mics " + string.Join("|", m));
    if (micWant != "") for (int i = 0; i < m.Length; i++) if (m[i].IndexOf(micWant, StringComparison.OrdinalIgnoreCase) >= 0 || micWant.IndexOf(m[i], StringComparison.OrdinalIgnoreCase) >= 0) { micDev = (uint)i; break; }
    Out("mic " + (micDev == 0xFFFFFFFF ? "(系统默认)" + (m.Length > 0 ? " " + m[0] : "") : m[micDev]));
  }
  const int NB = 40, BL = 1600; // 40 块 × 50ms
  static IntPtr hwi = IntPtr.Zero; static IntPtr[] hdrs = new IntPtr[NB]; static int nextBuf = 0; static MemoryStream pcm;
  static uint HS { get { return (uint)Marshal.SizeOf(typeof(WHDR)); } }
  // 打开麦克风要一秒多（开始录只要几毫秒）：平时先打开放着（不录），按下时直接开始录
  static DateTime openedAt = DateTime.MinValue;
  static void RecOpen() {
    if (hwi != IntPtr.Zero) return;
    var f = new WFX { tag = 1, ch = 1, rate = 16000, bps = 32000, align = 2, bits = 16, cb = 0 };
    int e = waveInOpen(out hwi, micDev, ref f, IntPtr.Zero, IntPtr.Zero, 0);
    if (e != 0) { hwi = IntPtr.Zero; throw new Exception("打不开麦克风（错误 " + e + "）"); }
    for (int i = 0; i < NB; i++) {
      var h = new WHDR { data = Marshal.AllocHGlobal(BL), len = BL };
      hdrs[i] = Marshal.AllocHGlobal((int)HS); Marshal.StructureToPtr(h, hdrs[i], false);
      waveInPrepareHeader(hwi, hdrs[i], HS);
    }
    openedAt = DateTime.UtcNow;
  }
  static void RecStart() {
    RecOpen();
    pcm = new MemoryStream(); nextBuf = 0;
    for (int i = 0; i < NB; i++) {
      var h = (WHDR)Marshal.PtrToStructure(hdrs[i], typeof(WHDR)); h.flags &= ~1u; h.rec = 0; Marshal.StructureToPtr(h, hdrs[i], false);
      waveInAddBuffer(hwi, hdrs[i], HS);
    }
    int e = waveInStart(hwi);
    if (e != 0) { RecFree(); throw new Exception("麦克风开始录音失败（错误 " + e + "）"); }
  }
  static void RecPump(bool all) { // 把录满的块收起来，再放回去接着录
    if (hwi == IntPtr.Zero) return;
    for (int k = 0; k < NB; k++) {
      var h = (WHDR)Marshal.PtrToStructure(hdrs[nextBuf], typeof(WHDR));
      if ((h.flags & 1) == 0) break; // 这块还没录满（按顺序录，后面的也没满）
      if (h.rec > 0) { var b = new byte[h.rec]; Marshal.Copy(h.data, b, 0, (int)h.rec); pcm.Write(b, 0, b.Length); }
      if (!all) { waveInAddBuffer(hwi, hdrs[nextBuf], HS); }
      nextBuf = (nextBuf + 1) % NB;
    }
  }
  static void RecFree() {
    if (hwi == IntPtr.Zero) return;
    for (int i = 0; i < NB; i++) {
      if (hdrs[i] == IntPtr.Zero) continue;
      waveInUnprepareHeader(hwi, hdrs[i], HS);
      var h = (WHDR)Marshal.PtrToStructure(hdrs[i], typeof(WHDR));
      Marshal.FreeHGlobal(h.data); Marshal.FreeHGlobal(hdrs[i]); hdrs[i] = IntPtr.Zero;
    }
    waveInClose(hwi); hwi = IntPtr.Zero;
  }
  static byte[] RecStop() { // 停下，返回整段 PCM（麦克风继续开着备用）
    if (hwi == IntPtr.Zero) return new byte[0];
    RecPump(false); waveInStop(hwi); waveInReset(hwi); RecPump(true);
    return pcm.ToArray();
  }
  static void SaveWav(string f, byte[] d) {
    using (var w = new BinaryWriter(File.Create(f))) {
      w.Write(Encoding.ASCII.GetBytes("RIFF")); w.Write(36 + d.Length); w.Write(Encoding.ASCII.GetBytes("WAVEfmt "));
      w.Write(16); w.Write((short)1); w.Write((short)1); w.Write(16000); w.Write(32000); w.Write((short)2); w.Write((short)16);
      w.Write(Encoding.ASCII.GetBytes("data")); w.Write(d.Length); w.Write(d);
    }
  }
  public static void Run(int vk, string dir, string mic) {
    micWant = mic ?? "";
    Console.OutputEncoding = new UTF8Encoding(false);
    var rd = new Thread(() => {
      var stdin = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
      string l; while ((l = stdin.ReadLine()) != null) inbox.Enqueue(l);
      eof = true;
    });
    rd.IsBackground = true; rd.Start();
    bool rec = false, was = false; DateTime recAt = DateTime.MinValue;
    var playQ = new Queue<string>(); bool playing = false; int n = 0; bool fake = false;
    was = (GetAsyncKeyState(vk) & 0x8000) != 0;
    PickMic();
    try { RecOpen(); } catch (Exception e) { Out("err mic " + e.Message); }
    Out("ready");
    while (!eof) {
      string cmd;
      while (inbox.TryDequeue(out cmd)) {
        if (cmd.StartsWith("play ")) playQ.Enqueue(cmd.Substring(5));
        else if (cmd == "stop") { playQ.Clear(); if (playing) { Try("stop adply"); Try("close adply"); playing = false; } }
        else if (cmd == "press") fake = true;
        else if (cmd == "release") fake = false;
        else if (cmd.StartsWith("vol ")) { double v; if (double.TryParse(cmd.Substring(4), NumberStyles.Float, CultureInfo.InvariantCulture, out v)) vol = v; }
      }
      bool down = fake || (GetAsyncKeyState(vk) & 0x8000) != 0;
      if (down && !was) {
        playQ.Clear(); if (playing) { Try("stop adply"); Try("close adply"); playing = false; }
        try {
          RecStart();
          rec = true; recAt = DateTime.UtcNow; Beep(880, 70); Out("down");
        } catch (Exception e) { Out("err mic " + e.Message); Beep(300, 200); }
      }
      if (!down && was && rec) {
        rec = false;
        int ms = (int)(DateTime.UtcNow - recAt).TotalMilliseconds;
        try {
          var d = RecStop();
          if (ms < 300) Out("short");
          else {
            n++; string f = Path.Combine(dir, "rec_" + n + ".wav");
            SaveWav(f, d);
            Beep(600, 70); Out("up " + (d.Length / 32) + " " + f);
          }
        } catch (Exception e) { RecFree(); Out("err rec " + e.Message); }
      }
      if (rec) RecPump(false);
      // 每 10 分钟重新打开一次麦克风（换了默认麦克风也能跟上）；在录、在播时不动
      if (!rec && hwi != IntPtr.Zero && (DateTime.UtcNow - openedAt).TotalMinutes > 10) { RecFree(); PickMic(); try { RecOpen(); } catch (Exception e) { Out("err mic " + e.Message); } }
      if (!rec && hwi == IntPtr.Zero && (DateTime.UtcNow - openedAt).TotalSeconds > 30) { openedAt = DateTime.UtcNow; try { RecOpen(); } catch { } }
      if (rec && (DateTime.UtcNow - recAt).TotalSeconds > 300) { rec = false; RecStop(); Out("timeout"); Beep(300, 200); }
      was = down;
      if (playing) {
        string mode; try { mode = Mci("status adply mode"); } catch { mode = "stopped"; }
        if (mode != "playing" && mode != "seeking") { Try("close adply"); playing = false; Out("played"); }
      }
      if (!playing && !rec && playQ.Count > 0) {
        string line = playQ.Dequeue(); int sp = line.IndexOf(' ');
        string v = line.Substring(0, sp), f = line.Substring(sp + 1);
        try {
          Try("close adply");
          Mci("open \"" + f + "\" type mpegvideo alias adply");
          Try("setaudio adply volume to " + v);
          Mci("play adply"); playing = true;
        } catch (Exception e) { Try("close adply"); Out("err play " + e.Message); Out("played"); }
      }
      Thread.Sleep(25);
    }
    if (hwi != IntPtr.Zero) { RecStop(); RecFree(); } Try("close adply");
  }
}
"@
[AdPtt]::Run($Vk, $Dir, $Mic)

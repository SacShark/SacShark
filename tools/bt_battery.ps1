# Battery level of connected Bluetooth devices (the same value Windows Settings shows). Read-only.
# Output: one line per device, tab separated: <device id> <battery 0-100> <name in UTF-8 base64>
# Disconnected devices are skipped: Windows keeps their last known level, which may be days old.
# Calls cfgmgr32 directly: Get-PnpDeviceProperty takes about a minute when many devices are paired, this takes milliseconds.
# With -All, disconnected devices are listed too and every line gets a 4th column: 1 = connected, 0 = not (for troubleshooting).
param([switch]$All)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class AdBtBattery {
  [StructLayout(LayoutKind.Sequential)] struct KEY { public Guid g; public uint pid; }
  [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)] static extern int CM_Get_Device_ID_List_SizeW(out uint len, string filter, uint flags);
  [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)] static extern int CM_Get_Device_ID_ListW(string filter, char[] buf, uint len, uint flags);
  [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)] static extern int CM_Locate_DevNodeW(out uint dev, string id, uint flags);
  [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)] static extern int CM_Get_DevNode_PropertyW(uint dev, ref KEY key, out uint type, byte[] buf, ref uint size, uint flags);
  static byte[] Prop(uint d, string g, uint pid) {
    var k = new KEY { g = new Guid(g), pid = pid }; uint t, n = 2048; var b = new byte[n];
    if (CM_Get_DevNode_PropertyW(d, ref k, out t, b, ref n, 0) != 0 || n == 0) return null;
    Array.Resize(ref b, (int)n); return b;
  }
  public static List<string> Read(bool all) {
    var r = new List<string>();
    foreach (var en in new[] { "BTHENUM", "BTHLE", "BTHHFENUM", "BTHLEDEVICE" }) {
      uint len; if (CM_Get_Device_ID_List_SizeW(out len, en, 1) != 0 || len < 2) continue;
      var buf = new char[len]; if (CM_Get_Device_ID_ListW(en, buf, len, 1) != 0) continue;
      foreach (var id in new string(buf).Split(new[] { '\0' }, StringSplitOptions.RemoveEmptyEntries)) {
        uint d; if (CM_Locate_DevNodeW(out d, id, 1) != 0) continue;
        var bat = Prop(d, "104EA319-6EE2-4701-BD47-8DDBF425BBE5", 2);   // DEVPKEY_Bluetooth_Battery
        if (bat == null || bat[0] > 100) continue;
        var con = Prop(d, "83DA6326-97A6-4088-9453-A1923F573B29", 15);  // connected right now?
        bool on = con != null && con[0] != 0;
        if (!on && !all) continue;
        var nm = Prop(d, "A45C254E-DF1C-4EFD-8020-67D146A850E0", 14) ?? Prop(d, "B725F130-47EF-101A-A5F1-02608C9EEBAC", 10);
        var name = nm == null ? "" : Encoding.Unicode.GetString(nm).TrimEnd('\0');
        r.Add(id + "\t" + bat[0] + "\t" + Convert.ToBase64String(Encoding.UTF8.GetBytes(name)) + (all ? "\t" + (on ? 1 : 0) : ""));
      }
    }
    return r;
  }
}
'@
[AdBtBattery]::Read([bool]$All)

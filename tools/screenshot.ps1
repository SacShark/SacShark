# 截一张全屏（所有显示器拼在一起），存成 JPEG。参数：输出文件路径。
param([string]$Out)
Add-Type 'using System; using System.Runtime.InteropServices; public static class AdDpi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'
[AdDpi]::SetProcessDPIAware() | Out-Null   # 先声明高 DPI，不然 150% 缩放时只截到左上角一块
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
$g.Dispose()
$enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$ep = New-Object System.Drawing.Imaging.EncoderParameters 1
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), 82L
$bmp.Save($Out, $enc, $ep)
$bmp.Dispose()
"$($b.Width)x$($b.Height)"

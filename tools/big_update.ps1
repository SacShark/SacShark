# 大版本更新（Windows）：由 big.js 启动，参数在 -Job 指的 json 里。
# 等程序退出 → 备份安装目录 → 静默安装（不改安装位置）→ 启动新版 → 等新版写 booted.json；哪一步不行都还原旧版并打开。
param([Parameter(Mandatory = $true)][string]$Job)
$ErrorActionPreference = 'Stop'
$j = [IO.File]::ReadAllText($Job) | ConvertFrom-Json
function Say($s) { try { [IO.File]::AppendAllText($j.log, (Get-Date -Format 'MM-dd HH:mm:ss ') + $s + "`n") } catch { } }
function Save-Result($ok, $err, $restored) {
  $t = @{ ok = $ok; error = [string]$err; restored = $restored; from = $j.from; to = $j.to } | ConvertTo-Json -Compress
  [IO.File]::WriteAllText($j.result, $t, (New-Object Text.UTF8Encoding $false))
}
Say "== $($j.from) -> $($j.to)  $($j.dir)"

# 进度小窗：程序要关掉一分钟左右，让用户知道在做什么
$form = $null
try {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  [Windows.Forms.Application]::EnableVisualStyles()
  $form = New-Object Windows.Forms.Form
  $form.Text = $j.title; $form.FormBorderStyle = 'FixedDialog'; $form.ControlBox = $false; $form.StartPosition = 'CenterScreen'; $form.TopMost = $true
  $form.AutoScaleMode = 'Dpi'; $form.ClientSize = New-Object Drawing.Size 420, 110
  $lb = New-Object Windows.Forms.Label; $lb.Text = $j.text; $lb.SetBounds(20, 16, 380, 46); $lb.Font = New-Object Drawing.Font 'Microsoft YaHei UI', 9.5
  $pb = New-Object Windows.Forms.ProgressBar; $pb.Style = 'Marquee'; $pb.SetBounds(20, 74, 380, 14)
  $form.Controls.AddRange(@($lb, $pb)); $form.Show(); $form.Hide(); $form.Show()   # 隐藏方式启动的进程，第一次 Show 会被系统忽略
} catch { Say "进度窗没显示：$_" }
function Pause-Ms($ms) { $e = [DateTime]::UtcNow.AddMilliseconds($ms); do { if ($form) { [Windows.Forms.Application]::DoEvents() }; Start-Sleep -Milliseconds 40 } while ([DateTime]::UtcNow -lt $e) }
function Wait-Proc($p, $sec) { $e = [DateTime]::UtcNow.AddSeconds($sec); while (-not $p.HasExited) { if ([DateTime]::UtcNow -gt $e) { return $false }; Pause-Ms 200 }; return $true }
function Run-Wait($file, $argLine, $sec) {
  $p = Start-Process $file -ArgumentList $argLine -WindowStyle Hidden -PassThru; $null = $p.Handle
  if (-not (Wait-Proc $p $sec)) { try { $p.Kill() } catch { }; return -1 }
  return $p.ExitCode
}
$prefix = $j.dir.TrimEnd('\') + '\'
function Stop-App { Get-Process | Where-Object { try { $_.Path -and $_.Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) } catch { $false } } | Stop-Process -Force -ErrorAction SilentlyContinue; Pause-Ms 800 }
function Copy-Tree($a, $b) { $rc = Run-Wait 'robocopy.exe' ('"{0}" "{1}" /MIR /R:3 /W:1 /NFL /NDL /NJH /NJS /NP' -f $a.TrimEnd('\'), $b.TrimEnd('\')) 600; return ($rc -ge 0 -and $rc -lt 8) }
function Remove-Own($p) { if ($p -and $p.StartsWith($j.work, [StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $p)) { try { if ([IO.Directory]::Exists($p)) { [IO.Directory]::Delete($p, $true) } else { [IO.File]::Delete($p) } } catch { Say "没清掉 ${p}：$_" } } }
function Start-App($exe) { Start-Process -FilePath $exe -WorkingDirectory $j.dir }

[IO.File]::WriteAllText($j.started, 'ok')   # 程序看到这个才会退出
$backed = $false; $touched = $false; $restored = $true
try {
  $old = Get-Process -Id $j.pid -ErrorAction SilentlyContinue
  if ($old) { if (-not (Wait-Proc $old 25)) { Say '程序没自己退出，结束它' } }
  Stop-App
  Remove-Own $j.backup
  if (-not (Copy-Tree $j.dir $j.backup)) { throw 'backup failed' }
  $backed = $true; Say '旧版已备份'
  $touched = $true
  $rc = Run-Wait $j.installer ('--updated /S /D=' + $j.dir) 900   # /D 必须放最后，而且不能加引号
  Say "安装程序退出码 $rc"
  if ($rc -ne 0) { throw "installer exit code $rc" }
  $v = ([IO.File]::ReadAllText((Join-Path $j.dir 'resources\app\package.json')) | ConvertFrom-Json).version
  if ($v -ne $j.to) { throw "installed version is $v" }
  # 以后万一程序改名，exe 的名字会变：同名的没有了就用目录里最大的那个
  $exe = $j.exe
  if (-not (Test-Path -LiteralPath $exe)) { $exe = (Get-ChildItem -LiteralPath $j.dir -Filter *.exe | Where-Object { $_.Name -notlike 'Uninstall*' } | Sort-Object Length -Descending | Select-Object -First 1).FullName }
  Start-App $exe
  $ok = $false; $e = [DateTime]::UtcNow.AddSeconds(150)
  while (-not $ok -and [DateTime]::UtcNow -lt $e) {
    Pause-Ms 500
    if (Test-Path -LiteralPath $j.booted) { try { $ok = ([IO.File]::ReadAllText($j.booted) | ConvertFrom-Json).v -eq $j.to } catch { } }
  }
  if (-not $ok) { throw "the new version didn't start" }
  Say '新版起来了'
  Save-Result $true '' $true
  Remove-Own $j.backup; Remove-Own $j.installer; Remove-Own $j.started; Remove-Own $Job
} catch {
  $why = "$($_.Exception.Message)"; Say "失败：$why"
  if ($form -and $backed) { $lb.Text = $j.undo }
  if ($touched -and $backed) { Stop-App; $restored = Copy-Tree $j.backup $j.dir; Say "还原旧版：$restored" }
  Save-Result $false $why $restored
  if ($restored -and $backed) { Remove-Own $j.backup }
  try { Start-App $j.exe } catch { Say "旧版没打开：$_" }
}
if ($form) { $form.Close() }

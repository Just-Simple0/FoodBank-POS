# 시험 창을 띄워 찍는다. 첫 인수: 찍은 그림을 둘 폴더.
param([string]$Dir)
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force $Dir | Out-Null
$out = Join-Path $PSScriptRoot 'out'; $exe = "$out\win\FoodBankPOS-Window.exe"; $shot = "$out\shot\shot.exe"; $report = "$Dir\report.txt"
function Say($s) { $s | Tee-Object -FilePath $report -Append }
$os = Get-CimInstance Win32_OperatingSystem
Say "os $($os.Caption) $($os.Version) $env:PROCESSOR_ARCHITECTURE"
Say "gpu $((Get-CimInstance Win32_VideoController).Name -join ', ')"
Say "net48 release $((Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full').Release)"
& $shot res 1920 1080 | ForEach-Object { Say $_ }
function Snap($name, [string[]]$a, $title) {
  $log = "$Dir\$name.log"
  $p = Start-Process $exe -ArgumentList ($a + "--log=$log") -PassThru
  for ($i = 0; $i -lt 60 -and !((Test-Path $log) -and (Select-String -Quiet -Path $log -Pattern 'page ready|missing shown')); $i++) { Start-Sleep -Milliseconds 300 }
  & $shot shot $title "$Dir\$name.png" | ForEach-Object { Say "[$name] $_" }
  if (!$p.HasExited) { $p.CloseMainWindow() | Out-Null; if (!$p.WaitForExit(5000)) { $p.Kill() } }
  if (Test-Path $log) { Get-Content $log | ForEach-Object { Say "  $_" } }
}
$tool = 'FoodBank POS 관리 도구'; $setup = 'FoodBank POS 설치'
# 갓 만든 윈도우 11 러너는 첫 로그인 안내가 화면을 덮고 있다. 쓰고 버리는 러너라 그 안내만 닫는다.
Get-Process | Where-Object { $_.ProcessName -in 'WWAHost', 'CloudExperienceHost', 'CloudExperienceHostBroker', 'UserOOBEBroker' } | ForEach-Object { Say "close $($_.ProcessName)"; Stop-Process -Id $_.Id -Force }
Start-Sleep 5
& $shot esc | ForEach-Object { Say $_ }
Snap 'warm' @('--view=tool') $tool
foreach ($s in 100, 125, 150) {
  & $shot scale $s | ForEach-Object { Say "scale $s $_" }
  if ($LASTEXITCODE -eq 0) { Snap "tool-$s" @('--view=tool') $tool; Snap "setup-$s" @('--view=setup', '"--query=view=setup&case=left&at=choose&way=keep"') $setup }
  else { $k = ($s / 100).ToString([Globalization.CultureInfo]::InvariantCulture); Snap "tool-$s-emulated" @('--view=tool', "--scale=$k") $tool; Snap "setup-$s-emulated" @('--view=setup', "--scale=$k", '"--query=view=setup&case=left&at=choose&way=keep"') $setup }
}
& $shot scale 100 | Out-Null
# WebView2가 없을 때: 없는 폴더를 가리켜 흉내 낸다.
New-Item -ItemType Directory -Force "$Dir\none" | Out-Null
Snap 'tool-no-webview2' @('--view=tool', "--runtime=$Dir\none") $tool
# 꾸민 Inno 마법사
foreach ($n in 1, 2) {
  if ($n -eq 1) { $p = Start-Process "$out\trial-styled-setup.exe" -ArgumentList "/LOG=$Dir\styled.log" -PassThru; Start-Sleep 4 }
  $t = (Get-Process | Where-Object { $_.MainWindowTitle -like '*FoodBank POS*' } | Select-Object -First 1).MainWindowTitle
  if ($n -eq 1) { & $shot type $t '김가람' '000000' '000000' }
  Say "styled title: $t"
  & $shot shot $t "$Dir\styled-$n.png" | ForEach-Object { Say "[styled-$n] $_" }
  & $shot click $t '다음' | ForEach-Object { Say $_ }
}
Get-Process | Where-Object { $_.Path -like "*trial-styled-setup*" } | Stop-Process -Force
# 섞기: 설치 파일 하나가 우리 창을 띄우고, 창이 같은 파일을 조용히 돌린다.
$app = "$env:ProgramFiles\FoodBankPOS-WindowTrial"; if (!(Test-Path $env:ProgramFiles)) { $app = "${env:ProgramFiles(x86)}\FoodBankPOS-WindowTrial" }
function Mixed($name, $extra) {
  $p = Start-Process "$out\trial-mixed-setup.exe" -ArgumentList (@("/LOG=$Dir\$name.log", '"/QUERY=view=setup&engine=1&auto=1"') + $extra) -PassThru
  Start-Sleep 7; & $shot shot $setup "$Dir\$name-a.png" | ForEach-Object { Say "[$name] $_" }
  Start-Sleep 12; & $shot shot $setup "$Dir\$name-b.png" | ForEach-Object { Say "[$name] $_" }
  Say "[$name] files $(($env:ProgramFiles, ${env:ProgramFiles(x86)} | ForEach-Object { "$_\FoodBankPOS-WindowTrial" } | Where-Object { Test-Path $_ } | ForEach-Object { Get-ChildItem -Recurse -File $_ }).Count)"
  Get-Process | Where-Object { $_.ProcessName -eq 'FoodBankPOS-Window' } | ForEach-Object { $_.CloseMainWindow() | Out-Null }
  if (!$p.WaitForExit(15000)) { Say "[$name] setup still open" }
}
Mixed 'mixed-fail' @("`"/WINARGS=--log=$Dir\mixed-fail-win.log --engine-args=/FAIL=1`"")
Mixed 'mixed-ok' @("`"/WINARGS=--log=$Dir\mixed-ok-win.log`"")
foreach ($f in 'mixed-fail-win.log', 'mixed-ok-win.log') { if (Test-Path "$Dir\$f") { Say $f; Get-Content "$Dir\$f.engine.txt" -ErrorAction SilentlyContinue | Select-String 'Rolling|rollback|exit code|error|not exist|찾을 수|Deinit' | Select-Object -First 12 | ForEach-Object { Say "    $_" }; Get-Content "$Dir\$f" | ForEach-Object { Say "  $_" } } }
$un = Get-ChildItem $env:ProgramFiles\FoodBankPOS-WindowTrial, ${env:ProgramFiles(x86)}\FoodBankPOS-WindowTrial -Filter 'unins*.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
if ($un) { $d = $un.DirectoryName; $u = Start-Process $un.FullName -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES' -PassThru -Wait; Start-Sleep 2; Say "uninstall exit $($u.ExitCode) left $(Test-Path $d)" }
# 창을 못 띄우면 보통 마법사가 이어받는지
$p = Start-Process "$out\trial-mixed-setup.exe" -ArgumentList "/LOG=$Dir\fallback.log", "`"/WINARGS=--runtime=$Dir\none`"" -PassThru
Start-Sleep 6; $t = (Get-Process | Where-Object { $_.MainWindowTitle -like '*FoodBank POS*' } | Select-Object -First 1).MainWindowTitle; Say "fallback title: $t"
if ($t) { & $shot shot $t "$Dir\fallback.png" | ForEach-Object { Say "[fallback] $_" } }
Get-Process | Where-Object { $_.Path -like "*trial-mixed-setup*" } | Stop-Process -Force
# 백신 검사
$mp = "$env:ProgramFiles\Windows Defender\MpCmdRun.exe"
if (Test-Path $mp) { foreach ($f in $exe, "$out\trial-mixed-setup.exe") { $r = & $mp -Scan -ScanType 3 -File $f -DisableRemediation 2>&1; Say "defender $(Split-Path -Leaf $f) exit $LASTEXITCODE $($r -join ' ')" } }
Remove-Item "$Dir\none" -Recurse -ErrorAction SilentlyContinue
exit 0

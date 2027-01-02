# 설치 마법사를 창으로 띄워 끝까지 눌러 본다(CI의 installer 일, 설계 6장). Windows의 관리자 권한 PowerShell 7에서 돈다.
#
#   pwsh tools/release/wizard-walk.ps1 -Installer <설치 파일> -OutDir <화면과 기록을 둘 폴더> [-Mode fresh|quit|reinstall]
#
#   fresh      처음 설치: 첫 책임자와 PIN, 백업 폴더, 체크 칸을 모두 끄고, Tailscale 로그인을 건너뛰고, 마무리, 백업 암호, 마침
#   quit       설정을 시작하기 전에 [그만두기]. 설정 파일이 생기지 않아야 한다(다시 실행하면 fresh로 이어진다)
#   reinstall  지운 뒤, 또는 서비스를 등록하기 전에 꺼진 뒤 다시 설치(데이터가 남아 있음): 화면 안에서 서비스만 다시 등록
#
# 사람 대신 Win32 메시지로 누르고 쓴다. 화면마다 PNG를 남기고, 멈추면 그때의 화면과 창의 글을 남긴다.
# Tailscale 설치, 로그인, Funnel은 하지 않는다(앱을 인터넷에 열지 않는다). 이름과 PIN은 가짜다. 백업 암호 화면도 찍지만, 곧 사라지는 시험 PC에서 방금 만든 값이다.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Installer,
  [Parameter(Mandatory)][string]$OutDir,
  [ValidateSet('fresh', 'quit', 'reinstall')][string]$Mode = 'fresh',
  [string]$Name = '가짜 책임자',
  [string]$Pin = '482915',
  [string]$BackupDir = 'C:\fbpos-ci-backup-wizard',
  [int]$AppPort = 3000,
  # 가짜 도우미로 화면만 눌러 볼 때. 앱 응답과 명령줄 확인을 뺀다(CI에서는 쓰지 않는다).
  [switch]$ScreensOnly
)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public class WalkControl {
  public IntPtr Handle; public string Class; public string Text; public bool Enabled; public int Left, Top, Width, Height;
}

public static class Walk {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, EnumProc p, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeoutW(IntPtr h, uint m, IntPtr w, StringBuilder l, uint flags, uint ms, out IntPtr result);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeoutW(IntPtr h, uint m, IntPtr w, string l, uint flags, uint ms, out IntPtr result);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeoutW(IntPtr h, uint m, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
  const uint AbortIfHung = 2;

  static string ClassOf(IntPtr h) { var s = new StringBuilder(256); GetClassNameW(h, s, 256); return s.ToString(); }
  static string TextOf(IntPtr h) {
    var s = new StringBuilder(8192); IntPtr r;
    SendMessageTimeoutW(h, 0x000D, (IntPtr)8192, s, AbortIfHung, 5000, out r); // WM_GETTEXT
    return s.ToString();
  }
  static WalkControl Describe(IntPtr h) {
    RECT r; GetWindowRect(h, out r);
    return new WalkControl { Handle = h, Class = ClassOf(h), Text = TextOf(h), Enabled = IsWindowEnabled(h), Left = r.L, Top = r.T, Width = r.R - r.L, Height = r.B - r.T };
  }
  public static uint ProcessOf(IntPtr h) { uint pid; GetWindowThreadProcessId(h, out pid); return pid; }
  /// 보이는 맨 위 창들. cls가 있으면 그 종류만.
  public static WalkControl[] Tops(string cls) {
    var list = new List<IntPtr>();
    EnumWindows((h, l) => { if (IsWindowVisible(h) && (string.IsNullOrEmpty(cls) || ClassOf(h) == cls)) list.Add(h); return true; }, IntPtr.Zero);
    return list.ConvertAll(Describe).ToArray();
  }
  /// 창 안의 보이는 것들. 위에서 아래로(다른 화면의 칸은 보이지 않는다).
  public static WalkControl[] Children(IntPtr top) {
    var list = new List<IntPtr>();
    EnumChildWindows(top, (h, l) => { if (IsWindowVisible(h)) list.Add(h); return true; }, IntPtr.Zero);
    var all = list.ConvertAll(Describe);
    all.Sort((a, b) => a.Top != b.Top ? a.Top.CompareTo(b.Top) : a.Left.CompareTo(b.Left));
    return all.ToArray();
  }
  public static void SetText(IntPtr h, string s) { IntPtr r; SendMessageTimeoutW(h, 0x000C, IntPtr.Zero, s, AbortIfHung, 5000, out r); } // WM_SETTEXT
  public static bool Checked(IntPtr h) { IntPtr r; SendMessageTimeoutW(h, 0x00F0, IntPtr.Zero, IntPtr.Zero, AbortIfHung, 5000, out r); return r == (IntPtr)1; } // BM_GETCHECK
  // 단추가 눌렸다고 부모 창에 알린다(WM_COMMAND, BN_CLICKED). BM_CLICK은 창이 앞에 있지 않으면 안 눌릴 수 있다.
  // 누르면 알림 창이 떠서 돌아오지 않을 수 있으므로 기다리지 않고 보낸다.
  public static void Click(IntPtr h) { PostMessageW(GetParent(h), 0x0111, (IntPtr)(GetDlgCtrlID(h) & 0xFFFF), h); }
  public static void Answer(IntPtr dialog, int id) { PostMessageW(dialog, 0x0111, (IntPtr)id, IntPtr.Zero); } // WM_COMMAND

  // 검은 창 지켜보기: 마법사가 도는 동안 새로 보인 콘솔 창을 모두 적는다.
  static readonly HashSet<string> consoleClasses = new HashSet<string> { "ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS" };
  static readonly HashSet<IntPtr> known = new HashSet<IntPtr>();
  static readonly List<string> seen = new List<string>();
  static volatile bool watching;
  static Thread watcher;
  static void Look(bool record) {
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h) || known.Contains(h) || !consoleClasses.Contains(ClassOf(h))) return true;
      known.Add(h);
      if (record) lock (seen) seen.Add(ClassOf(h) + ": " + TextOf(h));
      return true;
    }, IntPtr.Zero);
  }
  public static void WatchConsoles() {
    Look(false);
    watching = true;
    watcher = new Thread(() => { while (watching) { Look(true); Thread.Sleep(30); } }) { IsBackground = true };
    watcher.Start();
  }
  public static string[] StopWatching() {
    watching = false;
    if (watcher != null) watcher.Join(5000);
    lock (seen) return seen.ToArray();
  }
}
'@

$dataDir = Join-Path $env:ProgramData 'FoodBankPOS'
$envFile = Join-Path $dataDir 'pos.env'
$OutDir = (New-Item -ItemType Directory -Force $OutDir).FullName
$logFile = Join-Path $OutDir "wizard-$Mode.log"
$Installer = (Resolve-Path $Installer).ProviderPath
$script:shots = 0
# 더 긴 숫자나 시각의 소수점 아래(12:00:00.482915)가 우연히 같은 것은 PIN이 아니다.
$pinAlone = "(?<![\d.])$Pin(?!\d)"

# 화면의 글을 나눈 줄 그대로 기록에 남긴다(단어 중간에서 줄이 바뀌는지 보려고). 칸에 적힌 이름, PIN, 암호는 빼고 설명 글만.
function Write-Lines([IntPtr]$window) {
  [Walk]::Children($window) | Where-Object { $_.Class -in 'TNewStaticText', 'Static' -and $_.Text } | ForEach-Object { Write-Host ("  | " + ($_.Text -replace '\r?\n', "`n  | ")) }
}

function Save-Picture([string]$name, [IntPtr]$window) {
  if ($window -ne [IntPtr]::Zero) { Write-Lines $window }
  # 화면에서 그 창의 자리만 찍는다(창을 안 주면 화면 전체). 화면을 못 읽으면 창에게 그려 달라고 한다. 못 찍어도 누르기는 계속한다.
  $script:shots++
  $file = Join-Path $OutDir ('{0}-{1:00}-{2}.png' -f $Mode, $script:shots, $name)
  try {
    Add-Type -AssemblyName System.Drawing
    $w = [Walk]::GetSystemMetrics(0); $h = [Walk]::GetSystemMetrics(1)
    $target = $null
    if ($window -ne [IntPtr]::Zero) { $target = [Walk]::Tops('') | Where-Object { $_.Handle -eq $window } | Select-Object -First 1 }
    if ($target) { $w = $target.Width; $h = $target.Height }
    $bmp = [System.Drawing.Bitmap]::new($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
      try {
        if ($target) { $g.CopyFromScreen($target.Left, $target.Top, 0, 0, $bmp.Size) } else { $g.CopyFromScreen(0, 0, 0, 0, $bmp.Size) }
      } catch {
        if (-not $target) { throw }
        $dc = $g.GetHdc()
        try { [void][Walk]::PrintWindow($window, $dc, 2) } finally { $g.ReleaseHdc($dc) }
      }
      $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally { $g.Dispose(); $bmp.Dispose() }
  } catch { Write-Host "  화면을 찍지 못함($name): $($_.Exception.Message)" }
}

function Get-Wizard { [Walk]::Tops('TWizardForm') | Select-Object -First 1 }
function Get-Dialog {
  $w = Get-Wizard
  if (-not $w) { return $null }
  $owner = [Walk]::ProcessOf($w.Handle)
  [Walk]::Tops('#32770') | Where-Object { [Walk]::ProcessOf($_.Handle) -eq $owner } | Select-Object -First 1
}
function Get-Parts { $w = Get-Wizard; if ($w) { [Walk]::Children($w.Handle) } else { @() } }
function Read-Texts([IntPtr]$h) { ([Walk]::Children($h) | Where-Object { $_.Text } | ForEach-Object { "[$($_.Class)$(if (-not $_.Enabled) { ' 흐림' })] $($_.Text)" }) -join "`n" }

# 조건이 참이 될 때까지 기다린다. 기다리지 않던 알림 창이 뜨면 바로 멈춘다.
function Wait-Until([string]$what, [scriptblock]$test, [int]$seconds = 60, [switch]$DialogOk) {
  $until = [DateTime]::UtcNow.AddSeconds($seconds)
  while ([DateTime]::UtcNow -lt $until) {
    $r = & $test
    if ($r) { return $r }
    if (-not $DialogOk) {
      $d = Get-Dialog
      if ($d) { throw "기다리던 것: $what. 그런데 알림 창이 떴어요:`n$(Read-Texts $d.Handle)" }
    }
    Start-Sleep -Milliseconds 200
  }
  throw "${seconds}초 안에 되지 않았어요: $what"
}
function Wait-Page([string]$title, [int]$seconds = 60) {
  Wait-Until "'$title' 화면" { Get-Parts | Where-Object { $_.Class -eq 'TNewStaticText' -and $_.Text -eq $title } | Select-Object -First 1 } $seconds | Out-Null
  Write-Host "화면: $title"
}
function Find-Button([string]$pattern) { Get-Parts | Where-Object { $_.Class -eq 'TNewButton' -and $_.Text -match $pattern } | Select-Object -First 1 }
function Push-Button([string]$pattern, [int]$seconds = 60) {
  $b = Wait-Until "'$pattern' 단추를 누를 수 있음" { Find-Button $pattern | Where-Object Enabled } $seconds
  [Walk]::Click($b.Handle)
}
# 다음 / 설치 / 마침. 설치 화면 글이 영어로 나와도 찾는다.
$next = '^(다음|&?Next|설치\(|&?Install|마침|&?Finish)'
function Push-Next([int]$seconds = 60) { Push-Button $next $seconds }
function Assert([bool]$ok, [string]$why) { if (-not $ok) { throw $why } }

# 알림 창의 글을 확인하고 단추(1 확인, 6 예, 7 아니요)를 누른다.
function Answer-Dialog([string]$pattern, [int]$id) {
  $d = Wait-Until "'$pattern' 알림 창" { Get-Dialog } 30 -DialogOk
  $text = Read-Texts $d.Handle
  Assert ($text -match $pattern) "다른 알림 창이 떴어요(기다린 글: $pattern):`n$text"
  Save-Picture 'dialog' $d.Handle
  if ($id -eq 1) { [Walk]::Click(([Walk]::Children($d.Handle) | Where-Object Class -eq 'Button' | Select-Object -First 1).Handle) }
  else { [Walk]::Answer($d.Handle, $id) }
  Wait-Until '알림 창이 닫힘' { $h = $d.Handle; -not ([Walk]::Tops('#32770') | Where-Object { $_.Handle -eq $h }) } 30 -DialogOk | Out-Null
}

function Set-Fields([string[]]$class, [string[]]$values) {
  $fields = @(Get-Parts | Where-Object { $_.Class -in $class })
  Assert ($fields.Count -eq $values.Count) "$class 칸이 $($values.Count)개여야 하는데 $($fields.Count)개예요"
  for ($i = 0; $i -lt $values.Count; $i++) { [Walk]::SetText($fields[$i].Handle, $values[$i]) }
}

function Test-FirstPages {
  Wait-Page '첫 책임자' 120
  Save-Picture 'start' ([IntPtr]::Zero)
  # 빈 이름, 쉬운 PIN, 서로 다른 PIN은 받지 않는다.
  Set-Fields 'TPasswordEdit' @('', $Pin, $Pin)
  Push-Next
  Answer-Dialog '이름을 적으세요' 1
  Set-Fields 'TPasswordEdit' @($Name, '123456', '123456')
  Push-Next
  Answer-Dialog '이어지는 숫자' 1
  Set-Fields 'TPasswordEdit' @($Name, $Pin, '482916')
  Push-Next
  Answer-Dialog '서로 달라요' 1
  Set-Fields 'TPasswordEdit' @($Name, $Pin, $Pin)
  Save-Picture 'manager' (Get-Wizard).Handle
  Push-Next
  Wait-Page '매일 자동 백업'
  # 설정 파일에 쓸 수 없는 이름은 파일을 깔기 전에 막는다. 폴더 칸의 종류는 Inno 판마다 다르다(6.4는 TEdit).
  $folder = 'TNewPathEdit', 'TEdit'
  Set-Fields $folder @("$BackupDir#1")
  Push-Next
  Answer-Dialog '따옴표나 # 글자는' 1
  Set-Fields $folder @($BackupDir)
  Save-Picture 'backup' (Get-Wizard).Handle
  Push-Next
  Wait-Until '설치 단추' { Find-Button '^(설치\(|&?Install)' } | Out-Null
  Push-Next
  Wait-Page '이 PC 준비' 600
  Assert (-not (Find-Button '^(뒤로|< ?&?Back|&?Back)')) '설치한 뒤에 뒤로 단추가 보여요'
  # 지금 상태를 다 볼 때까지 기다린다.
  Wait-Until '이 PC의 상태 보기' { Find-Button $next | Where-Object Enabled } 120 | Out-Null
}

function Step-Quit {
  Test-FirstPages
  Push-Button '^그만두기'
  Answer-Dialog '처음 설정이 아직이에요' 6
}

function Step-Fresh {
  Test-FirstPages
  foreach ($c in @(Get-Parts | Where-Object { $_.Class -eq 'TNewCheckBox' -and $_.Enabled })) {
    if ([Walk]::Checked($c.Handle)) { [Walk]::Click($c.Handle) }
  }
  Wait-Until '체크 칸 끄기' { -not (Get-Parts | Where-Object { $_.Class -eq 'TNewCheckBox' -and $_.Enabled -and [Walk]::Checked($_.Handle) }) } | Out-Null
  Save-Picture 'prepare' (Get-Wizard).Handle
  Push-Next

  Wait-Page 'Tailscale 로그인'
  Assert (-not (Find-Button $next).Enabled) '로그인하지 않았는데 다음을 누를 수 있어요'
  Save-Picture 'login' (Get-Wizard).Handle
  Push-Button '^나중에 할게요'
  Answer-Dialog '로그인을 건너뛸까요' 6

  Wait-Page '마무리'
  Save-Picture 'finish' (Get-Wizard).Handle
  Assert (-not (Find-Button '^그만두기')) '설정하는 중에 그만두기가 보여요'
  # PIN은 어떤 프로그램의 명령줄에도 없어야 한다.
  if (-not $ScreensOnly) {
    $leak = @(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -match $pinAlone })
    Assert ($leak.Count -eq 0) "PIN이 명령줄에 있어요: $($leak.Name -join ', ')"
  }
  Wait-Until '처음 설정이 끝남' {
    $memo = Get-Parts | Where-Object Class -eq 'TNewMemo' | Select-Object -First 1
    if ($memo) { throw "마무리가 실패했어요:`n$($memo.Text)" }
    Get-Parts | Where-Object { $_.Class -eq 'TNewStaticText' -and $_.Text -eq '자동 백업 암호' }
  } 600 | Out-Null

  Wait-Page '자동 백업 암호'
  $shown = (Get-Parts | Where-Object Class -eq 'TNewEdit' | Select-Object -First 1).Text
  Assert ($shown -ceq (Read-Password)) '화면의 백업 암호가 설정 파일과 달라요'
  Save-Picture 'password' (Get-Wizard).Handle
  Assert (-not (Find-Button $next).Enabled) '종이에 적었다고 하기 전에 다음을 누를 수 있어요'
  [Walk]::Click((Get-Parts | Where-Object Class -eq 'TNewCheckBox' | Select-Object -First 1).Handle)
  Push-Next

  Complete-Wizard
}

function Step-Reinstall {
  Wait-Until '설치 단추' { Find-Button '^(설치\(|&?Install)' } 120 | Out-Null
  Push-Next
  Wait-Page '서비스 다시 등록' 600
  Save-Picture 'repair' (Get-Wizard).Handle
  Wait-Until '서비스 다시 등록이 끝남' {
    $memo = Get-Parts | Where-Object Class -eq 'TNewMemo' | Select-Object -First 1
    if ($memo -and (Get-Parts | Where-Object { $_.Text -eq '서비스 다시 등록' })) { throw "다시 등록하지 못했어요:`n$($memo.Text)" }
    Find-Button '^(마침|&?Finish)'
  } 600 | Out-Null
  Complete-Wizard
}

function Complete-Wizard {
  Wait-Page 'FoodBank POS를 깔았어요'
  Save-Picture 'done' (Get-Wizard).Handle
  # Tailscale을 건너뛰어도 설치는 끝나고, 다른 PC를 이어서 준비하는 방법을 알려 준다.
  $text = (Get-Parts | ForEach-Object Text) -join "`n"
  Assert ($text -match '다른 PC는 아직 못 써요') "다른 PC를 아직 못 쓴다는 글이 없어요:`n$text"
  $left = (Get-Parts | Where-Object Class -eq 'TNewMemo' | Select-Object -First 1).Text
  Assert ($left -match 'Tailscale') "남은 일에 Tailscale 로그인이 없어요: $left"
  # 이 PC에서는 바로 열 수 있다. 시험에서는 브라우저를 띄우지 않게 칸을 끈다.
  $open = Wait-Until '앱 열기 칸' { Get-Parts | Where-Object { $_.Class -eq 'TNewCheckBox' -and $_.Text -eq 'FoodBank POS 열기' } | Select-Object -First 1 }
  if ([Walk]::Checked($open.Handle)) { [Walk]::Click($open.Handle) }
  Wait-Until '앱 열기 칸 끄기' { -not [Walk]::Checked($open.Handle) } | Out-Null
  Push-Next
}

function Read-Password {
  $p = ((Get-Content $envFile | Where-Object { $_ -like 'BACKUP_PASSWORD=*' }) -replace '^BACKUP_PASSWORD=', '').Trim()
  Assert ($p.Length -ge 16) '설정 파일의 백업 암호가 이상해요'
  $p
}

# 비밀값이 남으면 안 되는 글 파일들(DB 폴더와 설정 파일 자신은 뺀다).
function Assert-NoSecrets {
  $password = Read-Password
  $files = @($logFile)
  foreach ($dir in $dataDir, (Join-Path $env:PUBLIC 'Desktop'), $OutDir, $env:TEMP) {
    if (Test-Path $dir) {
      $files += Get-ChildItem $dir -Recurse -File -Include *.log, *.txt, *.json, *.cmd, *.url, *.xml, *.ini, *.conf, *.env -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -notlike "$dataDir\pgdata*" -and $_.FullName -ne $envFile } | ForEach-Object FullName
    }
  }
  foreach ($f in $files | Sort-Object -Unique) {
    $text = Get-Content -Raw -LiteralPath $f -ErrorAction SilentlyContinue
    if (-not $text) { continue }
    Assert (-not $text.Contains($password)) "백업 암호가 파일에 남았어요: $f"
    Assert ($text -notmatch $pinAlone) "PIN이 파일에 남았어요: $f"
  }
  Assert ((Get-Content -Raw $envFile) -notmatch $pinAlone) 'PIN이 설정 파일에 남았어요'
  "글 파일 $($files.Count)개에 비밀값 없음"
}

Write-Host "화면 크기: $([Walk]::GetSystemMetrics(0))x$([Walk]::GetSystemMetrics(1)), 방식: $Mode"
if ($Mode -ne 'reinstall') {
  Assert (-not (Test-Path $envFile)) "처음 설치를 시험하려면 $envFile 이 없어야 해요"
  New-Item -ItemType Directory -Force $BackupDir | Out-Null
}
[Walk]::WatchConsoles()
$setup = Start-Process $Installer -ArgumentList "/LOG=`"$logFile`"" -PassThru
$null = $setup.Handle # 잡아 두지 않으면 끝난 뒤 종료 코드를 읽지 못한다.
try {
  switch ($Mode) {
    'fresh' { Step-Fresh }
    'quit' { Step-Quit }
    'reinstall' { Step-Reinstall }
  }
  if (-not $setup.WaitForExit(120000)) { throw '마지막 단추를 눌렀는데 설치 프로그램이 끝나지 않아요' }
  Assert ($setup.ExitCode -eq 0) "설치 프로그램이 $($setup.ExitCode)(으)로 끝났어요"
} catch {
  Save-Picture 'failed' ([IntPtr]::Zero)
  $w = Get-Wizard
  if ($w) { Write-Host "그때 마법사의 글:`n$(Read-Texts $w.Handle)" }
  $d = Get-Dialog
  if ($d) { Write-Host "그때 알림 창의 글:`n$(Read-Texts $d.Handle)" }
  if (Test-Path $logFile) { Write-Host "설치 기록의 끝:"; Get-Content $logFile -Tail 40 | Write-Host }
  Get-ChildItem (Join-Path $dataDir 'logs') -File -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "== $($_.Name)"; Get-Content $_.FullName -Tail 40 | Write-Host }
  # 아무도 닫지 못하는 마법사를 남기지 않는다. 화면 창을 가진 것(임시 폴더의 설치 프로그램)부터 끈다.
  if ($w) { Stop-Process -Id ([Walk]::ProcessOf($w.Handle)) -Force -ErrorAction SilentlyContinue }
  Stop-Process -Id $setup.Id -Force -ErrorAction SilentlyContinue
  throw
} finally {
  $consoles = [Walk]::StopWatching()
}
Assert ($consoles.Count -eq 0) "검은 창이 떴어요: $($consoles -join ' / ')"

if ($Mode -eq 'quit') {
  Assert (-not (Test-Path $envFile)) '그만뒀는데 설정 파일이 생겼어요'
  Assert (Test-Path "$env:ProgramFiles\FoodBankPOS\install-layout.json") '프로그램 파일이 없어요'
} else {
  Assert-NoSecrets
  if (-not $ScreensOnly) {
    Invoke-RestMethod "http://127.0.0.1:$AppPort/api/health" | ConvertTo-Json -Compress
    $link = Get-Content -Raw (Join-Path $env:PUBLIC 'Desktop\FoodBank POS.url')
    Assert ($link -match "URL=http://127\.0\.0\.1:$AppPort/") "바탕화면 바로가기의 주소가 달라요:`n$link"
  }
}
Write-Host "마법사를 끝까지 눌렀어요($Mode, 화면 $($script:shots)장)"

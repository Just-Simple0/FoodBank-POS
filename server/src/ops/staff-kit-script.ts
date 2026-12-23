import { TAILSCALE_INSTALL_PS } from "./tailscale-install.js";

/**
 * 직원 PC 준비 파일(직원PC-준비.cmd)의 내용. 파일 하나 안에 cmd 머리와 PowerShell 본문이 함께 있다.
 *
 * - cmd 머리는 영문·숫자만 쓴다. cmd는 한국어 Windows에서 CP949로 읽으므로 한글이 있으면 깨진다. 본문은 cmd가 읽기 전에
 *   끝나고(exit /b), PowerShell이 이 파일을 UTF-8로 직접 읽어 돌린다. 그래서 chcp도 BOM도 필요 없다(BOM이 있으면 cmd 첫 줄이 깨진다).
 * - 파일 위치는 환경 변수로 넘겨 빈칸·한글·따옴표가 있는 폴더에서도 된다.
 * - 관리자 권한은 Tailscale 설치에만 쓴다. 직원이 표준 계정이면 관리자 창은 다른 Windows 계정으로 돌기 때문에,
 *   로그인·초대·바로가기는 모두 처음 연 창(직원 계정)에서 한다.
 */

export const KIT_MARKER = "#POS-KIT-PS1#";
/** 메인 PC 주소 자리. staff-kit.ts가 형식을 확인한 값만 넣는다. */
export const HOST_SLOT = "@@POS_HOST@@";
export const PORT_SLOT = "@@POS_PORT@@";

export const KIT_CMD_HEADER = [
  "@echo off",
  "setlocal DisableDelayedExpansion",
  "title FoodBank POS",
  'set "POS_KIT_FILE=%~f0"',
  '"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -Command "$t = [System.IO.File]::ReadAllText($env:POS_KIT_FILE, [System.Text.Encoding]::UTF8); $PosKitText = $t.Substring($t.IndexOf(\'#POS-KIT-\' + \'PS1#\', [System.StringComparison]::Ordinal)); & ([ScriptBlock]::Create($PosKitText))"',
  'set "POS_KIT_CODE=%ERRORLEVEL%"',
  "echo.",
  "pause",
  "exit /b %POS_KIT_CODE%",
  "",
].join("\n");

/**
 * $PosKitMode: 없으면 직원 창, install이면 관리자 창(설치만), lib이면 함수만 정의(시험용).
 * 이 변수는 부르는 쪽 PowerShell에서만 정할 수 있고, 준비 파일을 더블클릭하면 늘 비어 있다.
 */
export const KIT_PS = String.raw`${KIT_MARKER}
$ErrorActionPreference = 'Stop'
$PosHost = '${HOST_SLOT}'
$PosPort = ${PORT_SLOT}
$PosUrl = 'https://' + $PosHost + $(if ($PosPort -eq 443) { '/' } else { ':' + $PosPort + '/' })
${TAILSCALE_INSTALL_PS}
# ── 화면 ──
function Show-Step([int]$Number, [string]$Title) {
  Write-Host ''
  Write-Host '──────────────────────────────────────────────'
  Write-Host ('  ' + $Number + ' / 5   ' + $Title) -ForegroundColor Cyan
  Write-Host '──────────────────────────────────────────────'
}
function Show-Todo([string]$Text) {
  Write-Host ''
  Write-Host ('  ▶ 지금 할 일: ' + $Text) -ForegroundColor Yellow
  Write-Host ''
}
function Show-Done([string]$Text) { Write-Host ('  [됨] ' + $Text) -ForegroundColor Green }
function Show-Note([string]$Text) { Write-Host ('    ' + $Text) }
function Stop-Kit([string]$What, [string]$Next) {
  Write-Host ''
  Write-Host ('  [멈춤] ' + $What) -ForegroundColor Red
  Write-Host ('    ' + $Next)
  Write-Host '    고친 뒤 이 파일을 다시 더블클릭하면 남은 것부터 이어서 해요.'
  throw 'POS-KIT-STOP'
}

# ── 바깥과 닿는 것(시험에서 바꿔 끼운다) ──
function Open-Link([string]$Url) { Start-Process -FilePath $Url }
function Read-Answer([string]$Question) { return [string](Read-Host $Question) }
function Wait-Seconds([int]$Seconds) { Start-Sleep -Seconds $Seconds }
function Get-DesktopDir { return [Environment]::GetFolderPath('Desktop') }
function Test-TcpPort([string]$HostName, [int]$Port, [int]$TimeoutMs) {
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $wait = $client.BeginConnect($HostName, $Port, $null, $null)
    if (-not $wait.AsyncWaitHandle.WaitOne($TimeoutMs)) { return $false }
    $client.EndConnect($wait)
    return $true
  } catch {
    return $false
  } finally {
    $client.Close()
  }
}
function Start-TailscaleApp([string]$Exe) {
  # 창 프로그램이 떠 있어야 이 Windows 계정에서 연결이 이어진다.
  $session = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
  $running = @(Get-Process -Name 'tailscale-ipn' -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session })
  if ($running.Count -gt 0) { return }
  $app = Join-Path (Split-Path -Parent $Exe) 'tailscale-ipn.exe'
  if (Test-Path -LiteralPath $app -PathType Leaf) { Start-Process -FilePath $app }
}

# ── Tailscale 상태 ──
function Get-TailscaleStatus([string]$Exe) {
  # 결과는 UTF-8이다. 콘솔 코드 페이지로 읽으면 한글 이름에서 깨지므로 직접 읽는다.
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $Exe
  $info.Arguments = 'status --json'
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  $info.StandardOutputEncoding = [System.Text.Encoding]::UTF8
  $info.StandardErrorEncoding = [System.Text.Encoding]::UTF8
  $empty = [pscustomobject]@{ BackendState = ''; AuthURL = ''; Self = $null; Peer = $null; Problem = '' }
  try {
    $p = [System.Diagnostics.Process]::Start($info)
    $out = $p.StandardOutput.ReadToEndAsync()
    $err = $p.StandardError.ReadToEndAsync()
    if (-not $p.WaitForExit(15000)) {
      try { $p.Kill() } catch { }
      return $empty
    }
    $p.WaitForExit()
    if (-not $out.Result.Trim()) {
      $empty.Problem = $err.Result.Trim()
      return $empty
    }
    return ($out.Result | ConvertFrom-Json)
  } catch {
    return $empty
  }
}
function Test-UsedByOther($Status) {
  return ([string]$Status.BackendState -eq 'InUseOtherUser' -or [string]$Status.Problem -match 'already in use')
}
function Get-NodeName($Node) {
  if (-not $Node) { return '' }
  return ([string]$Node.DNSName).TrimEnd('.').ToLowerInvariant()
}
function Find-MainPc($Status) {
  if (-not $Status.Peer) { return $null }
  foreach ($item in $Status.Peer.PSObject.Properties) {
    if ((Get-NodeName $item.Value) -eq $PosHost) { return $item.Value }
  }
  return $null
}
function Test-TailscaleLink([string]$Url) {
  # 로그인·초대 링크는 Tailscale 사이트의 https 주소만 연다.
  return ($Url -cmatch '\Ahttps://login\.tailscale\.com/[A-Za-z0-9/_?=&%.\-]+\z')
}

# ── 관리자 권한으로 설치 ──
function Get-TextHash([byte[]]$Bytes) {
  return [BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash($Bytes))
}
# 관리자 창에 넘길 짧은 명령. 임시 파일이 그사이 바뀌지 않았는지 해시로 맞춰 본 뒤에만 돌린다(다르면 20).
function Get-AdminCommand([string]$File, [string]$Hash) {
  $code = @(
    ('$f = ''' + [System.Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($File) + ''''),
    'try { $b = [System.IO.File]::ReadAllBytes($f) } catch { exit 20 }',
    ('if ([BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash($b)) -ne ''' + $Hash + ''') { exit 20 }'),
    '$PosKitMode = ''install''',
    '& ([ScriptBlock]::Create([System.Text.Encoding]::UTF8.GetString($b)))'
  ) -join [Environment]::NewLine
  return '-NoProfile -ExecutionPolicy Bypass -EncodedCommand ' + [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($code))
}
function Install-WithAdmin {
  $copy = Join-Path ([System.IO.Path]::GetTempPath()) ('FoodBankPOS-' + [guid]::NewGuid().ToString('N') + '.txt')
  $bytes = (New-Object System.Text.UTF8Encoding($false)).GetBytes($PosKitText)
  [System.IO.File]::WriteAllBytes($copy, $bytes)
  try {
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
    $info.Arguments = Get-AdminCommand $copy (Get-TextHash $bytes)
    $info.UseShellExecute = $true
    $info.Verb = 'runas'
    try {
      $p = [System.Diagnostics.Process]::Start($info)
    } catch {
      return 21
    }
    $p.WaitForExit()
    # 다른 계정의 창이면 종료 코드를 읽지 못할 수 있다. 됐는지는 부르는 쪽이 파일로 확인한다.
    try { return [int]$p.ExitCode } catch { return 22 }
  } finally {
    Remove-Item -LiteralPath $copy -Force -ErrorAction SilentlyContinue
  }
}
function Close-OwnTailscaleApp {
  # 설치 프로그램이 관리자 계정으로 띄운 창이 남으면 직원 계정에서 '다른 사용자가 쓰는 중'이 된다. 이 계정 것만 닫는다.
  $me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  foreach ($try in 1..5) {
    foreach ($proc in @(Get-CimInstance -ClassName Win32_Process -Filter "Name='tailscale-ipn.exe'" -ErrorAction SilentlyContinue)) {
      $owner = Invoke-CimMethod -InputObject $proc -MethodName GetOwnerSid -ErrorAction SilentlyContinue
      if ($owner -and $owner.Sid -eq $me) { Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue }
    }
    Start-Sleep -Seconds 1
  }
}
function Invoke-AdminInstall {
  Write-Host ''
  Write-Host '  Tailscale을 설치하는 창이에요. 끝나면 저절로 닫혀요. 닫지 말고 기다려 주세요.'
  $code = 12
  try {
    $code = Install-Tailscale
    if ($code -eq 0) { Close-OwnTailscaleApp }
  } catch {
    Write-Host ('  ' + $_.Exception.Message)
  }
  return $code
}

# ── 단계 ──
function Step-Install {
  Show-Step 1 'Tailscale 설치'
  $exe = Find-TailscaleExe
  if ($exe) {
    Show-Done '이미 설치돼 있어요.'
    return $exe
  }
  Show-Note 'Tailscale은 이 PC와 메인 PC를 안전하게 이어 주는 프로그램이에요.'
  Show-Note '설치하면 Tailscale 이용 약관(tailscale.com/terms)에 동의하는 것으로 봐요.'
  Show-Todo '"이 앱이 디바이스를 변경할 수 있도록 허용하시겠어요?" 창이 뜨면 [예]를 누르세요.'
  Show-Note '암호를 물으면 이 PC의 관리자 암호를 아는 분에게 넣어 달라고 하세요.'
  $code = Install-WithAdmin
  $exe = Find-TailscaleExe
  if ($code -eq 10) { Stop-Kit '이 PC의 Tailscale 파일이 Tailscale 회사의 서명과 달라 설치하지 않았어요.' '이 PC에서 더 하지 말고 책임자에게 이 화면을 보여 주세요.' }
  if (-not $exe) {
    if ($code -eq 21) { Stop-Kit '관리자 허용을 받지 못했어요.' '이 PC의 관리자 암호를 아는 분과 함께 다시 하고, [예]를 눌러 주세요.' }
    if ($code -eq 11) { Stop-Kit 'Tailscale 설치 파일을 받지 못했어요.' '인터넷이 되는지 확인하세요. 되는데도 안 되면 책임자에게 알려 주세요.' }
    Stop-Kit 'Tailscale을 설치하지 못했어요.' 'PC를 다시 시작하고 한 번 더 해 보세요. 그래도 안 되면 책임자에게 이 화면을 보여 주세요.'
  }
  Show-Done '설치했어요.'
  return $exe
}

function Step-Login([string]$Exe) {
  Show-Step 2 'Tailscale 로그인'
  Start-TailscaleApp $Exe
  # 막 켠 직후에는 상태가 비어 있거나 Starting이다. 이미 로그인한 PC에서 로그인 창을 띄우지 않게 잠깐 기다린다.
  $status = Get-TailscaleStatus $Exe
  foreach ($try in 1..10) {
    if (@('Running', 'NeedsLogin', 'NeedsMachineAuth', 'Stopped') -contains [string]$status.BackendState) { break }
    if (Test-UsedByOther $status) { break }
    Wait-Seconds 2
    $status = Get-TailscaleStatus $Exe
  }
  if (Test-UsedByOther $status) {
    Stop-Kit '이 PC의 다른 Windows 계정이 Tailscale을 쓰고 있어요.' 'PC를 다시 시작하고, 평소 쓰는 계정으로만 로그인한 뒤 다시 하세요.'
  }
  if ((Get-NodeName $status.Self) -eq $PosHost) {
    Stop-Kit '여기는 메인 PC예요. 이 파일은 직원 PC에서 쓰는 거예요.' '이 파일을 USB에 담아 직원 PC로 옮긴 뒤 거기서 더블클릭하세요.'
  }
  if ([string]$status.BackendState -eq 'Running') {
    Show-Done '이미 로그인돼 있어요.'
    return
  }
  Show-Todo '인터넷 창이 열리면 본인 계정(Google 등)으로 로그인하고 [Connect]를 누르세요.'
  Show-Note '사무실 공용 계정이 아니라 본인 계정이에요. 로그인하면 여기서 저절로 넘어가요.'
  Show-Note '인터넷 창이 안 열리면 화면 오른쪽 아래(시계 옆) Tailscale 아이콘을 누르고 [Log in]을 누르세요.'
  $up = Start-Process -FilePath $Exe -ArgumentList 'up', '--timeout=10m' -WindowStyle Hidden -PassThru
  $opened = ''
  $approval = $false
  $limit = (Get-Date).AddMinutes(10)
  try {
    while ((Get-Date) -lt $limit) {
      $status = Get-TailscaleStatus $Exe
      if ([string]$status.BackendState -eq 'Running') {
        Show-Done '로그인했어요.'
        return
      }
      if ([string]$status.BackendState -eq 'NeedsMachineAuth' -and -not $approval) {
        Show-Note '이 계정은 기기 승인이 필요해요. 계정을 관리하는 분에게 이 PC를 승인해 달라고 하세요.'
        $approval = $true
      }
      $link = [string]$status.AuthURL
      if ($link -and $link -cne $opened -and (Test-TailscaleLink $link)) {
        Open-Link $link
        $opened = $link
      }
      Wait-Seconds 2
    }
  } finally {
    if ($up -and -not $up.HasExited) { try { $up.Kill() } catch { } }
  }
  Stop-Kit '10분 동안 로그인이 끝나지 않았어요.' '계정이나 암호를 모르면 책임자에게 물어보세요.'
}

function Step-Invite([string]$Exe) {
  Show-Step 3 '메인 PC 초대 받기'
  if (Find-MainPc (Get-TailscaleStatus $Exe)) {
    Show-Done '이미 메인 PC가 연결돼 있어요.'
    return
  }
  Show-Note '책임자가 메일이나 메신저로 보낸 초대 링크가 필요해요. 없으면 책임자에게 "메인 PC 공유 초대"를 보내 달라고 하세요.'
  foreach ($round in 1..5) {
    Show-Todo '초대 링크를 여기에 붙여 넣고(마우스 오른쪽 단추) Enter를 누르세요.'
    Show-Note '메일에서 링크를 이미 눌렀으면 그냥 Enter를 누르세요.'
    $link = (Read-Answer '    초대 링크').Trim()
    if ($link -and -not (Test-TailscaleLink $link)) {
      Show-Note 'Tailscale 초대 링크가 아니에요. https://login.tailscale.com/ 으로 시작하는 링크를 붙여 넣거나, 메일에서 링크를 직접 누르세요.'
      continue
    }
    if ($link) { Open-Link $link }
    Show-Todo '인터넷 창에서 [Accept](수락)를 누르세요. 방금 로그인한 본인 계정이어야 해요.'
    Show-Note '메인 PC가 보이면 저절로 넘어가요. 3분까지 기다려요…'
    $limit = (Get-Date).AddMinutes(3)
    while ((Get-Date) -lt $limit) {
      if (Find-MainPc (Get-TailscaleStatus $Exe)) {
        Show-Done '메인 PC가 보여요.'
        return
      }
      Wait-Seconds 3
    }
    Show-Note '아직 메인 PC가 보이지 않아요. 수락했는지, 본인 계정이 맞는지 확인하고 한 번 더 해 볼게요.'
  }
  Stop-Kit '메인 PC 초대가 아직 이 PC에 보이지 않아요.' '책임자에게 초대를 새로 보내 달라고 하세요. 쓰지 않은 초대는 30일이 지나면 못 써요.'
}

function Step-Connect([string]$Exe) {
  Show-Step 4 '메인 PC 연결 확인'
  foreach ($try in 1..6) {
    if (Test-TcpPort $PosHost $PosPort 5000) {
      Show-Done '메인 PC와 연결돼요.'
      return
    }
    Wait-Seconds 3
  }
  $main = Find-MainPc (Get-TailscaleStatus $Exe)
  if ($main -and $main.Online -eq $false) {
    Stop-Kit '메인 PC가 꺼져 있거나 Tailscale이 꺼져 있어요.' '메인 PC를 켜고 1분쯤 뒤에 다시 하세요.'
  }
  Stop-Kit '메인 PC는 보이는데 프로그램이 열리지 않아요.' '책임자에게 "메인 PC에서 FoodBank POS가 열리는지" 확인해 달라고 하세요.'
}

function Step-Shortcut {
  Show-Step 5 '바탕화면 바로가기'
  $file = Join-Path (Get-DesktopDir) 'FoodBank POS.url'
  $text = "[InternetShortcut]" + [char]13 + [char]10 + 'URL=' + $PosUrl + [char]13 + [char]10
  if ((Test-Path -LiteralPath $file) -and [System.IO.File]::ReadAllText($file) -ceq $text) {
    Show-Done '이미 있어요.'
  } else {
    [System.IO.File]::WriteAllText($file, $text, [System.Text.Encoding]::ASCII)
    Show-Done '바탕화면에 [FoodBank POS]를 만들었어요. 다음부터는 이것만 더블클릭하세요.'
  }
}

function Invoke-StaffKit {
  if ($PosHost -cnotmatch '\A[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net\z') {
    Stop-Kit '준비 파일 안의 메인 PC 주소가 이상해요.' '책임자에게 준비 파일을 새로 만들어 달라고 하세요.'
  }
  Write-Host ''
  Write-Host '  FoodBank POS 직원 PC 준비' -ForegroundColor Cyan
  Show-Note ('메인 PC: ' + $PosUrl)
  Show-Note '다섯 단계예요. 노란 글씨가 나오면 그대로 따라 하세요. 도중에 닫아도 다시 하면 이어져요.'
  $exe = Step-Install
  Step-Login $exe
  Step-Invite $exe
  Step-Connect $exe
  Step-Shortcut
  Open-Link $PosUrl
  Write-Host ''
  Show-Done '준비가 끝났어요. 인터넷 창에 FoodBank POS가 열려요.'
  Show-Todo '"책임자 승인을 기다리고 있어요"가 보이면 책임자에게 승인해 달라고 하세요. 승인되면 저절로 바뀌어요.'
}

if ($PosKitMode -eq 'lib') { return }
if ($PosKitMode -eq 'install') {
  $code = Invoke-AdminInstall
  if ($code -ne 0) {
    Write-Host '  [멈춤] 설치하지 못했어요. 처음 창에 안내가 나와요.' -ForegroundColor Red
    $null = Read-Host '  Enter를 누르면 이 창이 닫혀요'
  }
  exit $code
}
try {
  Invoke-StaffKit
  exit 0
} catch {
  if ($_.Exception.Message -ne 'POS-KIT-STOP') {
    Write-Host ''
    Write-Host '  [멈춤] 예상하지 못한 문제가 생겼어요. 책임자에게 이 화면을 보여 주세요.' -ForegroundColor Red
    Write-Host ('    ' + $_.Exception.Message)
  }
  exit 1
}
`;

import { TAILSCALE_INSTALL_PS } from "./tailscale-install.js";

/**
 * 사무실 PC 준비 파일(직원PC-준비.cmd)의 내용. 파일 하나 안에 cmd 머리와 PowerShell 본문이 함께 있다.
 *
 * - 사무실 PC는 모두 사무실 공용 Tailscale 계정으로 로그인하고, 앱에서 직원을 고르고 PIN을 넣는다. 본인 계정으로 메인 PC를
 *   공유받은 PC(메인 PC가 이미 보임)는 계정을 바꾸지 않고 그대로 쓴다.
 * - cmd 머리는 영문·숫자만 쓴다. cmd는 한국어 Windows에서 CP949로 읽으므로 한글이 있으면 깨진다. 본문은 cmd가 읽기 전에
 *   끝나고(exit /b), PowerShell이 이 파일을 UTF-8로 직접 읽어 돌린다. 그래서 chcp도 BOM도 필요 없다(BOM이 있으면 cmd 첫 줄이 깨진다).
 * - 파일 위치는 환경 변수로 넘겨 빈칸·한글·따옴표가 있는 폴더에서도 된다.
 * - 관리자 권한은 Tailscale 설치에만 쓴다. 직원이 표준 계정이면 관리자 창은 다른 Windows 계정으로 돌기 때문에,
 *   로그인·바로가기는 모두 처음 연 창(직원 계정)에서 한다.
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
$script:PosSignedIn = $false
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
  Show-SignOut
  throw 'POS-KIT-STOP'
}

function Show-SignOut {
  # 로그인하거나 관리 화면을 연 브라우저에는 사무실 계정(메일, Tailscale 관리)이 열린 채 남는다.
  if ($script:PosSignedIn) { Show-Note '끝나면 인터넷 창에서 사무실 계정은 로그아웃하세요. 로그아웃해도 이 PC의 연결은 그대로예요.' }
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
function Wait-MainPc([string]$Exe) {
  # 막 연결된 직후에는 기기 목록이 비어 있을 수 있어 잠깐 기다린다.
  foreach ($try in 1..5) {
    if (Find-MainPc (Get-TailscaleStatus $Exe)) { return $true }
    Wait-Seconds 2
  }
  return $false
}
function Get-LoginName($Status) {
  if (-not $Status.Self -or -not $Status.User) { return '' }
  $id = [string]$Status.Self.UserID
  if (-not $id) { return '' }
  $user = $Status.User.PSObject.Properties[$id]
  if (-not $user) { return '' }
  return [string]$user.Value.LoginName
}
function Get-KeyExpiry($Status) {
  # 로그인이 풀리는 날(yyyy-MM-dd). 만료를 껐으면 값이 없거나 0001년이다.
  if (-not $Status.Self) { return '' }
  $day = ([string]$Status.Self.KeyExpiry -split 'T')[0]
  if ($day -match '\A0001-') { return '' }
  return $day
}
function Test-OfficeAccount($Status) {
  # 메인 PC와 같은 계정(같은 tailnet)인지. 공유받은 메인 PC는 이름 뒤쪽(tailnet)이 이 PC와 다르다.
  $mine = (Get-NodeName $Status.Self) -replace '\A[^.]*\.', ''
  $main = $PosHost -replace '\A[^.]*\.', ''
  return ($mine -eq $main)
}
function Test-Yes([string]$Answer) { return ($Answer.Trim() -match '\A(y|yes|ㅛ|네|예|응)\z') }
function Test-No([string]$Answer) { return ($Answer.Trim() -match '\A(n|no|ㅜ|아니요|아니오)\z') }
function Test-TailscaleLink([string]$Url) {
  # 로그인 링크는 Tailscale 사이트의 https 주소만 연다.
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

function Stop-NoMainPc {
  Stop-Kit '이 계정에서는 메인 PC가 보이지 않아요.' '책임자에게 이 화면을 보여 주고, 메인 PC와 같은 사무실 계정이 맞는지 확인해 달라고 하세요.'
}

function Confirm-Switch([string]$Exe) {
  # 로그인은 됐는데 메인 PC가 안 보일 때. 바꾸겠다고 해야만 계정을 바꾼다.
  $name = Get-LoginName (Get-TailscaleStatus $Exe)
  Write-Host ''
  Show-Note '로그인은 돼 있는데 메인 PC가 보이지 않아요. 사무실 공용 계정이 아닌 것 같아요.'
  Show-Note ('지금 계정: ' + $(if ($name) { $name } else { '(이름을 읽지 못했어요)' }))
  Show-Note '바꿔도 지금 계정은 지워지지 않아요. 시계 옆 Tailscale 아이콘에서 다시 고를 수 있어요.'
  foreach ($try in 1..3) {
    $answer = Read-Answer '    사무실 계정으로 바꿀까요? (y 또는 n을 누르고 Enter)'
    if (Test-Yes $answer) { return }
    if (Test-No $answer) { break }
  }
  Stop-NoMainPc
}

function Invoke-Login([string]$Exe, [string]$Command) {
  # up: 로그인이 풀린 계정으로 다시. login: 지금 계정은 남겨 두고 새 계정을 더한다.
  Show-Todo '인터넷 창이 열리면 사무실 공용 계정으로 로그인하고 [Connect]를 누르세요.'
  Show-Note '사무실 계정 암호를 아는 분(책임자)이 직접 넣어 주세요. 본인 계정이 아니에요.'
  Show-Note '인터넷 창에 다른 계정이 먼저 보이면 그대로 누르지 말고, 사무실 계정으로 바꿔 로그인하세요.'
  Show-Note '로그인하면 여기서 저절로 넘어가요. 인터넷 창이 안 열리면 화면 오른쪽 아래(시계 옆) Tailscale 아이콘을 누르고 [Log in]을 누르세요.'
  $run = Start-Process -FilePath $Exe -ArgumentList $Command, '--timeout=10m' -WindowStyle Hidden -PassThru
  $opened = ''
  $approval = $false
  # 계정을 바꿀 때는 시작하고 잠깐 예전 계정이 Running으로 보인다. 그것을 로그인된 것으로 보지 않는다.
  $moved = ($Command -eq 'up')
  $limit = (Get-Date).AddMinutes(10)
  try {
    while ((Get-Date) -lt $limit) {
      $ended = (-not $run -or $run.HasExited)
      $status = Get-TailscaleStatus $Exe
      $state = [string]$status.BackendState
      if ($state -eq 'Running') {
        if ($moved -or $ended) {
          $script:PosSignedIn = $true
          return
        }
      } elseif ($state) {
        $moved = $true
        if ($state -eq 'NeedsMachineAuth' -and -not $approval) {
          Show-Note '이 계정은 기기 승인이 필요해요. Tailscale 관리 화면의 Machines에서 이 PC를 승인(Approve)하세요.'
          $approval = $true
        }
        $link = [string]$status.AuthURL
        if ($link -and $link -cne $opened -and (Test-TailscaleLink $link)) {
          Open-Link $link
          $opened = $link
        }
      }
      Wait-Seconds 2
    }
  } finally {
    if ($run -and -not $run.HasExited) { try { $run.Kill() } catch { } }
  }
  Stop-Kit '10분 동안 로그인이 끝나지 않았어요.' '사무실 계정 암호를 아는 분(책임자)과 함께 다시 하세요.'
}

function Step-Login([string]$Exe) {
  Show-Step 2 '사무실 계정으로 로그인'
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
    Stop-Kit '여기는 메인 PC예요. 메인 PC는 이미 준비돼 있어요.' '이 파일을 USB에 담아 다른 사무실 PC로 옮긴 뒤 거기서 더블클릭하세요.'
  }
  $command = 'up'
  if ([string]$status.BackendState -eq 'Running') {
    if (Wait-MainPc $Exe) {
      Show-Done '이미 로그인돼 있고 메인 PC가 보여요.'
      return
    }
    Confirm-Switch $Exe
    $command = 'login'
  }
  foreach ($round in 1..3) {
    Invoke-Login $Exe $command
    if (Wait-MainPc $Exe) {
      Show-Done '로그인했어요. 메인 PC가 보여요.'
      return
    }
    if ($round -lt 3) { Confirm-Switch $Exe }
    $command = 'login'
  }
  Stop-NoMainPc
}

function Step-KeyExpiry([string]$Exe) {
  Show-Step 3 '로그인 만료 끄기'
  $status = Get-TailscaleStatus $Exe
  if (-not (Test-OfficeAccount $status)) {
    Show-Done '본인 계정으로 쓰는 PC라 건너뛰어요. 나중에 로그인이 풀리면 시계 옆 Tailscale 아이콘에서 본인 계정으로 다시 로그인하세요.'
    return
  }
  $until = Get-KeyExpiry $status
  if (-not $until) {
    Show-Done '이미 꺼져 있어요.'
    return
  }
  $name = ((Get-NodeName $status.Self) -split '\.')[0]
  Show-Note ('그대로 두면 ' + $until + '에 로그인이 풀려 이 PC에서 프로그램이 안 열려요(기본 180일).')
  $script:PosSignedIn = $true
  foreach ($round in 1..3) {
    Open-Link 'https://login.tailscale.com/admin/machines'
    Show-Todo ('인터넷 창에서 [' + $name + '] 줄의 오른쪽 끝 점 세 개를 누르고 [Disable key expiry]를 누르세요.')
    Show-Note '로그인을 물으면 이번에도 사무실 계정으로 하세요.'
    if (Test-No (Read-Answer '    다 했으면 Enter, 나중에 하려면 n을 누르고 Enter')) { break }
    foreach ($try in 1..5) {
      $status = Get-TailscaleStatus $Exe
      if ([string]$status.BackendState -eq 'Running' -and -not (Get-KeyExpiry $status)) {
        Show-Done '껐어요.'
        return
      }
      Wait-Seconds 2
    }
    Show-Note ('아직 켜져 있어요. [' + $name + '] 줄이 맞는지 보세요.')
  }
  Show-Note ('지금은 넘어갈게요. ' + $until + ' 전에 이 파일을 다시 더블클릭하면 이어서 할 수 있어요.')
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
  if (-not $main) { Stop-NoMainPc }
  if ($main.Online -eq $false) {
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
  Write-Host '  FoodBank POS 사무실 PC 준비' -ForegroundColor Cyan
  Show-Note ('메인 PC: ' + $PosUrl)
  Show-Note '다섯 단계예요. 노란 글씨가 나오면 그대로 따라 하세요. 도중에 닫아도 다시 하면 이어져요.'
  $exe = Step-Install
  Step-Login $exe
  Step-KeyExpiry $exe
  Step-Connect $exe
  Step-Shortcut
  Open-Link $PosUrl
  Write-Host ''
  Show-Done '준비가 끝났어요. 인터넷 창에 FoodBank POS가 열려요.'
  if (Test-OfficeAccount (Get-TailscaleStatus $exe)) {
    Show-Todo '직원을 고르고 PIN을 넣으면 돼요. PIN이 없으면 책임자에게 임시 PIN을 달라고 하세요.'
  } else {
    Show-Todo '본인 계정으로 바로 들어가요. "책임자 승인을 기다리고 있어요"가 보이면 책임자에게 승인해 달라고 하세요.'
  }
  Show-SignOut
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

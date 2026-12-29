import { powershell, type Runner } from "./system.js";

/**
 * 공식 경로에서 Tailscale을 받아 까는 PowerShell(5.1) 함수들. 메인 PC 마법사와 사무실 PC 준비 파일이 같이 쓴다.
 * 설치 파일은 우리 .exe에 넣지 않는다(약관, #52). 그 PC가 직접 받는다: winget, 안 되면 공식 MSI.
 * 관리자 권한에서만 부른다. 바뀌는 값은 없다.
 *
 * - winget.exe는 PATH(사용자가 바꿀 수 있는 곳)가 아니라 Windows가 지키는 앱 폴더에서 찾는다.
 * - MSI는 관리자·SYSTEM만 쓰는 새 폴더에 받는다. 서명을 확인한 뒤 실행하기 전에 다른 프로그램이 바꿔 끼우지 못하게.
 * - 서명은 상태가 Valid이고 조직(O)이 하나뿐이며 정확히 Tailscale Inc.여야 한다. 아니면 깔지 않는다.
 */
export const TAILSCALE_INSTALL_PS = String.raw`
function Find-TailscaleExe {
  foreach ($base in @([Environment]::GetFolderPath('ProgramFiles'), $env:ProgramW6432)) {
    if ($base) {
      $exe = Join-Path $base 'Tailscale\tailscale.exe'
      if (Test-Path -LiteralPath $exe -PathType Leaf) { return $exe }
    }
  }
  return $null
}

function Test-TailscaleSignature([string]$File) {
  $sig = Get-AuthenticodeSignature -LiteralPath $File
  if ([string]$sig.Status -ne 'Valid' -or -not $sig.SignerCertificate) { return $false }
  $lines = $sig.SignerCertificate.SubjectName.Format($true) -split '\r?\n'
  $orgs = @($lines | Where-Object { $_ -match '^\s*O=' } | ForEach-Object { ($_ -replace '^\s*O=', '').Trim() })
  return ($orgs.Count -eq 1 -and $orgs[0] -ceq 'Tailscale Inc.')
}

function Get-TailscaleMsiArch {
  $arch = $env:PROCESSOR_ARCHITEW6432
  if (-not $arch) { $arch = $env:PROCESSOR_ARCHITECTURE }
  if ($arch -eq 'AMD64') { return 'amd64' }
  if ($arch -eq 'ARM64') { return 'arm64' }
  return 'x86'
}

function Select-TailscaleMsi([string]$Page, [string]$Arch) {
  $best = $null
  $bestVersion = $null
  foreach ($m in [regex]::Matches($Page, 'tailscale-setup-(\d+\.\d+\.\d+)-' + $Arch + '\.msi')) {
    $v = [version]$m.Groups[1].Value
    if ($null -eq $bestVersion -or $v -gt $bestVersion) {
      $best = $m.Value
      $bestVersion = $v
    }
  }
  return $best
}

function Install-TailscaleByWinget {
  try {
    $pkg = Get-AppxPackage -Name 'Microsoft.DesktopAppInstaller' | Sort-Object { [version]$_.Version } | Select-Object -Last 1
    if (-not $pkg) { return }
    $winget = Join-Path $pkg.InstallLocation 'winget.exe'
    if (-not (Test-Path -LiteralPath $winget -PathType Leaf)) { return }
    Write-Host 'Tailscale을 받아 설치하고 있어요. 몇 분 걸릴 수 있어요…'
    $argList = @('install', '--id', 'Tailscale.Tailscale', '--exact', '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity')
    $p = Start-Process -FilePath $winget -ArgumentList $argList -NoNewWindow -PassThru
    if (-not $p.WaitForExit(600000)) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
  } catch {
    Write-Host 'winget으로 설치하지 못했어요. 공식 설치 파일로 해 볼게요.'
  }
}

function Install-TailscaleByMsi {
  $dir = Join-Path ([Environment]::GetFolderPath('Windows')) ('Temp\FoodBankPOS-' + [guid]::NewGuid().ToString('N'))
  $acl = [System.Security.AccessControl.DirectorySecurity]::new()
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($sid in @('S-1-5-18', 'S-1-5-32-544')) {
    $id = [System.Security.Principal.SecurityIdentifier]::new($sid)
    $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($id, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
  }
  $null = [System.IO.Directory]::CreateDirectory($dir, $acl)
  try {
    $msi = Join-Path $dir 'tailscale.msi'
    try {
      Write-Host 'Tailscale 공식 설치 파일을 받고 있어요…'
      [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor [System.Net.SecurityProtocolType]::Tls12
      $ProgressPreference = 'SilentlyContinue'
      $from = 'https://pkgs.tailscale.com/stable/'
      $page = (Invoke-WebRequest -UseBasicParsing -Uri $from -TimeoutSec 60).Content
      $arch = Get-TailscaleMsiArch
      $name = Select-TailscaleMsi $page $arch
      if (-not $name -and $arch -eq 'arm64') { $name = Select-TailscaleMsi $page 'x86' }
      if (-not $name) { return 11 }
      Invoke-WebRequest -UseBasicParsing -Uri ($from + $name) -OutFile $msi -TimeoutSec 600
    } catch {
      return 11
    }
    if (-not (Test-TailscaleSignature $msi)) { return 10 }
    Write-Host '설치하고 있어요. 1~3분 걸려요…'
    $msiexec = Join-Path ([Environment]::SystemDirectory) 'msiexec.exe'
    $p = Start-Process -FilePath $msiexec -ArgumentList ('/i "' + $msi + '" /qn /norestart TS_NOLAUNCH=1') -Wait -PassThru
    if (@(0, 1641, 3010) -notcontains $p.ExitCode) { return 12 }
    return 0
  } finally {
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
  }
}

# 0 됨, 10 서명이 다름, 11 받지 못함, 12 설치 실패
function Install-Tailscale {
  if (-not (Find-TailscaleExe)) {
    Install-TailscaleByWinget
    if (-not (Find-TailscaleExe)) {
      $code = Install-TailscaleByMsi
      if ($code -ne 0) { return $code }
    }
  }
  # 이미 깔려 있던 것도 서명을 본다.
  $exe = Find-TailscaleExe
  if (-not $exe) { return 12 }
  if (-not (Test-TailscaleSignature $exe)) { return 10 }
  return 0
}
`;

/** 설치 결과(0이 아닌 코드)를 쉬운 말로. */
export function tailscaleInstallProblem(code: number): string {
  if (code === 10) return "이 PC의 Tailscale 파일이 Tailscale 회사의 서명과 달라 멈췄어요. 이 PC에서 더 하지 말고 개발자에게 알려 주세요.";
  if (code === 11) return "Tailscale 설치 파일을 받지 못했어요. 인터넷이 되는지 확인하세요.";
  return "Tailscale을 설치하지 못했어요. PC를 다시 시작한 뒤 한 번 더 해 보세요.";
}

/** 관리자 권한에서 Tailscale을 깐다(이미 있으면 그대로). 돌려주는 값은 Install-Tailscale의 코드. */
export async function installTailscale(run: Runner): Promise<number> {
  const r = await powershell(run, `$ErrorActionPreference = 'Stop'\n${TAILSCALE_INSTALL_PS}\nexit (Install-Tailscale)`, {}, { inherit: true });
  return r.code;
}

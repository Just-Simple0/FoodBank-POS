# 옮기는 날 순서표(docs/move-day.md)의 명령을 적힌 그대로, 가짜 자료로 끝까지 돌려 본다(.github/workflows/migrate.yml).
# Windows PowerShell 5.1로 돈다. FIRESTORE_EMULATOR_HOST가 이 PC일 때만 돈다.
param(
  [Parameter(Mandatory)][string]$Zip,
  [Parameter(Mandatory)][string]$Key
)
$ErrorActionPreference = 'Stop'
if ($env:FIRESTORE_EMULATOR_HOST -notmatch '^127\.0\.0\.1:\d+$') { throw '에뮬레이터에서만 해요.' }
if ($env:GITHUB_ACTIONS -ne 'true') { throw '서비스를 멈추고 DB를 바꾸는 연습이라 CI에서만 해요.' }
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$docs = Join-Path $PSScriptRoot '..\..\docs'
$guide = Get-Content (Join-Path $docs 'move-day.md') -Raw -Encoding UTF8
$install = Get-Content (Join-Path $docs 'install.md') -Raw -Encoding UTF8

$fullPath = $env:Path
# 막 깐 PC처럼: 설치가 PATH에 넣은 pos는 있고 node와 npm은 없다.
$env:Path = ([Environment]::GetEnvironmentVariable('Path', 'Machine') -split ';' | Where-Object { $_ -and -not (Test-Path (Join-Path $_ 'node.exe')) -and -not (Test-Path (Join-Path $_ 'npm.cmd')) }) -join ';'
if (Get-Command node, npm -ErrorAction SilentlyContinue) { throw 'node나 npm이 아직 보여요' }

function Block([string]$name) {
  $m = [regex]::Match($guide, "(?s)<!-- step:$name -->\s*``````powershell\r?\n(.*?)``````")
  if (-not $m.Success) { throw "순서표에 $name 명령이 없어요" }
  Write-Host "`n===== $name" -ForegroundColor Cyan
  Write-Host $m.Groups[1].Value
  [scriptblock]::Create($m.Groups[1].Value)
}
function Ok([string]$what) { if ($LASTEXITCODE -ne 0) { throw "$what 실패($LASTEXITCODE)" } }
function Wait-App {
  for ($i = 0; $i -lt 20; $i++) { try { if ((Invoke-WebRequest -UseBasicParsing http://127.0.0.1:3000/api/health).StatusCode -eq 200) { return } } catch { }; Start-Sleep -Seconds 2 }
  throw '앱이 켜지지 않았어요'
}

New-Item -ItemType Directory -Force "$HOME\Downloads" | Out-Null
Copy-Item $Zip "$HOME\Downloads"
Copy-Item $Key "$HOME\Downloads\some-key.json"

# 러너에는 백신 상태가 없을 수 있어, 이 단계의 오류는 넘긴다.
try { . (Block look) } catch { Write-Host "넘김: $_" }
. (Block status); Ok 'service status'
. (Block folder); Ok '풀기'
if (-not (Test-Path C:\pos-move\tool\export.mjs)) { throw '도구가 풀리지 않았어요' }
. (Block key); Ok '키 권한'
$sid = [System.Security.Principal.SecurityIdentifier]
$who = @((Get-Acl C:\pos-move\key.json).GetAccessRules($true, $true, $sid) | ForEach-Object { $_.IdentityReference.Value } | Sort-Object -Unique)
if (Compare-Object $who @('S-1-5-18', 'S-1-5-32-544')) { throw "키를 다른 계정도 읽을 수 있어요: $who" }
. (Block count); Ok '세어 보기'
. (Block export); Ok '내보내기'
. (Block backup); Ok '백업'
$backup = (Get-ChildItem X:\foodbank-pos-manual-*.posbak | Sort-Object LastWriteTime | Select-Object -Last 1).FullName
if (-not $backup) { throw '백업 파일이 없어요' }
. (Block import); Ok '옮기기'
. (Block verify); Ok '맞춰 보기'
. (Block start); Wait-App
. (Block after); Ok '옮긴 뒤 백업'

# 물러나기: 멈추고, 옮기기 전 백업으로 되돌린 뒤 다시 옮긴다.
. (Block hold)
. (Block passwords)
$m = [regex]::Match($install, '(?s)```powershell\r?\n(& \{\r?\n  \$ErrorActionPreference.*?\r?\n\})\r?\n```')
if (-not $m.Success) { throw '설치 안내에 되살리기 명령이 없어요' }
$restore = [regex]::Replace($m.Groups[1].Value, '(?m)^  \$backup = ".*?"', { "  `$backup = `"$backup`"" })
Write-Host "`n===== 백업 되살리기" -ForegroundColor Cyan
. ([scriptblock]::Create($restore))
Remove-Item Env:PGPASSWORD, Env:POS_BACKUP_PASSWORD
. (Block again)
Wait-App
. (Block backup); Ok '백업'
. (Block import); Ok '되돌린 뒤 다시 옮기기'
. (Block verify); Ok '되돌린 뒤 맞춰 보기'
. (Block start); Wait-App
$env:Path = $fullPath
Set-Location (Join-Path $docs '..')
Write-Host "`n순서표대로 끝까지 됐어요." -ForegroundColor Green
exit 0

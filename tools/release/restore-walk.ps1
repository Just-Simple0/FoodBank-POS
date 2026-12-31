# 설치 안내의 "백업 되살리기" 명령을 적힌 그대로 돌려 본다(.github/workflows/ci.yml).
# 메인 PC와 같은 Windows PowerShell 5.1로 돈다. 서비스를 멈추고 DB를 바꾸므로 CI에서만 돈다.
param([Parameter(Mandatory)][string]$BackupDir, [Parameter(Mandatory)][int]$PgPort)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'CI에서만 해요.' }
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$guide = Get-Content (Join-Path $PSScriptRoot '..\..\docs\install.md') -Raw -Encoding UTF8
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine')

function Block([string]$what, [string]$pattern) {
  $m = [regex]::Match($guide, $pattern)
  if (-not $m.Success) { throw "설치 안내에 $what 명령이 없어요" }
  $m.Groups[1].Value
}
function Sql([string]$q) {
  $out = & 'C:\Program Files\FoodBankPOS\pgsql\bin\psql.exe' -v ON_ERROR_STOP=1 -h 127.0.0.1 -p $PgPort -U pos -d foodbank_pos -At -c $q
  if ($LASTEXITCODE -ne 0) { throw "psql 실패: $q" }
  $out
}
$count = 'SELECT (SELECT count(*) FROM customers), (SELECT count(*) FROM provisions), (SELECT count(*) FROM provision_items)'

# 암호를 묻지 않게 하는 세 줄. 이 창에 암호가 정해져야 아래가 묻지 않고 돈다.
. ([scriptblock]::Create((Block '암호' '(?s)```powershell\r?\n(  \$e = Get-Content.*?)  ```')))
if (-not $env:PGPASSWORD -or -not $env:POS_BACKUP_PASSWORD) { throw '설정에서 암호를 읽지 못했어요' }

$before = Sql $count
if ($before -match '^0\|') { throw "되살려 볼 자료가 없어요: $before" }
pos backup
if ($LASTEXITCODE -ne 0) { throw '백업 실패' }
$backup = (Get-ChildItem (Join-Path $BackupDir 'foodbank-pos-manual-*.posbak') | Sort-Object LastWriteTime | Select-Object -Last 1).FullName
if (-not $backup) { throw '백업 파일이 없어요' }
# 백업한 뒤에 생긴 것은 되살리면 없어진다.
Sql 'CREATE TABLE ci_after_backup(id int); DELETE FROM provision_items;' | Out-Null

$restore = Block '되살리기' '(?s)```powershell\r?\n(& \{\r?\n  \$ErrorActionPreference.*?\r?\n\})\r?\n```'
$restore = [regex]::Replace($restore, '(?m)^  \$backup = ".*?"', { "  `$backup = `"$backup`"" }).Replace('-p 5432', "-p $PgPort")
. ([scriptblock]::Create($restore))

$after = Sql $count
if ($after -ne $before) { throw "되살린 자료가 달라요: $before -> $after" }
if (Sql "SELECT to_regclass('ci_after_backup')") { throw '백업한 뒤에 만든 표가 남았어요' }
for ($i = 0; $i -lt 20; $i++) { try { if ((Invoke-WebRequest -UseBasicParsing http://127.0.0.1:3000/api/health).StatusCode -eq 200) { break } } catch { }; Start-Sleep -Seconds 2 }
if ($i -eq 20) { throw '되살린 뒤 앱이 켜지지 않았어요' }
Write-Host "되살렸어요: 고객, 제공, 물품 $after"
exit 0

import fs from "node:fs";
import path from "node:path";
import type { Queryable } from "../db.js";
import { notify } from "../access.js";
import { updateLocked } from "../update-lock.js";
import { readStatus, writeStatus } from "../update-status.js";
import { powershell, type Runner } from "./system.js";
import { INSTALLER_ARGS, INTERRUPTED, parseVersion, RESUME_TASK, type UpdateJournal, type UpdateJournalStore } from "./update.js";

/**
 * 업데이트 도중에 PC가 꺼졌을 때. 설치 파일은 이전 프로그램 파일을 먼저 지우므로, 그때 꺼지면 앱도 pos 명령도 남아 있지 않을 수 있다.
 * 그래서 새 버전을 깔기 바로 전에 관리자만 고칠 수 있는 <설치 폴더>\\updates에 기록(resume.json)과 스크립트(resume.ps1)를 두고,
 * PC가 켜지거나 누가 Windows에 들어올 때 도는 SYSTEM 작업을 등록한다(빠른 시작으로 끄고 켜면 「켜질 때」가 오지 않는다). 업데이트가 끝나면(실패해서 되돌린 때도) 모두 치운다.
 * 스크립트는 하던 설치 파일을 다시 실행해 프로그램을 갖춘 뒤 `pos update --resume`에 넘기고, 나머지는 update.ts가 이어서 한다.
 * 다섯 번 해도 끝나지 않으면 더 하지 않고, 있는 앱을 켜 둔다. 그 뒤에는 pos update를 실행하면 이어서 한다.
 */

const JOURNAL = "resume.json";
const SCRIPT = "resume.ps1";
const TRIES = "resume.tries";
/** 켜질 때와 Windows에 들어올 때마다 센다. */
const MAX_TRIES = 5;
/** 새 버전이 깔렸다는데도 이만큼 끝나지 않으면 새 버전이 돌지 않는 것: 이전 버전으로 되돌린다. */
const REVERT_FROM = 3;

/** Windows PowerShell 5.1이 읽는 파일이라 ASCII로만 쓴다. */
export const RESUME_SCRIPT = `$ErrorActionPreference = 'Continue'
$dir = $PSScriptRoot
$root = Split-Path -Parent $dir
$file = Join-Path $dir '${JOURNAL}'
$logs = Join-Path $env:ProgramData 'FoodBankPOS\\logs'
$log = Join-Path $logs ('update-resume-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')
New-Item -ItemType Directory -Force $logs | Out-Null
function Say($m) { Add-Content -LiteralPath $log -Encoding UTF8 -Value ((Get-Date -Format 's') + ' ' + $m) }
# A live update (or a resumed one) holds the lock. After a real restart no process is older than the lock.
function Live {
  try {
    $lock = Get-Content -Raw -LiteralPath (Join-Path $env:ProgramData 'FoodBankPOS\\updates\\update.lock') -ErrorAction Stop | ConvertFrom-Json
    $p = Get-Process -Id $lock.pid -ErrorAction Stop
    return (@('node', 'node-runner') -contains $p.Name -and $p.StartTime.ToUniversalTime() -le ([DateTimeOffset]$lock.startedAt).UtcDateTime.AddSeconds(5))
  } catch { return $false }
}
if (Live) { Say 'update still running'; exit 0 }
for ($i = 0; $i -lt 300 -and (Get-Process | Where-Object { $_.Name -like 'FoodBankPOS-Setup-*' }); $i++) { Start-Sleep -Seconds 2 }
if (Live) { Say 'another update started'; exit 0 }
if (-not (Test-Path -LiteralPath $file)) { Say 'nothing left to resume'; exit 0 }
$services = 'FoodBankPOS', 'FoodBankPOS-PostgreSQL'
function Hold($from, $to) {
  foreach ($s in @(Get-Service -Name $services -ErrorAction SilentlyContinue)) {
    if ($s.StartType -eq $from) { try { Set-Service -Name $s.Name -StartupType $to -ErrorAction Stop } catch { Say $_.Exception.Message } }
  }
}
function Release { Hold 'Disabled' 'Automatic'; Start-Service -Name 'FoodBankPOS-PostgreSQL' -ErrorAction SilentlyContinue }
$triesFile = Join-Path $dir '${TRIES}'
$tries = 0
try { $tries = [int](Get-Content -Raw -LiteralPath $triesFile -ErrorAction Stop) } catch { }
$tries++
[IO.File]::WriteAllText($triesFile, [string]$tries)
$j = $null
try { $j = Get-Content -Raw -Encoding UTF8 -LiteralPath $file -ErrorAction Stop | ConvertFrom-Json } catch { Say $_.Exception.Message }
if ($j -and -not ($j.phase -and $j.from -and $j.to -and $j.oldSetup -and $j.newSetup)) { Say 'broken journal'; $j = $null }
if (-not $j -or $tries -gt ${MAX_TRIES}) {
  Say 'giving up: starting what is installed'
  Release
  if (-not $j -or $j.appWasRunning) { Start-Service -Name 'FoodBankPOS' -ErrorAction SilentlyContinue }
  Unregister-ScheduledTask -TaskName '${RESUME_TASK}' -Confirm:$false -ErrorAction SilentlyContinue
  exit 1
}
$node = Join-Path $root 'node\\node.exe'
$cli = Join-Path $root 'app\\server\\dist\\cli.js'
function StopAll {
  for ($i = 0; $i -lt 60; $i++) {
    $left = @(Get-Service -Name $services -ErrorAction SilentlyContinue | Where-Object { $_.Status -ne 'Stopped' })
    if (-not $left.Count) { return }
    $left | Stop-Service -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
  }
  Say 'services did not stop'
}
function Setup($exe, $version) {
  StopAll
  $code = 'not started'
  try { $code = (Start-Process -FilePath $exe -ArgumentList ${INSTALLER_ARGS.map((a) => `'${a}'`).join(", ")} -Wait -PassThru -ErrorAction Stop).ExitCode } catch { Say $_.Exception.Message }
  Say ('setup ' + $version + ' exit ' + $code)
  $now = $null
  try { $now = (Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'app\\server\\package.json') | ConvertFrom-Json).version } catch { }
  return ($code -eq 0 -and $now -eq $version -and (Test-Path -LiteralPath $node) -and (Test-Path -LiteralPath $cli))
}
Hold 'Automatic' 'Disabled'
$ok = $false
if ($j.phase -eq 'install' -and $tries -lt ${REVERT_FROM}) { $ok = Setup $j.newSetup $j.to }
if (-not $ok) {
  $j.phase = 'revert'
  # Written to disk before the swap: a power cut here must not leave an empty journal.
  $tmp = $file + '.tmp'
  $bytes = (New-Object Text.UTF8Encoding $false).GetBytes(($j | ConvertTo-Json))
  $fs = [IO.File]::Create($tmp)
  $fs.Write($bytes, 0, $bytes.Length); $fs.Flush($true); $fs.Close()
  [IO.File]::Replace($tmp, $file, [NullString]::Value)
  $ok = Setup $j.oldSetup $j.from
}
Release
if (-not $ok) {
  # What is left may still run (the app itself refuses a database it does not fit).
  if ($j.appWasRunning) { Start-Service -Name 'FoodBankPOS' -ErrorAction SilentlyContinue }
  Say 'setup failed, will try again at the next start'
  exit 1
}
$runner = Join-Path $dir 'resume\\node-runner.exe'
New-Item -ItemType Directory -Force (Split-Path -Parent $runner) | Out-Null
Copy-Item -Force -LiteralPath $node -Destination $runner
$env:POS_RESUME_LOG = $log
& $runner $cli update --resume
Say ('resume exit ' + $LASTEXITCODE)
exit $LASTEXITCODE
`;

export const REGISTER_RESUME = `
$ErrorActionPreference = 'Stop'
$arg = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $env:POS_SCRIPT + '"'
$action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe') -Argument $arg
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2)
Register-ScheduledTask -TaskName $env:POS_TASK -Action $action -Principal $principal -Settings $settings -Trigger @((New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -AtLogOn)) -Force | Out-Null
`;

export const UNREGISTER_RESUME = `
if (Get-ScheduledTask -TaskName $env:POS_TASK -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $env:POS_TASK -Confirm:$false -ErrorAction Stop }
`;

/** 정전에도 남게 디스크까지 내려 쓴 뒤 바꿔 넣는다. */
function writeDurable(file: string, text: string) {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

/** dir: <설치 폴더>\\updates(관리자만 고칠 수 있는 곳). */
export function journalStore(run: Runner, dir: string): UpdateJournalStore {
  let registered = false;
  return {
    save: async (j) => {
      fs.mkdirSync(dir, { recursive: true });
      writeDurable(path.join(dir, SCRIPT), RESUME_SCRIPT);
      // 작업부터: 기록만 남고 작업이 없으면 PC가 꺼졌을 때 아무도 이어서 하지 않는다. 등록하지 못해도 되돌리는 중이라는 기록은 남긴다.
      let why: string | null = null;
      if (!registered) {
        const r = await powershell(run, REGISTER_RESUME, { POS_TASK: RESUME_TASK, POS_SCRIPT: path.join(dir, SCRIPT) });
        registered = r.code === 0;
        if (!registered) why = (r.stderr || r.stdout).trim().split(/\r?\n/)[0] || "작업을 등록하지 못했어요.";
      }
      writeDurable(path.join(dir, JOURNAL), `${JSON.stringify(j)}\n`);
      return why;
    },
    retry: () => fs.rmSync(path.join(dir, TRIES), { force: true }),
    clear: async () => {
      fs.rmSync(path.join(dir, TRIES), { force: true });
      if (!fs.existsSync(path.join(dir, JOURNAL))) return;
      // 기록부터 지운다: 작업이 남아도 기록이 없으면 아무것도 하지 않는다.
      fs.rmSync(path.join(dir, JOURNAL), { force: true });
      const r = await powershell(run, UNREGISTER_RESUME, { POS_TASK: RESUME_TASK });
      if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split(/\r?\n/)[0] || "작업을 지우지 못했어요.");
    },
  };
}

const VERSIONS = ["from", "to"] as const;
const PATHS = ["newSetup", "oldSetup", "backupFile"] as const;

/** 켤 때마다 이어서 해 보기를 그만뒀는지. */
function gaveUp(dir: string): boolean {
  try {
    return Number(fs.readFileSync(path.join(dir, TRIES), "utf8")) > MAX_TRIES;
  } catch {
    return false;
  }
}

/** 이어서 할 업데이트가 있으면 그 기록. 모양이 다르면 없는 것으로 본다. */
export function readJournal(dir: string): UpdateJournal | null {
  try {
    // PowerShell이 다시 썼을 수 있어 앞의 BOM은 뗀다.
    const r = JSON.parse(fs.readFileSync(path.join(dir, JOURNAL), "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>;
    if (r.phase !== "install" && r.phase !== "revert") return null;
    if (!VERSIONS.every((k) => typeof r[k] === "string" && parseVersion(r[k]))) return null;
    if (!PATHS.every((k) => typeof r[k] === "string" && r[k])) return null;
    if (typeof r.appWasRunning !== "boolean" || typeof r.startedAt !== "string" || Number.isNaN(Date.parse(r.startedAt))) return null;
    return r as unknown as UpdateJournal;
  } catch {
    return null;
  }
}

/**
 * 앱이 켜질 때, 끝나지 않은 채 남은 업데이트 기록을 닫는다(새 버전을 깔기 전이나 다 깐 뒤에 PC가 꺼진 것).
 * 업데이트가 아직 돌고 있거나(잠금) 이어서 할 것이 있으면 그대로 둔다.
 */
export async function settleInterrupted(db: Queryable, statusDir: string, installUpdates: string, current: string, now: Date): Promise<boolean> {
  const s = readStatus(statusDir);
  const left = readJournal(installUpdates);
  if (!s || s.state === "done" || updateLocked(statusDir) || (left && !gaveUp(installUpdates))) return false;
  const finishedAt = now.toISOString();
  // 되돌리다 그만뒀으면 새 버전이 켜졌어도 성공이 아니다.
  if (s.to === current && left?.phase !== "revert") {
    writeStatus(statusDir, { ...s, state: "done", finishedAt, ok: true });
    return true;
  }
  writeStatus(statusDir, {
    ...s,
    state: "done",
    finishedAt,
    ok: false,
    message: left ? "업데이트 도중에 PC가 꺼졌거나 작업이 끊겼고, 이어서 끝내지 못했어요. 앱은 켜졌으니 다시 업데이트하세요." : INTERRUPTED,
  });
  await notify(db, "update_failed", { from: s.from, to: s.to, at: finishedAt });
  return true;
}

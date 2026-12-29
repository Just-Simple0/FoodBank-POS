import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { parseEnv } from "node:util";

/**
 * 메인 PC 설치·운영 명령(pos setup·service·update)이 같이 쓰는 도구. 명령은 모두 인자 배열로 띄우고(셸을 거치지 않음),
 * 테스트에서는 Runner를 가짜로 바꿔 어떤 명령을 어떤 순서로 부르는지만 확인한다.
 */

export interface RunOptions {
  /** 출력을 이 창에 그대로 보여 준다(오래 걸리는 설치·업데이트). 이때 stdout·stderr는 비어 있다. */
  inherit?: boolean;
  /**
   * 출력을 모으되, 명령이 끝나면 바로 돌아온다. 그 명령이 띄우고 남긴 프로그램(pg_ctl start의 PostgreSQL, 설치 뒤 켜진 Tailscale 창)이
   * 출력 통로를 물려받아 쥐고 있으면 통로가 닫힐 때까지 기다리는 보통 방식은 끝나지 않는다.
   */
  capture?: boolean;
  /** 이보다 오래 걸리면 끊는다. */
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  /** 프로그램을 아예 띄우지 못했다(파일이 없음, 스마트 앱 컨트롤이나 백신이 막음 등). */
  notStarted?: boolean;
}

export type Runner = (cmd: string, args: string[], opts?: RunOptions) => Promise<RunResult>;

/** 설정 파일에서 읽은 비밀값. 이 명령이 띄우는 프로그램(PowerShell·pg_ctl·설치 파일 등)에는 물려주지 않는다. */
const SECRET_ENV = new Set(["database_url", "backup_password", "pos_backup_password", "pgpassword", "pos_setup_pin"]);

/** 비밀값을 뺀 환경 변수. */
export function childEnv(env: NodeJS.ProcessEnv = process.env, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const base = Object.fromEntries(Object.entries(env).filter(([k]) => !SECRET_ENV.has(k.toLowerCase())));
  return { ...base, ...extra };
}

/** 찾지 못한 프로그램은 코드 127. 비밀값은 물려주지 않는다. 띄우지 못해도 던지지 않는다. */
export const spawnRunner: Runner = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(cmd, args, {
        stdio: opts.inherit ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"],
        windowsHide: true,
        env: childEnv(opts.env ?? process.env),
        ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}),
      });
    } catch (err) {
      // Windows가 실행을 막은 것(정책, 깨진 파일)은 error 이벤트가 아니라 여기서 바로 던져진다.
      resolve({ code: 1, stdout: "", stderr: err instanceof Error ? err.message : String(err), notStarted: true });
      return;
    }
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d: Buffer) => {
      if (stdout.length < 100_000) stdout += d.toString("utf8");
    });
    child.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < 100_000) stderr += d.toString("utf8");
    });
    child.once("error", (err: NodeJS.ErrnoException) =>
      resolve({ code: err.code === "ENOENT" ? 127 : 1, stdout, stderr: stderr || err.message, notStarted: true }),
    );
    child.once("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    if (opts.capture && !opts.inherit) {
      child.once("exit", (code) => {
        // 남은 출력이 들어올 잠깐만 준다. 그 안에 통로가 닫히면 위의 close가 먼저 끝낸다.
        setTimeout(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          resolve({ code: code ?? 1, stdout, stderr });
        }, CAPTURE_GRACE_MS);
      });
    }
  });

const CAPTURE_GRACE_MS = 1000;

/** 창이 없는 프로세스(설치 마법사의 도우미)용. 창에 보여 줄 출력(inherit)을 모아 onOutput에 넘긴다. */
export function windowlessRunner(run: Runner, onOutput: (cmd: string, r: RunResult) => void): Runner {
  return async (cmd, args, opts = {}) => {
    if (!opts.inherit) return run(cmd, args, opts);
    const r = await run(cmd, args, { ...opts, inherit: false, capture: true });
    onOutput(cmd, r);
    return r;
  };
}

// ── 폴더 ─────────────────────────────────────────────

export interface Layout {
  dir: string;
  envFile: string;
  pgdata: string;
  logs: string;
  backups: string;
  service: string;
  /** 업데이트 설치 파일·업데이트 상태(status.json)·업데이트하는 동안 쓰는 Node 사본. */
  updates: string;
}

/**
 * 설정·데이터 폴더. 설치 폴더 밖이라 앱을 지우거나 다시 깔아도 남는다.
 * 기본은 %ProgramData%\FoodBankPOS, POS_DATA_DIR로 바꿀 수 있다(시험용).
 */
export function dataLayout(env: NodeJS.ProcessEnv = process.env): Layout {
  const custom = env.POS_DATA_DIR?.trim();
  const dir = custom ? path.resolve(custom) : path.win32.join(env.ProgramData?.trim() || "C:\\ProgramData", "FoodBankPOS");
  const join = custom ? path.join : path.win32.join;
  return {
    dir,
    envFile: join(dir, "pos.env"),
    pgdata: join(dir, "pgdata"),
    logs: join(dir, "logs"),
    backups: join(dir, "backups"),
    service: join(dir, "service"),
    updates: join(dir, "updates"),
  };
}

// ── 비밀값·설정 파일 ───────────────────────────────────

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** 영문·숫자만 쓴 무작위 문자열(주소·설정 파일·SQL 어디에 넣어도 따옴표가 필요 없게). */
export function generateSecret(length = 24): string {
  let out = "";
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      // 248 = 62 × 4. 그 이상은 버려 글자마다 같은 확률로.
      if (b < 248 && out.length < length) out += ALNUM[b % 62];
    }
  }
  return out;
}

export type EnvEntry = { comment: string } | { key: string; value: string };

/**
 * 설정 파일 내용을 만든다. 값은 따옴표 없이 쓰므로 줄바꿈·#·따옴표가 든 값은 받지 않고,
 * 다 만든 뒤 Node가 읽는 방식(util.parseEnv)으로 다시 읽어 그대로 돌아오는지 확인한다.
 */
export function renderEnvFile(entries: EnvEntry[]): string {
  const lines: string[] = [];
  const want: Record<string, string> = {};
  for (const e of entries) {
    if ("comment" in e) {
      lines.push(e.comment ? `# ${e.comment}` : "");
      continue;
    }
    if (!/^[A-Z][A-Z0-9_]*$/.test(e.key)) throw new Error(`설정 이름이 올바르지 않아요: ${e.key}`);
    if (/[\r\n#"'`]/.test(e.value) || e.value !== e.value.trim()) throw new Error(`${e.key} 값에 쓸 수 없는 글자가 있어요.`);
    lines.push(`${e.key}=${e.value}`);
    want[e.key] = e.value;
  }
  const text = `${lines.join("\r\n")}\r\n`;
  const back = parseEnv(text);
  for (const [k, v] of Object.entries(want)) {
    if (back[k] !== v) throw new Error(`${k} 값을 설정 파일에 그대로 쓸 수 없어요.`);
  }
  return text;
}

/**
 * 설정 파일의 한 줄만 바꾼다(없으면 끝에 더한다). 나머지 줄은 그대로 둔다.
 * 쓰다 만 파일이 남지 않게 같은 폴더에 새로 쓰고 바꿔 넣는다(권한은 폴더에서 물려받는다).
 */
export function setEnvValue(file: string, key: string, value: string): void {
  const line = renderEnvFile([{ key, value }]).trimEnd();
  const text = fs.readFileSync(file, "utf8");
  const before = parseEnv(text) as Record<string, string>;
  const mine = new RegExp(`^[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=`);
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => mine.test(l));
  // 같은 줄이 여럿이면 뒤의 것이 이기므로 첫 줄만 남긴다.
  const kept = lines.filter((l, i) => i === at || !mine.test(l)).map((l) => (mine.test(l) ? line : l));
  if (at < 0) {
    while (kept.length && !kept[kept.length - 1]!.trim()) kept.pop();
    kept.push(line, "");
  }
  const next = kept.join("\r\n");
  const after = parseEnv(next) as Record<string, string>;
  if (after[key] !== value || Object.keys(before).some((k) => k !== key && after[k] !== before[k])) throw new Error(`설정 파일의 ${key}를 바꾸지 못했어요.`);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, next, { flag: "wx", mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

export function readEnvFile(file: string): Record<string, string> {
  return parseEnv(fs.readFileSync(file, "utf8")) as Record<string, string>;
}

// ── Windows ─────────────────────────────────────────

const PS_ARGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"];

/** PowerShell 7 쪽 모듈 경로가 섞이면 Windows PowerShell이 모듈을 못 읽으므로 뺀다. 비밀값도 뺀다. */
function psEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const base = Object.fromEntries(Object.entries(childEnv()).filter(([k]) => k.toLowerCase() !== "psmodulepath"));
  return { ...base, ...extra };
}

/**
 * 출력을 UTF-8로. Windows PowerShell 5.1은 파이프에 콘솔 코드 페이지(한국어 Windows는 CP949)로 쓰므로,
 * 이것이 없으면 한글 사용자 이름이 든 경로(C:\Users\홍길동\…)가 깨진다.
 */
export const PS_UTF8 = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ";

/** 고정된 스크립트만 넘기고, 바뀌는 값(경로·서비스 이름)은 환경 변수로 넘긴다. */
export function powershell(run: Runner, script: string, vars: Record<string, string> = {}, opts: RunOptions = {}) {
  return run("powershell.exe", [...PS_ARGS, PS_UTF8 + script], { ...opts, env: psEnv(vars) });
}

/** 관리자 권한 PowerShell에서 실행했는지. */
export async function isElevated(run: Runner): Promise<boolean> {
  const r = await powershell(
    run,
    "([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
  );
  return r.code === 0 && r.stdout.trim() === "True";
}

/**
 * 설정·데이터 폴더를 SYSTEM, Administrators(와 POS_INCLUDE_ME=1이면 지금 사용자)만 쓰게 막는다. 물려받은 권한(Users 읽기 등)은 끊는다.
 * 지금 사용자를 넣는 까닭: initdb·pg_ctl은 관리자 권한을 뺀 토큰으로 돌기 때문에 Administrators만으로는 데이터 폴더에 못 쓴다.
 * 그래서 pos setup 동안만 넣고, 끝나면 빼고 다시 건다(관리자 권한 없이 돈 프로그램이 pos.env의 암호를 읽지 못하게).
 * 안의 파일(pos.env, pgdata 등)은 이 권한을 물려받는다. 다 쓴 뒤 다시 읽어 확인한다.
 * 주인은 권한을 언제든 다시 열 수 있으므로, 안의 것까지 주인을 Administrators로 바꾸고 따로 걸려 있던 권한을 물려받는 것으로 되돌린다.
 * 도는 PostgreSQL이 그사이 파일을 만들고 지우면 하나가 실패할 수 있어 몇 번 다시 한다.
 */
export const PROTECT_DIR = `
$ErrorActionPreference = 'Stop'
$p = $env:POS_TARGET
function Each($what, [string[]]$a) {
  for ($i = 0; $i -lt 5; $i++) {
    & icacls.exe @a /T /C /Q | Out-Null
    if ($LASTEXITCODE -eq 0) { return }
    Start-Sleep -Milliseconds 500
  }
  throw ($what + ' failed')
}
Each 'setowner' @($p, '/setowner', '*S-1-5-32-544')
$allow = @(
  [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'),
  [System.Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
)
if ($env:POS_INCLUDE_ME -eq '1') { $allow += [System.Security.Principal.WindowsIdentity]::GetCurrent().User }
$acl = [System.Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true, $false)
foreach ($sid in $allow) {
  $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
}
[System.IO.Directory]::SetAccessControl($p, $acl)
if ([System.IO.Directory]::GetFileSystemEntries($p).Length) { Each 'reset' @((Join-Path $p '*'), '/reset') }
$check = [System.IO.Directory]::GetAccessControl($p, [System.Security.AccessControl.AccessControlSections]'Access, Owner')
if (-not $check.AreAccessRulesProtected) { throw 'inheritance still on' }
if ($check.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne 'S-1-5-32-544') { throw 'owner not changed' }
foreach ($r in @($check.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))) {
  if ($r.AccessControlType -ne 'Allow' -or -not ($allow -contains $r.IdentityReference)) { throw ('unexpected rule ' + $r.IdentityReference.Value) }
}
`;

/**
 * 설정·데이터 폴더와 설정 파일이 관리자가 만든 것인지 본다. ProgramData에는 표준 사용자도 폴더를 만들 수 있어, 설치하기 전에 만들어 둔 것이면
 * 그 안의 설정 파일이나 실행 파일을 믿을 수 없다. 다른 곳을 가리키는 폴더(연결)도 받지 않는다. 안을 훑기 전에 본다.
 */
const CHECK_OWNER = `
$ErrorActionPreference = 'Stop'
$ok = @('S-1-5-18', 'S-1-5-32-544')
if ($env:POS_INCLUDE_ME -eq '1') { $ok += [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
foreach ($f in $env:POS_TARGET, $env:POS_FILE) {
  $item = Get-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue
  if (-not $item) { continue }
  if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { 'foreign'; exit }
  $sec = $item.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Owner)
  if ($ok -notcontains $sec.GetOwner([System.Security.Principal.SecurityIdentifier]).Value) { 'foreign'; exit }
}
'ok'
`;

/**
 * 설정·데이터 폴더를 써도 되는지. 안 되면 까닭과 할 일, 되거나 아직 없으면 null.
 * mine: 이미 쓰던 PC(서비스 등록, 다시 설치). 예전 버전으로 깔 때 이 관리자 계정이 주인으로 남았을 수 있어 본인도 받는다.
 */
export async function dataDirProblem(run: Runner, L: Layout, o: { mine?: boolean } = {}): Promise<string | null> {
  if (!fs.existsSync(L.dir)) return null;
  const r = await powershell(run, CHECK_OWNER, { POS_TARGET: L.dir, POS_FILE: L.envFile, ...(o.mine ? { POS_INCLUDE_ME: "1" } : {}) });
  if (r.code !== 0) return `${L.dir} 폴더의 주인을 확인하지 못해 멈췄어요: ${r.stderr.trim().split(/\r?\n/)[0] ?? ""}`;
  if (r.stdout.trim() !== "foreign") return null;
  return `${L.dir} 폴더를 관리자가 아닌 계정이 만들어 두어 쓰지 않고 멈췄어요. 폴더의 이름을 바꾼 뒤 다시 하세요. 이 PC에서 전에 FoodBank POS를 썼다면 바꾸지 말고 개발자에게 알려 주세요.`;
}

/** Get-Service의 상태(Running, Stopped, …). 없는 서비스는 Missing. 표시 언어와 상관없이 영어 이름으로 나온다. */
export async function serviceState(run: Runner, name: string): Promise<string> {
  const r = await powershell(
    run,
    "$s = Get-Service -Name $env:POS_SERVICE -ErrorAction SilentlyContinue; if ($s) { $s.Status.ToString() } else { 'Missing' }",
    { POS_SERVICE: name },
  );
  if (r.code !== 0) throw new Error(`서비스 상태를 읽지 못했어요(${name}): ${r.stderr.trim()}`);
  return r.stdout.trim() || "Missing";
}

/** 예전 버전이 만들던 Windows 방화벽 규칙의 이름. 이제는 밖에서 바로 들어오는 포트가 없어 만들지 않고, 남아 있으면 지운다. */
export const FIREWALL_RULE = "FoodBankPOS-HTTPS";

/**
 * 예전 방화벽 규칙을 이름으로 찾아 지운다(설치, 업데이트, 지우기 때).
 * removed: 있어서 지움, none: 원래 없음, failed: 지우지 못함.
 */
export async function removeFirewallRule(run: Runner): Promise<"removed" | "none" | "failed"> {
  const r = await powershell(
    run,
    `$rule = Get-NetFirewallRule -Name $env:POS_RULE -ErrorAction SilentlyContinue
if ($rule) { $rule | Remove-NetFirewallRule -ErrorAction Stop; 'removed' } else { 'none' }`,
    { POS_RULE: FIREWALL_RULE },
  );
  if (r.code !== 0) return "failed";
  return r.stdout.trim() === "removed" ? "removed" : "none";
}

/** 서비스를 시작하고 Running이 될 때까지 기다린다(Start-Service가 기다림). 이미 돌고 있으면 그대로. */
export async function startService(run: Runner, name: string): Promise<boolean> {
  const r = await powershell(run, "Start-Service -Name $env:POS_SERVICE -ErrorAction Stop", { POS_SERVICE: name });
  return r.code === 0;
}

/** 서비스를 멈추고 Stopped가 될 때까지 기다린다. 없거나 이미 멈췄으면 그대로 성공. */
export async function stopService(run: Runner, name: string): Promise<boolean> {
  const r = await powershell(
    run,
    "$s = Get-Service -Name $env:POS_SERVICE -ErrorAction SilentlyContinue; if ($s -and $s.Status -ne 'Stopped') { Stop-Service -Name $env:POS_SERVICE -ErrorAction Stop }",
    { POS_SERVICE: name },
  );
  return r.code === 0;
}

// ── 설치 폴더 ─────────────────────────────────────────
// 두 서비스는 SYSTEM으로 돈다. 그래서 서비스가 실행하는 프로그램(PostgreSQL, Node, pos, WinSW)은
// 관리자만 고칠 수 있는 .exe 설치 폴더(%ProgramFiles%\FoodBankPOS)에 있다. 설정·데이터는 %ProgramData%\FoodBankPOS.

/** .exe 설치 폴더 맨 위에 설치 파일이 두는 표시. {"kind":"exe"} */
export const LAYOUT_MARKER = "install-layout.json";

export interface InstallPaths {
  /** 관리자만 고칠 수 있게 막는 설치 폴더. */
  root: string;
  pgBin: string;
  node: string;
  cli: string;
  winswDir: string;
  /** 앱 폴더(server\package.json이 있는 곳). 버전을 여기서 읽는다. */
  appDir: string;
  /**
   * 받은 업데이트 설치 파일과 업데이트하는 동안 쓰는 Node 사본을 두는 곳(<설치 폴더>\updates).
   * 관리자 권한으로 실행할 파일이라 관리자만 고칠 수 있는 설치 폴더 안에 둔다.
   */
  updates: string;
}

/** .exe 설치 폴더의 경로들. <root>\app\server\dist\cli.js, <root>\node, <root>\pgsql, <root>\winsw */
export function exeInstall(root: string): InstallPaths {
  const join = /^[A-Za-z]:[\\/]|^\\\\/.test(root) ? path.win32.join : path.join;
  return {
    root,
    pgBin: join(root, "pgsql", "bin"),
    node: join(root, "node", "node.exe"),
    cli: join(root, "app", "server", "dist", "cli.js"),
    winswDir: join(root, "winsw"),
    appDir: join(root, "app"),
    updates: join(root, "updates"),
  };
}

/**
 * 지금 도는 cli.js가 .exe 설치 폴더 안(<root>\app\server\dist\cli.js, <root>에 표시 파일)이면 그 설치 폴더, 아니면 null.
 * null이면 개발 PC 등 설치 파일로 깔지 않은 곳이라 pos setup·service·update를 하지 않는다.
 */
export function installPaths(cliFile: string): InstallPaths | null {
  const root = path.resolve(path.dirname(cliFile), "..", "..", "..");
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(root, LAYOUT_MARKER), "utf8")) as { kind?: unknown };
    if (marker.kind === "exe" && path.resolve(cliFile) === path.resolve(root, "app", "server", "dist", "cli.js")) return exeInstall(root);
  } catch {
    // 표시 파일이 없으면 설치 파일로 깐 곳이 아니다.
  }
  return null;
}

/** 설치 파일로 깐 메인 PC가 아니라서 pos setup·service·update를 하지 않을 때의 안내. */
export function notInstalledMessage(cmd: string): string {
  return `${cmd}은(는) FoodBank POS 설치 파일(.exe)로 깐 메인 PC에서 써요. GitHub Releases에서 FoodBankPOS-Setup-<버전>.exe를 받아 실행하세요(docs/install.md).`;
}

export type AppName = "postgresql" | "node" | "pos";

/** 설치에 없는 프로그램 이름들(각 프로그램의 대표 파일로 확인). */
export function missingApps(p: InstallPaths, apps: AppName[]): AppName[] {
  const file: Record<AppName, string> = {
    postgresql: path.join(p.pgBin, "pg_ctl.exe"),
    node: p.node,
    pos: p.cli,
  };
  return apps.filter((a) => !fs.existsSync(file[a]));
}

export function missingMessage(p: InstallPaths, missing: string[]): string {
  return `설치 폴더(${p.root})에서 ${missing.join(", ")}를 찾지 못했어요. FoodBank POS 설치 파일을 다시 받아 실행하세요.`;
}

/**
 * 설치 폴더를 SYSTEM·Administrators만 고치고 Users는 읽고 실행만 하게 막는다.
 * 보통 사용자가 새 파일을 만들 수 있으면(DLL을 끼워 넣는 등) SYSTEM 서비스가 그 파일을 실행할 수 있어 그대로 두면 안 된다.
 * 안의 모든 파일·폴더는 주인을 Administrators로 바꾸고 이 권한을 물려받게 되돌린다. 이후 새로 까는 버전도 물려받는다.
 */
const LOCK_INSTALL = `
$ErrorActionPreference = 'Stop'
$p = $env:POS_TARGET
$sys = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$adm = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
$usr = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-32-545')
& icacls.exe $p /setowner '*S-1-5-32-544' /T /C /Q | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'setowner failed' }
$acl = [System.Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sys, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($adm, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($usr, 'ReadAndExecute', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
[System.IO.Directory]::SetAccessControl($p, $acl)
& icacls.exe (Join-Path $p '*') /reset /T /C /Q | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'reset failed' }
$check = [System.IO.Directory]::GetAccessControl($p, [System.Security.AccessControl.AccessControlSections]::Access)
if (-not $check.AreAccessRulesProtected) { throw 'inheritance still on' }
foreach ($r in @($check.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))) {
  $write = ($r.FileSystemRights -band [System.Security.AccessControl.FileSystemRights]::Write) -ne 0 -or ($r.FileSystemRights -band [System.Security.AccessControl.FileSystemRights]::Delete) -ne 0
  if ($r.AccessControlType -eq 'Allow' -and $write -and -not ($r.IdentityReference -eq $sys -or $r.IdentityReference -eq $adm)) { throw ('unexpected rule ' + $r.IdentityReference.Value) }
}
`;

/** 설치 폴더를 막는다. 실패하면 false. */
export async function lockInstall(run: Runner, p: InstallPaths): Promise<boolean> {
  const r = await powershell(run, LOCK_INSTALL, { POS_TARGET: p.root });
  return r.code === 0;
}

export function exe(platform: NodeJS.Platform, name: string) {
  return platform === "win32" ? `${name}.exe` : name;
}

/** 그 주소(기본 127.0.0.1)의 포트를 누가 듣고 있는지. */
export function portInUse(port: number, host = "127.0.0.1"): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    const done = (v: boolean) => {
      s.destroy();
      resolve(v);
    };
    s.setTimeout(1000, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

/** URL에 넣는 호스트 모양(IPv6는 대괄호로 감싼다). */
export function urlHost(host: string): string {
  const h = host.trim().replace(/^\[(.*)\]$/, "$1");
  return net.isIPv6(h) ? `[${h}]` : h;
}

/** 앱이 듣고 있을 수 있는 상태 확인 주소: 설정한 HOST와 루프백 IPv4·IPv6. */
export function appHosts(host: string): string[] {
  return [...new Set([host.trim().replace(/^\[(.*)\]$/, "$1"), "127.0.0.1", "::1"].filter(Boolean))];
}

/** 그 주소들 중 하나라도 그 포트를 듣고 있는지. */
export async function listeningOnAny(port: number, hosts: string[], probe: (port: number, host: string) => Promise<boolean> = portInUse): Promise<boolean> {
  for (const host of hosts) if (await probe(port, host)) return true;
  return false;
}

/** /api/health가 응답할 때까지 기다린다. 앱이 HOST에 바인딩하므로 그 주소로 묻는다. */
export async function waitForHealth(port: number, timeoutMs = 60_000, fetchImpl: typeof fetch = fetch, host = "127.0.0.1"): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const r = await fetchImpl(`http://${urlHost(host)}:${port}/api/health`, { signal: AbortSignal.timeout(3000) });
      if (r.ok) return true;
    } catch {
      // 아직 안 떴음
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

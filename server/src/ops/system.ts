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
  env?: NodeJS.ProcessEnv;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type Runner = (cmd: string, args: string[], opts?: RunOptions) => Promise<RunResult>;

/** 설정 파일에서 읽은 비밀값. 이 명령이 띄우는 프로그램(PowerShell·Scoop·git·pg_ctl 등)에는 물려주지 않는다. */
const SECRET_ENV = new Set(["database_url", "backup_password", "pos_backup_password", "pgpassword"]);

/** 비밀값을 뺀 환경 변수. */
export function childEnv(env: NodeJS.ProcessEnv = process.env, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const base = Object.fromEntries(Object.entries(env).filter(([k]) => !SECRET_ENV.has(k.toLowerCase())));
  return { ...base, ...extra };
}

/** 찾지 못한 프로그램은 코드 127. 비밀값은 물려주지 않는다. */
export const spawnRunner: Runner = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    const child = spawn(cmd, args, {
      stdio: opts.inherit ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: childEnv(opts.env ?? process.env),
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d: Buffer) => {
      if (stdout.length < 100_000) stdout += d.toString("utf8");
    });
    child.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < 100_000) stderr += d.toString("utf8");
    });
    child.once("error", (err: NodeJS.ErrnoException) =>
      resolve({ code: err.code === "ENOENT" ? 127 : 1, stdout, stderr: stderr || err.message }),
    );
    child.once("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });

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
 * 설정·데이터 폴더. Scoop 폴더 밖이라 앱을 지우거나 다시 깔아도 남는다.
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
 * 이것이 없으면 한글 사용자 이름이 든 경로(C:\Users\홍길동\scoop…)가 깨진다.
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
 */
export const PROTECT_DIR = `
$ErrorActionPreference = 'Stop'
$p = $env:POS_TARGET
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
$check = [System.IO.Directory]::GetAccessControl($p, [System.Security.AccessControl.AccessControlSections]::Access)
if (-not $check.AreAccessRulesProtected) { throw 'inheritance still on' }
foreach ($r in @($check.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))) {
  if ($r.AccessControlType -ne 'Allow' -or -not ($allow -contains $r.IdentityReference)) { throw ('unexpected rule ' + $r.IdentityReference.Value) }
}
`;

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

/** direct 방식 앱이 tailnet 주소에 여는 HTTPS 포트를 Windows 방화벽에서 여는 규칙 이름. */
export const FIREWALL_RULE = "FoodBankPOS-HTTPS";

/**
 * Windows 방화벽은 서비스가 여는 포트를 묻지 않고 막는다. HTTPS_PORT로 Tailscale 주소(100.64.0.0/10)에서
 * 오는 연결만 받게 규칙을 새로 쓴다(같은 이름이 있으면 지우고 다시). 사무실 LAN이나 인터넷 쪽은 열지 않는다.
 * 프로그램 경로로 묶지 않는다: Scoop의 current는 연결 폴더라 방화벽이 보는 실제 경로와 다를 수 있다.
 */
export async function allowTailnetHttps(run: Runner, port: number): Promise<boolean> {
  const r = await powershell(
    run,
    `$ErrorActionPreference = 'Stop'
Get-NetFirewallRule -Name $env:POS_RULE -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -Name $env:POS_RULE -DisplayName 'FoodBank POS (Tailscale HTTPS)' -Direction Inbound -Action Allow -Protocol TCP -LocalPort ([int]$env:POS_PORT) -RemoteAddress '100.64.0.0/10' -Profile Any | Out-Null`,
    { POS_RULE: FIREWALL_RULE, POS_PORT: String(port) },
  );
  return r.code === 0;
}

/**
 * 앱이 만든 방화벽 규칙을 지운다. 지금 설정이 direct가 아니어도 지운다(HTTPS로 바꿨다가 되돌린 경우 등).
 * removed: 있어서 지움, none: 원래 없음, failed: 지우지 못함.
 */
export async function removeTailnetHttps(run: Runner): Promise<"removed" | "none" | "failed"> {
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

/** scoop 명령. PowerShell에서 부른다(Scoop의 심은 .cmd·.ps1이라 Node가 바로 띄울 수 없음). 인자는 정해진 글자만. */
export function scoop(run: Runner, args: string[], opts: RunOptions = {}) {
  for (const a of args) if (!/^[A-Za-z0-9@._/-]+$/.test(a)) throw new Error(`scoop에 넘길 수 없는 인자: ${a}`);
  return powershell(run, `scoop ${args.join(" ")}`, {}, opts);
}

// ── Scoop 전체 설치(관리자 전용) ─────────────────────────
// 두 서비스는 SYSTEM으로 돈다. 그래서 서비스가 실행하는 프로그램(PostgreSQL, Node, pos, WinSW)은
// 관리자만 고칠 수 있는 곳에 있어야 한다. 사용자 Scoop 폴더(%USERPROFILE%\scoop)는 그 계정의 보통 권한
// 프로그램도 고칠 수 있으므로 쓰지 않고, 전체 설치(scoop install -g, %ProgramData%\scoop)만 쓴다.

/** Scoop 전체 설치 폴더. SCOOP_GLOBAL이 있으면 그 값. */
export function globalScoopRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.SCOOP_GLOBAL?.trim() || path.join(env.ProgramData?.trim() || "C:\\ProgramData", "scoop");
}

/** 전체 설치한 앱의 current 폴더. */
export function globalApp(env: NodeJS.ProcessEnv, app: string): string {
  return path.join(globalScoopRoot(env), "apps", app, "current");
}

/** 전체 설치에서 서비스가 쓰는 실행 파일들. */
export function globalPaths(env: NodeJS.ProcessEnv) {
  return {
    root: globalScoopRoot(env),
    pgBin: path.join(globalApp(env, "postgresql"), "bin"),
    node: path.join(globalApp(env, "nodejs-lts"), "node.exe"),
    cli: path.join(globalApp(env, "pos"), "server", "dist", "cli.js"),
    winswDir: globalApp(env, "winsw"),
  };
}

// ── 설치 방식 ─────────────────────────────────────────
// 1트랙(Scoop 전체 설치)과 2트랙(.exe 설치 파일, %ProgramFiles%\FoodBankPOS)은 프로그램 위치만 다르다.
// 설정·데이터(%ProgramData%\FoodBankPOS)는 같다. 어느 쪽인지는 지금 도는 cli.js의 위치로 정한다.

/** .exe 설치 폴더 맨 위에 설치 파일이 두는 표시. {"kind":"exe"} */
export const LAYOUT_MARKER = "install-layout.json";

export type InstallKind = "scoop" | "exe";

export interface InstallPaths {
  kind: InstallKind;
  /** 관리자만 고칠 수 있게 막는 폴더(Scoop 전체 설치 폴더 또는 .exe 설치 폴더). */
  root: string;
  pgBin: string;
  node: string;
  cli: string;
  winswDir: string;
  /** 앱 폴더(server\package.json이 있는 곳). 버전을 여기서 읽는다. */
  appDir: string;
  /**
   * .exe 설치: 받은 업데이트 설치 파일과 업데이트하는 동안 쓰는 Node 사본을 두는 곳(<설치 폴더>\updates).
   * 관리자 권한으로 실행할 파일이라 관리자만 고칠 수 있는 설치 폴더 안에 둔다. Scoop 설치는 쓰지 않는다.
   */
  updates: string;
}

export function scoopInstall(env: NodeJS.ProcessEnv): InstallPaths {
  const g = globalPaths(env);
  return { kind: "scoop", ...g, appDir: globalApp(env, "pos"), updates: path.join(g.root, "pos-updates") };
}

/** .exe 설치 폴더의 경로들. <root>\app\server\dist\cli.js, <root>\node, <root>\pgsql, <root>\winsw */
export function exeInstall(root: string): InstallPaths {
  const join = /^[A-Za-z]:[\\/]|^\\\\/.test(root) ? path.win32.join : path.join;
  return {
    kind: "exe",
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
 * 지금 도는 cli.js가 .exe 설치 폴더 안(<root>\app\server\dist\cli.js, <root>에 표시 파일)이면 .exe 설치, 아니면 Scoop 전체 설치.
 * 표시 파일이 없거나 읽을 수 없으면 Scoop으로 본다(9단계와 같게).
 */
export function installPaths(env: NodeJS.ProcessEnv, cliFile: string): InstallPaths {
  const root = path.resolve(path.dirname(cliFile), "..", "..", "..");
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(root, LAYOUT_MARKER), "utf8")) as { kind?: unknown };
    if (marker.kind === "exe" && path.resolve(cliFile) === path.resolve(root, "app", "server", "dist", "cli.js")) return exeInstall(root);
  } catch {
    // 표시 파일이 없으면 Scoop
  }
  return scoopInstall(env);
}

export type AppName = "postgresql" | "nodejs-lts" | "pos";

/** 설치에 없는 프로그램 이름들(각 프로그램의 대표 파일로 확인). */
export function missingApps(p: InstallPaths, apps: AppName[]): AppName[] {
  const file: Record<AppName, string> = {
    postgresql: path.join(p.pgBin, "pg_ctl.exe"),
    "nodejs-lts": p.node,
    pos: p.cli,
  };
  return apps.filter((a) => !fs.existsSync(file[a]));
}

export function missingMessage(p: InstallPaths, missing: string[]): string {
  if (p.kind === "exe") {
    return `설치 폴더(${p.root})에서 ${missing.join(", ")}를 찾지 못했어요. FoodBank POS 설치 파일을 다시 받아 실행하세요.`;
  }
  return (
    `Scoop 전체 설치(${p.root})에서 ${missing.join(", ")}를 찾지 못했어요. ` +
    "서비스가 SYSTEM으로 돌아서, 관리자만 고칠 수 있는 전체 설치의 프로그램만 써요. " +
    "관리자 권한 PowerShell에서 scoop install -g foodbank-pos/pos 로 까세요."
  );
}

/** 전체 설치에 없는 앱 이름들(9단계 이름. Scoop 전체 설치만 본다). */
export function missingGlobalApps(env: NodeJS.ProcessEnv, apps: AppName[]): AppName[] {
  return missingApps(scoopInstall(env), apps);
}

export function missingGlobalMessage(env: NodeJS.ProcessEnv, missing: string[]): string {
  return missingMessage(scoopInstall(env), missing);
}

/**
 * 설치 폴더(Scoop 전체 설치 폴더 또는 .exe 설치 폴더)를 SYSTEM·Administrators만 고치고 Users는 읽고 실행만 하게 막는다.
 * %ProgramData% 아래는 기본으로 보통 사용자도 새 파일을 만들 수 있어(DLL을 끼워 넣는 등) 그대로 두면 안 된다.
 * 안의 모든 파일·폴더는 주인을 Administrators로 바꾸고 이 권한을 물려받게 되돌린다. 이후 새로 까는 버전도 물려받는다.
 */
export const LOCK_SCOOP = `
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
  const r = await powershell(run, LOCK_SCOOP, { POS_TARGET: p.root });
  return r.code === 0;
}

/** Scoop 전체 설치 폴더를 막는다. 실패하면 false. */
export async function lockGlobalScoop(run: Runner, env: NodeJS.ProcessEnv): Promise<boolean> {
  return lockInstall(run, scoopInstall(env));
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

/** 앱이 듣고 있을 수 있는 주소: 설정한 HOST(direct면 tailnet IP)와 루프백 IPv4·IPv6. */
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

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { parseEnv } from "node:util";

/**
 * 서버 PC 설치·운영 명령(pos setup·service·update)이 같이 쓰는 도구. 명령은 모두 인자 배열로 띄우고(셸을 거치지 않음),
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
  };
}

/** Scoop을 깐 폴더들(사용자·전체). SCOOP·SCOOP_GLOBAL이 있으면 그 값. */
export function scoopRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots = [env.SCOOP?.trim() || (env.USERPROFILE ? path.win32.join(env.USERPROFILE, "scoop") : ""), env.SCOOP_GLOBAL?.trim() || path.win32.join(env.ProgramData?.trim() || "C:\\ProgramData", "scoop")];
  return roots.filter(Boolean);
}

/**
 * Scoop 앱의 버전 폴더 경로를 current 경로로 바꾼다(<scoop>\apps\nodejs-lts\26.15.0\node.exe → <scoop>\apps\nodejs-lts\current\node.exe).
 * 서비스에 적은 경로가 `scoop update`·`scoop cleanup` 뒤에도 맞도록. Scoop 폴더 바로 아래 apps가 아니면 그대로.
 */
export function stablePath(p: string, roots: string[] = scoopRoots()): string {
  for (const root of roots) {
    const prefix = `${path.win32.normalize(root).replace(/[\\/]+$/, "")}\\apps\\`;
    if (!p.toLowerCase().startsWith(prefix.toLowerCase())) continue;
    const rest = p.slice(prefix.length).split(/[\\/]/);
    if (rest.length >= 3 && rest[1]!.toLowerCase() !== "current") rest[1] = "current";
    return prefix + rest.join("\\");
  }
  return p;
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

/** `scoop prefix <앱>`: 그 앱의 current 폴더. 없으면 null. */
export async function scoopPrefix(run: Runner, app: string): Promise<string | null> {
  const r = await scoop(run, ["prefix", app]);
  const out = r.stdout.trim().split(/\r?\n/).pop()?.trim() ?? "";
  return r.code === 0 && out && path.win32.isAbsolute(out) ? out : null;
}

/**
 * PostgreSQL 실행 파일 폴더. PATH에서 pg_ctl.exe를 찾는다(Scoop의 postgresql이 current\bin을 PATH에 올린다).
 * pg_config의 출력은 ANSI 코드 페이지라 한글 경로가 깨질 수 있어, PowerShell(UTF-8 출력)로 찾는다.
 */
export async function pgBinDir(run: Runner): Promise<string | null> {
  const r = await powershell(run, "$c = Get-Command pg_ctl.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1; Split-Path -Parent $c.Source");
  const out = r.stdout.trim().split(/\r?\n/).pop()?.trim() ?? "";
  return r.code === 0 && out && path.win32.isAbsolute(out) ? stablePath(out) : null;
}

/** Scoop의 nodejs-lts에 든 node.exe(current 경로). 없으면 null. 서비스와 업데이트는 PATH의 다른 Node가 아니라 이것을 쓴다. */
export async function scoopNode(run: Runner): Promise<string | null> {
  const prefix = await scoopPrefix(run, "nodejs-lts");
  if (!prefix) return null;
  const node = path.join(stablePath(prefix), "node.exe");
  return fs.existsSync(node) ? node : null;
}

export function exe(platform: NodeJS.Platform, name: string) {
  return platform === "win32" ? `${name}.exe` : name;
}

/** 127.0.0.1의 그 포트를 누가 듣고 있는지. */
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

/** /api/health가 응답할 때까지 기다린다. */
export async function waitForHealth(port: number, timeoutMs = 60_000, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const r = await fetchImpl(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(3000) });
      if (r.ok) return true;
    } catch {
      // 아직 안 떴음
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

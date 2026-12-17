import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { STALE_MS } from "./update-status.js";

/**
 * 업데이트 잠금(%ProgramData%\FoodBankPOS\updates\update.lock). 관리직 화면과 터미널의 pos update가 같이 쓴다.
 * - 화면에서 누르면 앱이 owner "screen"으로 잡고 업데이트 작업을 띄운다. 작업(pos update --from-screen)이 그 잠금을 넘겨받는다.
 * - 터미널의 pos update는 owner "cli"로 잡는다. 누가 잡고 있으면 아무것도 받거나 바꾸지 않고 그만둔다.
 * 파일 만들기(wx)가 한 번에 하나만 성공하므로, 두 프로세스가 같은 때 시작해도 하나만 진행한다.
 * 잠금 파일을 지우거나 바꾸는 일(버려진 잠금 회수, 화면 잠금 넘겨받기, 놓기)은 짧은 보호 표시(update.lock.guard) 안에서
 * 다시 확인한 뒤에만 한다. 그래서 두 프로세스가 같은 버려진 잠금을 동시에 회수해도, 한쪽이 새로 잡은 잠금을 다른 쪽이 지우지 않는다.
 * 터미널 잠금과 보호 표시는 시간이 지났다고 빼앗지 않는다. 잡은 프로세스가 끝났거나(Windows는 그 번호가 pos의 node인지까지 본다)
 * PC가 다시 시작된 뒤일 때만 버려진 것으로 본다. 화면 잠금은 넘겨받기 전까지만 있으므로 시각으로 본다(작업 실행 제한 2시간).
 * 프로세스 번호·시각만 담는다(경로·비밀값 없음).
 */

export const LOCK_FILE = "update.lock";
export const GUARD_FILE = "update.lock.guard";
/** 읽을 수 없는 보호 표시(쓰다 만 것)를 버려진 것으로 보기까지. 읽히는 표시는 잡은 프로세스가 끝났을 때만 치운다. */
const GUARD_UNREADABLE_MS = 10_000;
const GUARD_TRIES = 25;
const GUARD_WAIT_MS = 20;
/** 반쯤 쓴 잠금 파일을 버려진 것으로 보기까지(쓰는 중인 다른 프로세스를 기다린다). */
const UNREADABLE_GRACE_MS = 60_000;

export type LockOwner = "screen" | "cli";

export interface LockInfo {
  owner: LockOwner;
  pid: number;
  startedAt: string;
  /** 잡을 때의 부팅 번호. 다시 시작한 뒤에는 같은 번호의 다른 프로세스를 잡은 쪽으로 착각하지 않는다. */
  boot?: string;
}

export type LockResult = { ok: true; release: () => void } | { ok: false; holder: LockInfo | null };

export interface LockEnv {
  now: () => Date;
  pid: number;
  /** 그 프로세스가 살아 있는지. */
  alive: (pid: number) => boolean;
  /** 이 PC의 부팅 번호(부팅마다 바뀌고 시계를 고쳐도 그대로). 모르면 undefined이고, 그러면 다시 시작했는지는 보지 않는다. */
  boot?: () => string | undefined;
}

export const lockPath = (updatesDir: string) => path.join(updatesDir, LOCK_FILE);

/** pos가 업데이트를 돌리는 실행 파일(설치 폴더의 node.exe, 화면 작업용 사본 node-runner.exe). */
const POS_IMAGES = new Set(["node.exe", "node-runner.exe"]);

/**
 * tasklist /FO CSV /NH 출력에서 그 프로세스가 pos의 node인지. 출력이 없거나 이상하면 null(모름).
 * 예: "node.exe","4242","Services","0","45,120 K"
 */
export function tasklistIsPos(output: string): boolean | null {
  const line = output.split(/\r?\n/).find((l) => l.startsWith('"'));
  if (!line) return output.includes("INFO:") ? false : null;
  const image = /^"([^"]+)"/.exec(line)?.[1];
  return image ? POS_IMAGES.has(image.toLowerCase()) : null;
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (e) {
    // 권한이 없어 신호를 못 보낸 것은 살아 있는 것.
    if ((e as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  if (process.platform !== "win32") return true;
  // Windows는 끝난 프로세스의 번호를 금방 다시 쓴다. 그 번호가 pos의 node가 아니면 잡은 쪽은 끝난 것.
  try {
    const out = execFileSync("tasklist.exe", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true, timeout: 10_000 });
    return tasklistIsPos(out) ?? true;
  } catch {
    return true; // 확인하지 못하면 살아 있는 것으로 둔다(남의 업데이트를 빼앗지 않게).
  }
}

/** reg query 출력에서 BootId 값(REG_DWORD 0x…). 없으면 undefined. */
export function parseBootId(output: string): string | undefined {
  const m = /\bBootId\s+REG_DWORD\s+(0x[0-9a-f]+)/i.exec(output);
  return m ? `win:${Number.parseInt(m[1]!, 16)}` : undefined;
}

let cachedBoot: { v: string | undefined } | null = null;

/**
 * 부팅 번호. 벽시계로 계산하지 않는다(시계를 고치면 바뀌므로).
 * Windows: 부팅마다 늘어나는 레지스트리 값 BootId. Linux: /proc/sys/kernel/random/boot_id. 모르면 undefined.
 */
export function bootId(): string | undefined {
  if (cachedBoot) return cachedBoot.v;
  let v: string | undefined;
  try {
    if (process.platform === "win32") {
      const out = execFileSync(
        "reg.exe",
        ["query", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters", "/v", "BootId"],
        { encoding: "utf8", windowsHide: true, timeout: 10_000 },
      );
      v = parseBootId(out);
    } else if (process.platform === "linux") {
      v = `linux:${fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}`;
    }
  } catch {
    v = undefined;
  }
  cachedBoot = { v };
  return v;
}

export const defaultLockEnv = (): LockEnv => ({ now: () => new Date(), pid: process.pid, alive: processAlive, boot: bootId });

/** 잠금을 잡을 때와 지금의 부팅 번호가 둘 다 있고 다르면 PC를 다시 시작한 것. */
function rebooted(boot: string | undefined, env: LockEnv): boolean {
  const now = env.boot?.();
  return boot !== undefined && now !== undefined && now !== boot;
}

/** 잡은 프로세스가 끝났는지: PC가 다시 시작된 뒤이거나 그 프로세스가 없다. */
function ownerGone(pid: number, boot: string | undefined, env: LockEnv): boolean {
  return rebooted(boot, env) || !env.alive(pid);
}

function readLock(file: string): LockInfo | null {
  try {
    const r = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    if ((r.owner !== "screen" && r.owner !== "cli") || !Number.isInteger(r.pid) || typeof r.startedAt !== "string" || Number.isNaN(Date.parse(r.startedAt))) return null;
    const info: LockInfo = { owner: r.owner, pid: r.pid as number, startedAt: r.startedAt };
    if (typeof r.boot === "string" && r.boot) info.boot = r.boot;
    return info;
  } catch {
    return null;
  }
}

/**
 * 버려진 잠금인지.
 * - 터미널(cli): 시간과 상관없이 잡은 프로세스가 끝났거나 PC가 다시 시작된 뒤일 때만. 오래 걸리는 업데이트를 빼앗지 않는다.
 * - 화면(screen): 앱이 업데이트로 멈추므로 프로세스 대신 시각(작업 실행 제한)과 다시 시작 여부만 본다.
 */
function stale(file: string, info: LockInfo | null, env: LockEnv): boolean {
  const now = env.now().getTime();
  if (!info) {
    try {
      return now - fs.statSync(file).mtimeMs >= UNREADABLE_GRACE_MS;
    } catch {
      return true;
    }
  }
  if (info.owner === "cli") return ownerGone(info.pid, info.boot, env);
  if (rebooted(info.boot, env)) return true;
  return now - Date.parse(info.startedAt) >= STALE_MS;
}

/** 지금 누가 업데이트 잠금을 잡고 있는지(버려진 잠금은 아님). */
export function updateLocked(updatesDir: string, env: LockEnv = defaultLockEnv()): boolean {
  const file = lockPath(updatesDir);
  if (!fs.existsSync(file)) return false;
  return !stale(file, readLock(file), env);
}

function sleepMs(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * 보호 표시를 잡는다. 못 잡으면 null.
 * 잡은 프로세스가 끝난 표시만 다른 이름으로 옮겨 치운다(시간이 지났다고 치우지 않는다). 옮긴 것이 판단한 표시와 다르면
 * (그사이 새로 잡힘) 덮어쓰지 않고(link) 되돌린다.
 */
export function takeGuard(updatesDir: string, env: LockEnv = defaultLockEnv()): (() => void) | null {
  const g = path.join(updatesDir, GUARD_FILE);
  const guard: { pid: number; token: string; boot?: string } = { pid: env.pid, token: randomUUID() };
  const boot = env.boot?.();
  if (boot !== undefined) guard.boot = boot;
  const token = JSON.stringify(guard);
  for (let i = 0; i < GUARD_TRIES; i++) {
    try {
      fs.writeFileSync(g, token, { flag: "wx" });
      return () => {
        try {
          if (fs.readFileSync(g, "utf8") === token) fs.unlinkSync(g);
        } catch {
          // 이미 없음
        }
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    breakStaleGuard(g, env);
    sleepMs(GUARD_WAIT_MS);
  }
  return null;
}

/** 보호 표시를 잡은 프로세스가 끝났는지. 읽을 수 없는 표시(쓰다 만 것)는 잠깐 지난 뒤에만. */
function guardGone(text: string | null, file: string, env: LockEnv): boolean {
  if (text === null) return false;
  try {
    const r = JSON.parse(text) as Record<string, unknown>;
    if (Number.isInteger(r.pid)) return ownerGone(r.pid as number, typeof r.boot === "string" ? r.boot : undefined, env);
  } catch {
    // 아래에서 시각으로
  }
  try {
    return Date.now() - fs.statSync(file).mtimeMs >= GUARD_UNREADABLE_MS;
  } catch {
    return false;
  }
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function breakStaleGuard(g: string, env: LockEnv) {
  const seen = readText(g);
  if (!guardGone(seen, g, env)) return;
  const aside = `${g}.${process.pid}.${randomUUID()}.broken`;
  try {
    fs.renameSync(g, aside);
  } catch {
    return;
  }
  if (readText(aside) !== seen) {
    try {
      fs.linkSync(aside, g);
    } catch {
      // 그사이 또 새 표시가 생김: 그쪽을 둔다.
    }
  }
  try {
    fs.unlinkSync(aside);
  } catch {
    // 이미 없음
  }
}

const same = (a: LockInfo | null, b: LockInfo) => !!a && a.pid === b.pid && a.startedAt === b.startedAt && a.owner === b.owner;

/**
 * 잠금을 잡는다. adopt면 화면이 잡아 둔 잠금을 넘겨받는다(화면에서 띄운 작업만).
 * release는 자기 잠금일 때만 지운다(버려진 것으로 보고 다른 프로세스가 가져간 잠금은 두고).
 */
export function acquireUpdateLock(updatesDir: string, owner: LockOwner, opts: { adopt?: boolean } = {}, env: LockEnv = defaultLockEnv()): LockResult {
  fs.mkdirSync(updatesDir, { recursive: true });
  const file = lockPath(updatesDir);
  const mine: LockInfo = { owner, pid: env.pid, startedAt: env.now().toISOString() };
  const boot = env.boot?.();
  if (boot !== undefined) mine.boot = boot;
  const text = `${JSON.stringify(mine)}\n`;
  const release = () => {
    const done = takeGuard(updatesDir, env);
    if (!done) return; // 놓지 못해도 프로세스가 끝나면 버려진 잠금으로 본다.
    try {
      if (same(readLock(file), mine)) fs.unlinkSync(file);
    } catch {
      // 이미 없음
    } finally {
      done();
    }
  };
  const create = () => {
    try {
      fs.writeFileSync(file, text, { flag: "wx" });
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      return false;
    }
  };
  if (create()) return { ok: true, release };
  const seen = readLock(file);
  const adoptable = (h: LockInfo | null) => !!opts.adopt && h?.owner === "screen" && !stale(file, h, env);
  if (!adoptable(seen) && !stale(file, seen, env)) return { ok: false, holder: seen };
  // 넘겨받기·회수: 보호 표시 안에서 지금 파일을 다시 보고 한다.
  const done = takeGuard(updatesDir, env);
  if (!done) return { ok: false, holder: seen };
  try {
    if (!fs.existsSync(file)) {
      if (create()) return { ok: true, release };
      return { ok: false, holder: readLock(file) };
    }
    const now = readLock(file);
    if (adoptable(now)) {
      const tmp = `${file}.${env.pid}.tmp`;
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, file);
      return { ok: true, release };
    }
    if (!stale(file, now, env)) return { ok: false, holder: now };
    fs.unlinkSync(file);
    if (create()) return { ok: true, release };
    return { ok: false, holder: readLock(file) };
  } finally {
    done();
  }
}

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
 * 프로세스 번호·시각만 담는다(경로·비밀값 없음).
 */

export const LOCK_FILE = "update.lock";
export const GUARD_FILE = "update.lock.guard";
/** 보호 표시는 몇 밀리초만 잡는다. 이보다 오래된 표시는 잡은 프로세스가 도중에 끝난 것으로 본다. */
const GUARD_STALE_MS = 10_000;
const GUARD_TRIES = 25;
const GUARD_WAIT_MS = 20;
/** 반쯤 쓴 잠금 파일을 버려진 것으로 보기까지(쓰는 중인 다른 프로세스를 기다린다). */
const UNREADABLE_GRACE_MS = 60_000;

export type LockOwner = "screen" | "cli";

export interface LockInfo {
  owner: LockOwner;
  pid: number;
  startedAt: string;
}

export type LockResult = { ok: true; release: () => void } | { ok: false; holder: LockInfo | null };

export interface LockEnv {
  now: () => Date;
  pid: number;
  /** 그 프로세스가 살아 있는지. */
  alive: (pid: number) => boolean;
}

export const lockPath = (updatesDir: string) => path.join(updatesDir, LOCK_FILE);

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // 권한이 없어 신호를 못 보낸 것은 살아 있는 것.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export const defaultLockEnv = (): LockEnv => ({ now: () => new Date(), pid: process.pid, alive: processAlive });

function readLock(file: string): LockInfo | null {
  try {
    const r = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    if ((r.owner !== "screen" && r.owner !== "cli") || !Number.isInteger(r.pid) || typeof r.startedAt !== "string" || Number.isNaN(Date.parse(r.startedAt))) return null;
    return { owner: r.owner, pid: r.pid as number, startedAt: r.startedAt };
  } catch {
    return null;
  }
}

/** 버려진 잠금인지. 화면 잠금은 앱이 업데이트로 멈추므로 프로세스 대신 시각만 본다. */
function stale(file: string, info: LockInfo | null, env: LockEnv): boolean {
  const now = env.now().getTime();
  if (!info) {
    try {
      return now - fs.statSync(file).mtimeMs >= UNREADABLE_GRACE_MS;
    } catch {
      return true;
    }
  }
  if (now - Date.parse(info.startedAt) >= STALE_MS) return true;
  return info.owner === "cli" && !env.alive(info.pid);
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
 * 도중에 끝난 프로세스의 표시는 다른 이름으로 옮겨 치운다. 옮긴 것이 방금 만든 새 표시였으면 덮어쓰지 않고(link) 되돌린다.
 */
export function takeGuard(updatesDir: string, env: LockEnv = defaultLockEnv()): (() => void) | null {
  const g = path.join(updatesDir, GUARD_FILE);
  const token = `${env.pid} ${randomUUID()}`;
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
    breakStaleGuard(g);
    sleepMs(GUARD_WAIT_MS);
  }
  return null;
}

function breakStaleGuard(g: string) {
  const old = (f: string) => {
    try {
      return Date.now() - fs.statSync(f).mtimeMs >= GUARD_STALE_MS;
    } catch {
      return false;
    }
  };
  if (!old(g)) return;
  const aside = `${g}.${process.pid}.${randomUUID()}.broken`;
  try {
    fs.renameSync(g, aside);
  } catch {
    return;
  }
  if (!old(aside)) {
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

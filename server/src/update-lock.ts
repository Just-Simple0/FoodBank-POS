import fs from "node:fs";
import path from "node:path";
import { STALE_MS } from "./update-status.js";

/**
 * 업데이트 잠금(%ProgramData%\FoodBankPOS\updates\update.lock). 관리직 화면과 터미널의 pos update가 같이 쓴다.
 * - 화면에서 누르면 앱이 owner "screen"으로 잡고 업데이트 작업을 띄운다. 작업(pos update --from-screen)이 그 잠금을 넘겨받는다.
 * - 터미널의 pos update는 owner "cli"로 잡는다. 누가 잡고 있으면 아무것도 받거나 바꾸지 않고 그만둔다.
 * 파일 만들기(wx)가 한 번에 하나만 성공하므로, 두 프로세스가 같은 때 시작해도 하나만 진행한다.
 * 프로세스 번호·시각만 담는다(경로·비밀값 없음).
 */

export const LOCK_FILE = "update.lock";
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
    const now = readLock(file);
    if (now && now.pid === mine.pid && now.startedAt === mine.startedAt && now.owner === mine.owner) {
      try {
        fs.unlinkSync(file);
      } catch {
        // 지우지 못해도 프로세스가 끝나면 버려진 잠금으로 본다.
      }
    }
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, text, { flag: "wx" });
      return { ok: true, release };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const holder = readLock(file);
    if (opts.adopt && holder?.owner === "screen" && !stale(file, holder, env)) {
      const tmp = `${file}.${env.pid}.tmp`;
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, file);
      return { ok: true, release };
    }
    if (!stale(file, holder, env)) return { ok: false, holder };
    try {
      fs.unlinkSync(file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  return { ok: false, holder: readLock(file) };
}

import fs from "node:fs";
import path from "node:path";
import { parseVersion, type UpdateStatus } from "./ops/update.js";

/**
 * 업데이트 진행 상황 파일(%ProgramData%\FoodBankPOS\updates\status.json).
 * pos update(책임자 화면에서 띄운 것 포함)가 쓰고, 다시 켜진 앱이 읽어 책임자 화면에 결과를 보여 준다.
 * 버전·시각·결과·마지막 오류 한 줄만 담는다(경로·비밀값 없음).
 */

const STATUS_FILE = "status.json";
/** 이보다 오래 queued·running이면 끝나지 않은 채 멈춘 것으로 본다(다시 시작할 수 있게). */
export const STALE_MS = 2 * 60 * 60_000;

export function statusPath(updatesDir: string): string {
  return path.join(updatesDir, STATUS_FILE);
}

/** 이 프로세스를 잠깐 멈춘다. */
export function sleepMs(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * 바꿔 넣는다. Windows에서는 다른 프로세스가 읽는 바로 그 순간이면 막힌다(열려 있는 화면마다 내 상태를 물을 때 앱이 이 파일을 읽는다).
 * 읽기는 금방 끝나므로 짧게 되풀이하고, 그래도 안 되면 예외.
 */
function replaceFile(tmp: string, file: string) {
  for (let left = 10; ; left--) {
    try {
      return fs.renameSync(tmp, file);
    } catch (e) {
      if (left <= 1 || !["EPERM", "EACCES", "EBUSY"].includes((e as NodeJS.ErrnoException).code ?? "")) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
      sleepMs(30);
    }
  }
}

/** 다른 프로세스가 반쯤 쓴 파일을 읽지 않게 임시 파일에 쓰고 바꿔 넣는다. 실패해도 업데이트는 멈추지 않는다. */
export function writeStatus(updatesDir: string, s: UpdateStatus): boolean {
  try {
    fs.mkdirSync(updatesDir, { recursive: true });
    const file = statusPath(updatesDir);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(s)}\n`);
    replaceFile(tmp, file);
    return true;
  } catch {
    return false;
  }
}

const iso = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));
const ver = (v: unknown): v is string => typeof v === "string" && parseVersion(v) !== null;

/** 읽을 수 없거나 모양이 다르면 null. */
export function readStatus(updatesDir: string): UpdateStatus | null {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(statusPath(updatesDir), "utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if ((r.state !== "queued" && r.state !== "running" && r.state !== "done") || !ver(r.from) || !ver(r.to) || !iso(r.startedAt)) return null;
  const s: UpdateStatus = { state: r.state, from: r.from, to: r.to, startedAt: r.startedAt };
  if (iso(r.finishedAt)) s.finishedAt = r.finishedAt;
  if (typeof r.ok === "boolean") s.ok = r.ok;
  if (r.reload === true) s.reload = true;
  if (typeof r.message === "string") s.message = r.message.slice(0, 300);
  return s;
}

/** 지금 업데이트가 진행 중인지(오래된 queued·running은 멈춘 것으로 보고 진행 중이 아님). */
export function inProgress(s: UpdateStatus | null, now: Date): boolean {
  return !!s && s.state !== "done" && now.getTime() - Date.parse(s.startedAt) < STALE_MS;
}

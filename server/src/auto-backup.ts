import fs from "node:fs";
import { once } from "node:events";
import path from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { audit, notify } from "./access.js";
import { createDecryptor, createEncryptor, DumpFailedError, DumpUnavailableError, posbakFileName, type DumpSource } from "./backup.js";
import { parseBackupAt } from "./config.js";
import { clearPastCounter } from "./counter-store.js";
import type { Client, Pool, Queryable } from "./db.js";
import { HttpError } from "./errors.js";
import { dayKey, KST_OFFSET_MS, kstDate, pad2 } from "./kst.js";
import { cutoffDay, syncBackupPruneNotice, syncOldBackupsNotice } from "./retention.js";

/**
 * 매일 자동 백업과 업데이트 전 백업(설계 5·6장).
 *
 * - 백업 내보내기와 같은 암호화 파일(FBPOSBK1)을 BACKUP_DIR(보통 외장 디스크)에 쓴다. 암호는 설정 파일의 BACKUP_PASSWORD.
 *   메인 PC 밖으로 나가는 것은 암호화된 파일뿐이고, 풀 때는 `pos decrypt-backup`.
 * - 다 쓴 파일은 처음부터 끝까지 다시 풀어 보아(버리면서) 정말 되살릴 수 있는지 확인한 뒤에만 이름을 붙인다.
 * - 폴더(디스크)가 없거나 실패하면 책임자 알림(backup_failed). 폴더를 대신 만들지 않는다: 디스크가 빠진 자리에
 *   다른 디스크가 같은 글자로 잡혔을 때 엉뚱한 곳에 쌓이지 않게.
 * - 자동 백업(nightly, 밤에만 하던 때의 이름)만 앱이 정리한다: 최근 30일 치는 모두, 그 전은 달마다 하나씩 열두 달. 새 백업을 확인까지 마쳤을 때만 지운다.
 *   업데이트 전 백업과 직접 받은 백업은 지우지 않고, 3년 넘으면 알림(old_backups)만 남긴다.
 */

type BackupKind = "nightly" | "update" | "manual";
type BackupFailReason = "folder_missing" | "dump_unavailable" | "dump_failed" | "write_failed" | "verify_failed" | "timed_out";

/** 백업 한 번의 시간 제한. pg_dump가 멈춰도 잠금을 풀고 실패로 남기도록. */
const BACKUP_TIME_LIMIT_MS = 60 * 60_000;

interface BackupTarget {
  dir: string;
  password: string;
}

/** 서비스가 멈추며 중간에 그만둔 백업. 실패로 알리지 않고, 다시 켜지면 따라잡는다. */
class BackupAbortedError extends Error {}

class BackupRunError extends Error {
  constructor(
    readonly reason: BackupFailReason,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

/** 자동 백업 파일 이름: foodbank-pos-<종류>-YYYYMMDD-HHmm.posbak(한국 시간). 같은 분에 또 받으면 -2, -3…을 붙인다. */
export function autoBackupFileName(kind: BackupKind, now: Date, n = 1): string {
  return posbakFileName(kind, now, n);
}

/** 폴더에 아직 없는 이름(같은 분의 수동 백업·업데이트 재시도도 저장되게). 기존 파일은 덮어쓰지 않는다. */
function freeBackupFileName(dir: string, kind: BackupKind, now: Date): string {
  for (let n = 1; n < 100; n++) {
    const name = autoBackupFileName(kind, now, n);
    if (!fs.existsSync(path.join(dir, name))) return name;
  }
  throw new BackupRunError("write_failed", "같은 분에 받은 백업이 너무 많아요. 잠시 뒤 다시 하세요.");
}

const KEPT_NAME = /^foodbank-pos-(update|manual)-(\d{4})(\d{2})(\d{2})-\d{4}(?:-\d+)?\.posbak$/;

/** 앱이 지우지 않는 백업(업데이트 전, pos backup) 중 기준일('YYYY-MM-DD')보다 앞선 날짜의 개수. 이름으로만 판단한다(내려받은 백업 등 다른 파일은 세지 않음). */
export function countOldBackupFiles(names: string[], day: string): number {
  let n = 0;
  for (const name of names) {
    const m = KEPT_NAME.exec(name);
    if (m && `${m[2]}-${m[3]}-${m[4]}` < day) n++;
  }
  return n;
}

/** 자동 백업에서 남기는 양: 백업이 있는 최근 날 수, 그 전에 하나씩 남기는 달 수. */
const KEEP_DAYS = 30;
const KEEP_MONTHS = 12;

const NIGHTLY_NAME = /^foodbank-pos-nightly-(\d{8})-(\d{4})(?:-([2-9]|[1-9]\d))?\.posbak$/;

/** 이름에 적힌 때('YYYYMMDDHHmm')와 순번. 자동 백업의 이름이 아니거나 없는 날짜면 null. */
function nightlyStamp(name: string): { at: string; n: number } | null {
  const m = NIGHTLY_NAME.exec(name);
  if (!m) return null;
  const at = m[1]! + m[2]!;
  const iso = `${at.slice(0, 4)}-${at.slice(4, 6)}-${at.slice(6, 8)}T${at.slice(8, 10)}:${at.slice(10, 12)}`;
  const d = new Date(`${iso}Z`);
  // 13월이나 2월 30일처럼 없는 때를 적은 이름은 앱이 붙인 것이 아니다.
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 16) !== iso) return null;
  return { at, n: m[3] ? Number(m[3]) : 1 };
}

/**
 * 방금 확인까지 마친 자동 백업(latest)을 기준으로 지울 옛 파일 이름을 고른다.
 * 지금 시각에서 날을 세지 않고 있는 백업을 센다: 백업이 있는 최근 30일 치와, 그 전의 열두 달은 달마다 마지막 하나.
 * 그래서 PC가 오래 꺼져 있었거나 시계가 앞으로 틀어져도 남는 양이 줄지 않는다.
 * latest보다 뒤의 때가 적힌 파일(시계가 틀어졌을 때의 것)은 세지도 지우지도 않는다.
 */
export function nightlyToPrune(names: string[], latest: string): string[] {
  const now = nightlyStamp(latest);
  if (!now) return [];
  const files = names
    .flatMap((name) => {
      const s = nightlyStamp(name);
      return s && (s.at < now.at || (s.at === now.at && s.n <= now.n)) ? [{ name, ...s }] : [];
    })
    .sort((a, b) => b.at.localeCompare(a.at) || b.n - a.n);
  // 방금 만든 파일이 목록에 없으면 다른 폴더를 읽은 것일 수 있다: 아무것도 지우지 않는다.
  if (files[0]?.name !== latest) return [];
  const days = new Set<string>();
  const months = new Set<string>();
  return files
    .filter(({ at }) => {
      const day = at.slice(0, 8);
      if (days.has(day)) return false;
      if (days.size < KEEP_DAYS) {
        days.add(day);
        return false;
      }
      const month = at.slice(0, 6);
      if (months.has(month) || months.size >= KEEP_MONTHS) return true;
      months.add(month);
      return false;
    })
    .map((f) => f.name);
}

const errMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * 백업 파일 하나를 쓴다. 이름이 붙은 파일은 다시 풀어 확인까지 끝난 것뿐이다.
 * 실패하면 쓰다 만 파일(.part)을 남기지 않고 BackupRunError.
 */
async function writeBackupFile(
  dump: DumpSource,
  target: BackupTarget,
  name: string,
  signal?: AbortSignal,
  limitMs = BACKUP_TIME_LIMIT_MS,
): Promise<{ file: string; size: number }> {
  if (signal?.aborted) throw new BackupAbortedError("백업을 그만뒀어요.");
  const timer = AbortSignal.timeout(limitMs);
  const sig = signal ? AbortSignal.any([signal, timer]) : timer;
  const timedOut = () =>
    new BackupRunError("timed_out", `백업이 ${Math.round(limitMs / 60_000)}분 안에 끝나지 않아 그만뒀어요.`);
  let dirOk = false;
  try {
    dirOk = fs.statSync(target.dir).isDirectory();
  } catch {
    dirOk = false;
  }
  if (!dirOk) throw new BackupRunError("folder_missing", `백업 폴더를 찾지 못했어요: ${target.dir}`);

  const file = path.join(target.dir, name);
  const part = `${file}.part`;

  // .part는 이번에 새로 만든 것만 지운다(이전 실행이 남긴 파일은 그대로 두고 알린다).
  let fd: number;
  try {
    fd = fs.openSync(part, "wx");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") {
      throw new BackupRunError("write_failed", `끝나지 않은 백업 조각이 남아 있어요: ${name}.part (정전 등으로 남은 파일이면 지워도 돼요)`, { cause: err });
    }
    throw new BackupRunError("write_failed", `백업 파일을 만들지 못했어요: ${errMessage(err)}`, { cause: err });
  }
  const out = fs.createWriteStream(part, { fd });
  // 지우기가 실패해도 원래 오류를 가리지 않는다.
  const cleanup = async () => {
    if (!out.closed) {
      const closed = once(out, "close").catch(() => undefined);
      out.destroy();
      await closed;
    }
    try {
      fs.rmSync(part, { force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // 남은 .part는 다음 실행이 알린다.
    }
  };

  // 키를 먼저 만든다. pg_dump를 먼저 띄우면 작은 DB는 키를 만드는 사이에 끝나고, Node는 끝난 프로세스의 읽지 않은 출력을 버린다.
  let dumpDone: Promise<void> = Promise.resolve();
  const enc = await createEncryptor(target.password, () => dumpDone).catch(async (err: unknown) => {
    await cleanup();
    throw err;
  });
  const run = dump();
  dumpDone = run.done;
  // 흐름이 먼저 끊겨 아무도 기다리지 않게 되더라도 처리되지 않은 거절로 남지 않게.
  dumpDone.catch(() => undefined);
  try {
    await pipeline(run.stdout, enc, out, { signal: sig });
  } catch (err) {
    run.kill();
    await cleanup();
    if (signal?.aborted) throw new BackupAbortedError("백업을 그만뒀어요.", { cause: err });
    if (timer.aborted) throw timedOut();
    if (err instanceof DumpUnavailableError) throw new BackupRunError("dump_unavailable", err.message, { cause: err });
    if (err instanceof DumpFailedError) throw new BackupRunError("dump_failed", err.message, { cause: err });
    throw new BackupRunError("write_failed", `백업 파일을 쓰지 못했어요: ${errMessage(err)}`, { cause: err });
  }

  try {
    let bytes = 0;
    const sink = new Writable({ write: (c: Buffer, _e, cb) => ((bytes += c.length), cb()) });
    await pipeline(fs.createReadStream(part), createDecryptor(target.password), sink, { signal: sig });
    // 다시 풀리기는 하지만 내용이 없는 파일을 백업이라고 하지 않는다.
    if (!bytes) throw new Error("백업에 내용이 없어요.");
  } catch (err) {
    await cleanup();
    if (signal?.aborted) throw new BackupAbortedError("백업을 그만뒀어요.", { cause: err });
    if (timer.aborted) throw timedOut();
    throw new BackupRunError("verify_failed", `다 쓴 백업을 다시 풀어 보지 못했어요: ${errMessage(err)}`, { cause: err });
  }

  try {
    // 같은 이름이 있으면 덮어쓰지 않는다(외장 디스크는 하드 링크를 못 쓰는 형식일 수 있어 이름 바꾸기 전에 확인).
    if (fs.existsSync(file)) throw new Error(`같은 이름의 파일이 있어요: ${name}`);
    await renameWithRetry(part, file);
  } catch (err) {
    await cleanup();
    throw new BackupRunError("write_failed", `백업 파일 이름을 붙이지 못했어요: ${errMessage(err)}`, { cause: err });
  }
  return { file, size: fs.statSync(file).size };
}

/** 백신·검색 색인이 막 쓴 파일을 잠깐 잡고 있으면(Windows) 몇 번 다시 해 본다. */
async function renameWithRetry(from: string, to: string, tries = 5) {
  for (let i = 1; ; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (i >= tries || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw err;
      await new Promise((r) => setTimeout(r, 200 * i));
    }
  }
}

export type BackupResult =
  | { ok: true; file: string; size: number }
  | { ok: false; reason: BackupFailReason | "busy" | "aborted"; message: string };

// 자동 백업이 겹치지 않게 잡는 advisory lock 번호(임의 상수).
const BACKUP_LOCK = 4_270_332;

/**
 * 백업 한 번. backup_runs에 결과(이름·크기·이유)를 남기고, notifyOnFail이면 실패를 책임자 알림으로 남긴다.
 * 이미 다른 백업이 돌고 있으면 기다리지 않고 busy.
 */
export async function runBackup(
  pool: Pool,
  dump: DumpSource,
  target: BackupTarget,
  kind: BackupKind,
  now: Date,
  opts: { notifyOnFail?: boolean; signal?: AbortSignal; limitMs?: number } = {},
): Promise<BackupResult> {
  const lock = await pool.connect();
  try {
    const { rows } = await lock.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1) AS ok", [BACKUP_LOCK]);
    if (!rows[0]!.ok) return { ok: false, reason: "busy", message: "다른 백업이 아직 끝나지 않았어요." };
    try {
      const { rows: run } = await pool.query<{ id: number }>("INSERT INTO backup_runs(kind, started_at) VALUES ($1, $2) RETURNING id", [kind, now]);
      const id = run[0]!.id;
      try {
        // 창구의 지난 날 메모가 백업에 남지 않게. 지우지 못해도 백업은 한다.
        await clearPastCounter(pool, now).catch(() => undefined);
        const { file, size } = await writeBackupFile(dump, target, freeBackupFileName(target.dir, kind, now), opts.signal, opts.limitMs);
        await pool.query("UPDATE backup_runs SET finished_at = now(), ok = true, size = $2, file = $3 WHERE id = $1", [id, size, path.basename(file)]);
        return { ok: true, file, size };
      } catch (err) {
        if (err instanceof BackupAbortedError) {
          // 결과(ok)를 비워 둔다: 시도로 치지 않아 다시 켜지면 따라잡는다.
          await pool.query("UPDATE backup_runs SET finished_at = now() WHERE id = $1", [id]);
          return { ok: false, reason: "aborted", message: err.message };
        }
        const reason: BackupFailReason = err instanceof BackupRunError ? err.reason : "write_failed";
        await pool.query("UPDATE backup_runs SET finished_at = now(), ok = false, reason = $2 WHERE id = $1", [id, reason]);
        if (opts.notifyOnFail) await noteFailure(pool, kind, reason, now);
        return { ok: false, reason, message: errMessage(err) };
      }
    } finally {
      await lock.query("SELECT pg_advisory_unlock($1)", [BACKUP_LOCK]).catch(() => undefined);
    }
  } finally {
    lock.release();
  }
}

/**
 * 실패 알림. 책임자가 확인하지 않은 실패 알림이 있으면 새로 쌓지 않고 마지막 실패와 횟수만 고친다.
 * 다음에 성공해도 닫지 않는다(실패한 날이 있었다는 것을 책임자가 보고 확인하도록).
 * 내용에는 종류·이유·시각·횟수만(경로·오류 원문 없음).
 */
async function noteFailure(pool: Pool, kind: BackupKind, reason: BackupFailReason, now: Date) {
  const at = now.toISOString();
  const { rowCount } = await pool.query(
    `UPDATE notifications
        SET detail = detail || jsonb_build_object('kind', $1::text, 'reason', $2::text, 'at', $3::text,
                                                  'failures', COALESCE((detail->>'failures')::int, 1) + 1)
      WHERE kind = 'backup_failed' AND resolved_at IS NULL`,
    [kind, reason, at],
  );
  if (!rowCount) await notify(pool, "backup_failed", { kind, reason, at, failures: 1 });
}

/** now 이전(같은 시각 포함) 가장 가까운 예정 시각. at은 한국 시간 하루 중 분. */
export function lastSlot(now: Date, at: number): Date {
  const t = new Date(now.getTime() + KST_OFFSET_MS);
  const todaySlot = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()) + at * 60_000 - KST_OFFSET_MS;
  return new Date(todaySlot <= now.getTime() ? todaySlot : todaySlot - 86_400_000);
}

/** 매일 백업할 시각. at은 한국 시간 하루 중 분, changedAt은 화면에서 바꾼 때(pos.env의 시각을 쓰는 중이면 null). */
interface BackupTime {
  at: number;
  changedAt: Date | null;
}

/** 지금 쓰는 시각: 화면에서 정한 것, 없으면 pos.env의 것(envAt). 확인할 때마다 읽어 다시 켜지 않아도 따라간다. */
export async function backupTime(db: Queryable, envAt: number): Promise<BackupTime> {
  const { rows } = await db.query<{ at_minute: number; changed_at: Date }>("SELECT at_minute, changed_at FROM backup_time");
  return rows[0] ? { at: rows[0].at_minute, changedAt: rows[0].changed_at } : { at: envAt, changedAt: null };
}

/** 결과가 난 자동 백업의 시작 시각: 마지막 시도와 마지막으로 된 것. */
interface Attempts {
  last: Date | null;
  lastOk: Date | null;
}

const DAY_MS = 86_400_000;

/**
 * 아직 하지 않은 예정. 없으면 null.
 * - 가장 가까운 지난 예정 뒤에 시도가 없으면 그 예정을 해야 한다. 꺼져 있던 사이 여러 번 지났어도 한 번만. 실패도 시도로 쳐서 다음 예정까지 되풀이하지 않는다.
 * - 시각을 바꾼 뒤 하루 안의 예정은, 같은 날(한국 시간) 12시간 안쪽 앞에 된 백업이 있으면 그것으로 친다.
 *   그래서 언제 어떻게 바꿔도 날마다 한 번은 하고, 잇달아 바꿔도 되풀이하지 않는다.
 */
export function owedSlot(now: Date, time: BackupTime, done: Attempts): Date | null {
  const slot = lastSlot(now, time.at);
  return isDone(slot, time, done) ? null : slot;
}

function isDone(slot: Date, { changedAt }: BackupTime, { last, lastOk }: Attempts): boolean {
  if (last && last >= slot) return true;
  if (!changedAt || slot.getTime() - changedAt.getTime() >= DAY_MS || !lastOk) return false;
  return dayKey(kstDate(lastOk)) === dayKey(kstDate(slot)) && slot.getTime() - lastOk.getTime() < DAY_MS / 2;
}

/** 다음 자동 백업 때. 할 것이 밀려 있어 다음 확인 때(10분 안) 하면 null. */
export function nextBackup(now: Date, time: BackupTime, done: Attempts): Date | null {
  if (owedSlot(now, time, done)) return null;
  const next = new Date(lastSlot(now, time.at).getTime() + DAY_MS);
  return isDone(next, time, done) ? new Date(next.getTime() + DAY_MS) : next;
}

/** 결과가 없는 시도(서비스가 멈추며 그만둠, 도중에 꺼짐)는 치지 않는다: 다시 켜지면 따라잡는다. */
async function attempts(db: Queryable): Promise<Attempts> {
  const { rows } = await db.query<Attempts>(
    `SELECT max(started_at) AS last, max(started_at) FILTER (WHERE ok) AS "lastOk" FROM backup_runs WHERE kind = 'nightly' AND ok IS NOT NULL`,
  );
  return rows[0]!;
}

/** 지금 자동 백업을 할 때인지. */
export async function nightlyDue(pool: Pool, now: Date, envAt: number): Promise<boolean> {
  return owedSlot(now, await backupTime(pool, envAt), await attempts(pool)) !== null;
}

/** 예정에서 이만큼 지나도 시도가 없으면 놓친 것이다: 확인하는 간격 10분에, 다른 백업이 끝나기를 기다리는 시간까지 넉넉히. */
const MISSED_AFTER_MS = 30 * 60_000;

/** 이 서버의 DB를 처음 만든 때. */
async function installedAt(db: Queryable): Promise<number> {
  const { rows } = await db.query<{ at: Date }>("SELECT min(applied_at) AS at FROM schema_migrations");
  return rows[0]!.at.getTime();
}

/** 오늘 화면과 데이터 관리가 함께 쓰는 마지막 자동 백업의 결과. */
export interface AutoBackupStatus {
  /** 매일 백업하는 시각 "HH:MM"(한국 시간). 이 서버에 자동 백업을 설정하지 않았으면 null. */
  at: string | null;
  state: "off" | "none" | "running" | "ok" | "failed" | "missed";
  /** 마지막으로 된 것. */
  last: { at: string; size: number | null } | null;
  /** failed일 때. */
  fail: { at: string; reason: string | null } | null;
  /** missed일 때 놓친 예정. */
  missed: string | null;
}

/** envAt: pos.env의 시각. 자동 백업을 설정하지 않은 서버면 undefined. */
export async function autoBackupStatus(db: Queryable, now: Date, envAt: number | undefined): Promise<AutoBackupStatus> {
  const out: AutoBackupStatus = { at: null, state: "off", last: null, fail: null, missed: null };
  if (envAt === undefined) return out;
  const time = await backupTime(db, envAt);
  out.at = clock(time.at);
  const { rows } = await db.query<{ started_at: Date; ok: boolean; size: number | null; reason: string | null }>(
    `(SELECT started_at, ok, size, reason FROM backup_runs WHERE kind = 'nightly' AND ok IS NOT NULL ORDER BY started_at DESC, id DESC LIMIT 1)
     UNION ALL
     (SELECT started_at, ok, size, reason FROM backup_runs WHERE kind = 'nightly' AND ok ORDER BY started_at DESC, id DESC LIMIT 1)`,
  );
  const last = rows[0];
  const lastOk = rows.find((r) => r.ok);
  if (lastOk) out.last = { at: lastOk.started_at.toISOString(), size: lastOk.size };
  const owed = owedSlot(now, time, { last: last?.started_at ?? null, lastOk: lastOk?.started_at ?? null });
  // 막 바꾼 시각이 이미 지난 때면, 바꾼 때부터 다음 확인을 기다린다. 한 번도 한 적이 없으면 설치한 때부터 센다(막 설치하고 놓쳤다고 하지 않게).
  const since = owed && Math.max(owed.getTime(), time.changedAt?.getTime() ?? 0, last ? 0 : await installedAt(db));
  if (await runningSince(db)) out.state = "running";
  else if (since && now.getTime() - since >= MISSED_AFTER_MS) {
    out.state = "missed";
    out.missed = owed.toISOString();
  } else if (!last) out.state = "none";
  else if (last.ok) out.state = "ok";
  else {
    out.state = "failed";
    out.fail = { at: last.started_at.toISOString(), reason: last.reason };
  }
  return out;
}

/** 지금 도는 자동 백업의 시작 시각. 도중에 꺼져 결과 없이 남은 기록과 가르려고 잠금을 누가 잡고 있는지도 본다. */
async function runningSince(db: Queryable): Promise<Date | null> {
  const { rows } = await db.query<{ kind: string; started_at: Date; finished_at: Date | null }>(
    `SELECT kind, started_at, finished_at FROM backup_runs
      WHERE EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND classid = 0 AND objid = $1 AND objsubid = 1 AND granted
                       AND database = (SELECT oid FROM pg_database WHERE datname = current_database()))
      ORDER BY id DESC LIMIT 1`,
    [BACKUP_LOCK],
  );
  const r = rows[0];
  return r && r.kind === "nightly" && !r.finished_at ? r.started_at : null;
}

/** 시각을 바꾼다. from은 화면이 보던 시각. 부르는 쪽의 트랜잭션에서. 새 시각으로 다음에 언제 하는지 돌려준다. */
export async function changeBackupTime(c: Client, by: string, change: { from: string; at: string }, now: Date, envAt: number): Promise<Date | null> {
  await c.query("LOCK TABLE backup_time IN SHARE ROW EXCLUSIVE MODE");
  const from = clock((await backupTime(c, envAt)).at);
  if (from !== change.from) throw new HttpError(409, "STALE", "다른 책임자가 먼저 시각을 바꿨어요. 바뀐 시각을 보고 다시 하세요.");
  if (from === change.at) throw new HttpError(400, "NO_CHANGES", "바뀐 내용이 없어요.");
  const at = parseBackupAt(change.at)!;
  await c.query(
    `INSERT INTO backup_time(at_minute, changed_at) VALUES ($1, $2)
     ON CONFLICT (id) DO UPDATE SET at_minute = EXCLUDED.at_minute, changed_at = EXCLUDED.changed_at`,
    [at, now],
  );
  await audit(c, "backup_time_changed", by, { from, to: change.at });
  const running = await runningSince(c);
  return nextBackup(now, { at, changedAt: now }, running ? { last: running, lastOk: running } : await attempts(c));
}

/** 하루 중 분을 "HH:MM"으로. */
const clock = (min: number) => `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;

/** 폴더 안의 3년 넘은 백업 파일(앱이 지우지 않는 것)을 세어 알림을 맞춘다. 폴더를 못 읽으면(디스크 없음) 알림을 건드리지 않는다. */
export async function checkOldBackups(pool: Pool, dir: string, now: Date): Promise<number | null> {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const day = cutoffDay(now);
  const count = countOldBackupFiles(names, day);
  await syncOldBackupsNotice(pool, count, day);
  return count;
}

/**
 * 새로 받아 확인까지 마친 자동 백업(file)이 있는 폴더에서 오래된 자동 백업을 지운다.
 * 폴더를 못 읽거나 그 파일이 보이지 않으면 아무것도 하지 않는다. 지우지 못한 파일은 두고 알림(backup_prune_failed)에 개수만 남기며, 다음 백업 때 다시 해 본다.
 */
export async function pruneNightlyBackups(pool: Pool, file: string, remove: (f: string) => void = fs.unlinkSync): Promise<{ removed: number; failed: number } | null> {
  const dir = path.dirname(file);
  let names: string[];
  try {
    names = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => e.name);
  } catch {
    return null;
  }
  // 방금 만든 파일이 보이지 않으면 믿을 수 없는 목록이다: 지우지도, 지난번에 지우지 못했다는 알림을 닫지도 않는다.
  if (!names.includes(path.basename(file))) return null;
  let removed = 0;
  let failed = 0;
  for (const name of nightlyToPrune(names, path.basename(file))) {
    try {
      remove(path.join(dir, name));
      removed++;
    } catch (err) {
      // 그사이 없어진 파일은 지운 셈이다.
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") failed++;
    }
  }
  await syncBackupPruneNotice(pool, failed);
  return { removed, failed };
}

interface ScheduleOptions {
  pool: Pool;
  dump: DumpSource;
  target: BackupTarget;
  /** pos.env의 시각(한국 시간 하루 중 분). 화면에서 정한 시각이 있으면 그것이 먼저다. */
  at: number;
  log?: (msg: string) => void;
  firstMs?: number;
  everyMs?: number;
  now?: () => Date;
}

/**
 * 자동 백업 예약. 몇 분마다 할 때인지 보고, 꺼져 있던 사이 지나간 예정이 있으면 켜진 뒤 한 번 따라잡는다.
 * 돌아가는 동안에는 다음 확인을 건너뛴다. stop은 도는 백업을 그만두게 하고 끝날 때까지 기다린다.
 */
export function startBackupSchedule(o: ScheduleOptions): { stop: () => Promise<void> } {
  const log = o.log ?? ((m: string) => console.log(m));
  const now = o.now ?? (() => new Date());
  const abort = new AbortController();
  let running: Promise<void> | null = null;
  const tick = () => {
    if (running || abort.signal.aborted) return;
    running = once().finally(() => {
      running = null;
    });
  };
  const once = async () => {
    try {
      const t = now();
      if (await nightlyDue(o.pool, t, o.at)) {
        const r = await runBackup(o.pool, o.dump, o.target, "nightly", t, { notifyOnFail: true, signal: abort.signal });
        if (r.ok) {
          log(`자동 백업 완료: ${path.basename(r.file)} (${r.size} bytes)`);
          const p = await pruneNightlyBackups(o.pool, r.file);
          if (p?.removed) log(`오래된 자동 백업 ${p.removed}개를 지웠어요.`);
          if (p?.failed) log(`오래된 자동 백업 ${p.failed}개를 지우지 못했어요.`);
        } else log(`자동 백업 ${r.reason === "aborted" ? "중단" : `실패(${r.reason})`}: ${r.message}`);
      }
      if (!abort.signal.aborted) await checkOldBackups(o.pool, o.target.dir, t);
    } catch (err) {
      log(`자동 백업 확인 실패: ${errMessage(err)}`);
    }
  };
  const first = setTimeout(tick, o.firstMs ?? 2 * 60_000);
  const every = setInterval(tick, o.everyMs ?? 10 * 60_000);
  return {
    stop: async () => {
      clearTimeout(first);
      clearInterval(every);
      abort.abort();
      await running;
    },
  };
}

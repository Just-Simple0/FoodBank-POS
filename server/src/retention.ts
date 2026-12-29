import { audit, notify } from "./access.js";
import { deleteCustomer } from "./customer-store.js";
import type { Client, Pool, Queryable } from "./db.js";
import { withTx } from "./db.js";
import { HttpError } from "./errors.js";
import { kstDate, kstDayStart, pad2 } from "./kst.js";

/**
 * 보관 기간과 정리(설계 4장). 앱은 스스로 지우지 않는다. 지울 때가 되면 알림만 남기고,
 * 책임자가 건수를 보고 확인 문구를 넣어야 한 트랜잭션으로 지운다.
 */

/** 기록 보관 햇수. */
const KEEP_YEARS = 3;
/** 이 일수보다 오래 안 쓴 기기는 알림. */
const IDLE_DEVICE_DAYS = 90;
/** 오래된 고객 정리 대상 상태. */
const INACTIVE_STATUSES = ["중단", "제외", "사망"] as const;
/** 한 번에 받을 수 있는 고객 수(요청 본문이 끝없이 커지지 않게). */
export const MAX_PURGE_CUSTOMERS = 15_000;
/** 기록 정리 확인 문구(예전 앱과 같음). */
export const PURGE_PHRASE = "DELETE-DATA";

/** 알림 확인과 정리가 겹치지 않게 잡는 잠금(트랜잭션이 끝나면 풀림). */
const RETENTION_LOCK = "SELECT pg_advisory_xact_lock(hashtext('retention_checks'))";

/**
 * 기준일: 오늘(KST)에서 3년을 뺀 날('YYYY-MM-DD'). 그날 0시(KST)보다 앞선 기록이 대상이다.
 * 2월 29일은 3년 전에 없으므로 2월 28일로 둔다.
 */
export function cutoffDay(now: Date): string {
  const t = kstDate(now);
  const year = t.year - KEEP_YEARS;
  const last = new Date(Date.UTC(year, t.month, 0)).getUTCDate();
  return `${year}-${pad2(t.month)}-${pad2(Math.min(t.day, last))}`;
}

/** 기준일 0시(KST)의 시각. */
function cutoffInstant(day: string): Date {
  return kstDayStart(day);
}

export interface RecordCounts {
  provisions: number;
  visits: number;
  approvals: number;
  auditLogs: number;
  loginEvents: number;
  notifications: number;
  deletedRequests: number;
}

/**
 * 표마다의 조건. 승인 요청은 처리가 끝난 것만(대기 중인 요청은 처리해야 하므로 남긴다), 알림은 확인한 것만.
 * 제공을 지우면 품목·교환 기록도 함께 지워진다(외래 키 ON DELETE CASCADE).
 */
// :at = 기준일 0시(KST)의 시각, :day = 기준일(방문 날짜는 KST 날짜로 저장돼 있다). order는 자세히 보기의 순서(최근 것부터).
const RECORD_TABLES: { key: keyof RecordCounts; table: string; where: string; order: string }[] = [
  { key: "provisions", table: "provisions", where: "provided_at < :at", order: "provided_at DESC, id DESC" },
  { key: "visits", table: "visits", where: "visit_date < :day", order: "visit_date DESC, id DESC" },
  { key: "approvals", table: "approvals", where: "status <> 'pending' AND COALESCE(decided_at, requested_at) < :at", order: "requested_at DESC, id DESC" },
  { key: "auditLogs", table: "audit_logs", where: "created_at < :at", order: "created_at DESC, id DESC" },
  { key: "loginEvents", table: "login_events", where: "at < :at", order: "at DESC, id DESC" },
  // 직원 앞으로 온 소식은 확인하지 않았어도 지운다: 그 요청이 이미 지워져 더는 열어 볼 수 없다.
  { key: "notifications", table: "notifications", where: "COALESCE(resolved_at, CASE WHEN user_id IS NOT NULL THEN created_at END) < :at", order: "created_at DESC, id DESC" },
  { key: "deletedRequests", table: "deleted_provision_requests", where: "deleted_at < :at", order: "deleted_at DESC" },
];
const bind = (where: string) => where.replace(":at", "$1::timestamptz").replace(":day", "$2::date");
/** 표 하나만 볼 때: 조건의 값 하나를 $1로. */
function bindOne(t: { where: string }, day: string): { where: string; param: string | Date } {
  const byDay = t.where.includes(":day");
  return { where: t.where.replace(":at", "$1::timestamptz").replace(":day", "$1::date"), param: byDay ? day : cutoffInstant(day) };
}

/** 한 번에 다 못 지워 다음으로 넘어가는 고객. 이들의 방문·제공은 이번에 지우지 않으므로 세거나 보일 때도 뺀다. */
export async function laterCustomers(db: Queryable, day: string): Promise<number[]> {
  return (await oldCustomerTargets(db, day)).slice(MAX_PURGE_CUSTOMERS).map((t) => t.id);
}
const KEPT = new Set<keyof RecordCounts>(["visits", "provisions"]);
const notKept = (key: keyof RecordCounts, n: number) => (KEPT.has(key) ? ` AND (customer_id IS NULL OR customer_id <> ALL($${n}::bigint[]))` : "");

/** keep: 방문·제공을 남길 고객. */
export async function countOldRecords(db: Queryable, day: string, keep: number[] = []): Promise<RecordCounts> {
  const at = cutoffInstant(day);
  const parts = RECORD_TABLES.map((t) => `(SELECT count(*) FROM ${t.table} WHERE ${bind(t.where)}${notKept(t.key, 3)}) AS "${t.key}"`);
  const { rows } = await db.query<RecordCounts>(`SELECT ${parts.join(", ")}`, [at, day, keep]);
  return rows[0]!;
}

const totalOf = (c: RecordCounts) => Object.values(c).reduce((s, n) => s + n, 0);

/** 지울 기록 한 종류의 전체 건수와 한 쪽의 번호(최근 것부터). 자세히 보기에서 지우는 조건과 늘 같게 여기서 고른다. */
export async function oldRecordIds(db: Queryable, day: string, key: Exclude<keyof RecordCounts, "deletedRequests">, limit: number, offset: number, keep: number[] = []): Promise<{ total: number; ids: number[] }> {
  const t = RECORD_TABLES.find((x) => x.key === key)!;
  const { where, param } = bindOne(t, day);
  const kept = KEPT.has(key) ? [keep] : [];
  const { rows: n } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t.table} WHERE ${where}${notKept(key, 2)}`, [param, ...kept]);
  const { rows } = await db.query<{ id: number }>(`SELECT id FROM ${t.table} WHERE ${where}${notKept(key, 4)} ORDER BY ${t.order} LIMIT $2 OFFSET $3`, [param, limit, offset, ...kept]);
  return { total: n[0]!.n, ids: rows.map((r) => r.id) };
}

/** 화면이 본 고객 하나. version은 그때의 판(그사이 고쳤으면 다르다). */
export interface PurgeTarget {
  id: number;
  version: string;
}

export interface OldCustomer {
  id: number;
  name: string;
  birth: string | null;
  status: string;
  region1: string;
  lastVisit: string | null;
  createdAt: string;
}

/**
 * 오래된 비활성 고객의 조건. $1 = 기준일, $2 = 상태. 마지막 방문·제공(없으면 등록일, KST)이 기준일보다 앞선 중단·제외·사망 고객.
 * 옮겨 온 기록에는 방문 없이 제공만 있을 수 있어 제공일도 본다. 지원 중인 고객은 방문이 없어도 대상이 아니다.
 */
const OLD_CUSTOMER_FROM = `
  FROM customers c
  LEFT JOIN LATERAL (
    SELECT GREATEST(
      (SELECT max(v.visit_date) FROM visits v WHERE v.customer_id = c.id),
      (SELECT max((p.provided_at AT TIME ZONE 'Asia/Seoul')::date) FROM provisions p WHERE p.customer_id = c.id)
    ) AS last_visit
  ) lv ON true
 WHERE c.status = ANY($2::text[])
   AND COALESCE(lv.last_visit, (c.created_at AT TIME ZONE 'Asia/Seoul')::date) < $1::date`;
/** 오래된 것부터. */
const OLD_CUSTOMER_ORDER = "ORDER BY COALESCE(lv.last_visit, (c.created_at AT TIME ZONE 'Asia/Seoul')::date), c.id";

/** 지울 고객 전체의 번호와 판. 정리할 때 화면이 그대로 돌려보낸다(본 적 없는 고객을 지우지 않게). */
export async function oldCustomerTargets(db: Queryable, day: string): Promise<PurgeTarget[]> {
  const { rows } = await db.query<PurgeTarget>(`SELECT c.id, c.updated_at::text AS version ${OLD_CUSTOMER_FROM} ${OLD_CUSTOMER_ORDER}`, [day, INACTIVE_STATUSES]);
  return rows;
}

/** 지울 고객 한 쪽. */
export async function listOldCustomers(db: Queryable, day: string, limit: number, offset = 0): Promise<{ total: number; customers: OldCustomer[] }> {
  const { rows } = await db.query<{ id: number; name: string; birth: string | null; status: string; region1: string; last_visit: string | null; created: string }>(
    `SELECT c.id, c.name, c.birth, c.status, c.region1, lv.last_visit, to_char(c.created_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS created
       ${OLD_CUSTOMER_FROM} ${OLD_CUSTOMER_ORDER} LIMIT $3 OFFSET $4`,
    [day, INACTIVE_STATUSES, limit, offset],
  );
  return {
    total: await countOldCustomers(db, day),
    customers: rows.map((r) => ({ id: r.id, name: r.name, birth: r.birth, status: r.status, region1: r.region1, lastVisit: r.last_visit, createdAt: r.created })),
  };
}

async function countOldCustomers(db: Queryable, day: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n ${OLD_CUSTOMER_FROM}`, [day, INACTIVE_STATUSES]);
  return rows[0]!.n;
}

/**
 * 3년 지난 기록과 오래된 비활성 고객을 한 트랜잭션으로 지운다(#45). 화면이 본 기준일과 지금 기준일이 다르면(자정을 넘김) 다시 보게 한다.
 * 고객은 화면이 본 것(seen) 가운데 지금도 대상이고 판이 그대로인 고객만 지운다. 그사이 방문했거나 고친 고객, 그 뒤에 새로 대상이 된 고객은 남는다.
 * 감사 기록에는 건수만 남긴다.
 */
export async function purgeOldData(
  pool: Pool,
  day: string,
  /** 화면이 본 지울 고객(없으면 빈 배열). undefined는 고객을 모르는 예전 화면. */
  seen: PurgeTarget[] | undefined,
  now: Date,
  actor: { id: number; login: string },
  /** 지우기 전에, 시킨 책임자가 지금도 할 수 있는지 본다. */
  check: (c: Client) => Promise<void> = async () => undefined,
): Promise<{ records: RecordCounts; customers: { deleted: number; skipped: number } }> {
  if (day !== cutoffDay(now)) throw new HttpError(409, "CUTOFF_CHANGED", "그사이 날짜가 바뀌어 지울 기록이 달라졌어요. 건수를 다시 확인하세요.");
  const versionOf = new Map((seen ?? []).map((s) => [s.id, s.version]));
  const ids = [...versionOf.keys()].sort((a, b) => a - b);
  return withTx(pool, async (c) => {
    // 알림 확인과 겹치면 지운 뒤 낡은 건수로 알림이 다시 생길 수 있어 같은 잠금을 먼저 잡는다.
    await c.query(RETENTION_LOCK);
    await check(c);
    // 고객을 고치거나 지우는 일은 고객 표를 먼저 잡고 방문 → 제공 순으로 줄을 잡는다. 여기서는 제공 → 방문 순으로
    // 지우므로, 고객 바꾸기를 정리가 끝날 때까지 막아 서로 기다리다 멈추는 일이 없게 한다(새 제공 기록은 막지 않음).
    await c.query("LOCK TABLE customers IN SHARE ROW EXCLUSIVE MODE");
    // 새 제공은 고객 줄을 먼저 잡으므로, 지울 고객의 줄을 잡아 두면 그 고객에게 지금 들어오던 제공이 끝난 뒤에 대상을 다시 본다.
    let go: number[] = [];
    if (ids.length) {
      await c.query("SELECT id FROM customers WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE", [ids]);
      // 기록을 지우기 전에 고른다: 마지막 방문이 지워지면 등록일(옮겨 온 고객은 옮긴 날)로 세어 대상에서 빠진다.
      const { rows } = await c.query<PurgeTarget>(
        `SELECT c.id, c.updated_at::text AS version ${OLD_CUSTOMER_FROM} AND c.id = ANY($3::bigint[]) ORDER BY c.id`,
        [day, INACTIVE_STATUSES, ids],
      );
      go = rows.filter((r) => versionOf.get(r.id) === r.version).map((r) => r.id);
    }
    // 대상인데 이번에 지우지 않는 고객(한 번에 다 못 지웠거나, 본 뒤에 고쳐진 고객)의 방문·제공은 남긴다.
    // 지우면 마지막 방문을 알 수 없어 다음 대상에서 빠진다. 고객을 보내지 않는 예전 화면은 지금까지처럼 기록만 지운다.
    const later: number[] = [];
    if (seen) {
      const { rows } = await c.query<{ id: number }>(`SELECT c.id ${OLD_CUSTOMER_FROM} AND c.id <> ALL($3::bigint[])`, [day, INACTIVE_STATUSES, go]);
      later.push(...rows.map((r) => r.id));
    }
    const records = {} as RecordCounts;
    for (const t of RECORD_TABLES) {
      const { where, param } = bindOne(t, day);
      const { rowCount } = await c.query(
        `DELETE FROM ${t.table} WHERE ${where}${notKept(t.key, 2)}`,
        KEPT.has(t.key) ? [param, later] : [param],
      );
      records[t.key] = rowCount ?? 0;
    }
    for (const id of go) await deleteCustomer(c, id);
    const customers = { deleted: go.length, skipped: ids.length - go.length };
    await audit(c, "records_purged", actor.login, { cutoff: day, ...records, customers: customers.deleted });
    await syncPurgeNotice(c, day, actor.id);
    return { records, customers };
  });
}

/** 정리 알림 하나(기록과 고객)를 지금 건수에 맞춘다. 예전 버전이 따로 남긴 고객 알림은 닫는다(#45). */
async function syncPurgeNotice(c: Client, day: string, resolvedBy: number | null = null): Promise<{ oldRecords: number; oldCustomers: number }> {
  const counts = await countOldRecords(c, day);
  const oldRecords = totalOf(counts);
  const oldCustomers = await countOldCustomers(c, day);
  await syncCountNotice(c, "old_records", oldRecords + oldCustomers, { cutoff: day, ...counts, customers: oldCustomers }, resolvedBy);
  await syncCountNotice(c, "old_customers", 0, {}, resolvedBy);
  return { oldRecords, oldCustomers };
}

/**
 * 건수 알림(3년 지난 기록·오래된 백업 파일·지우지 못한 백업)을 지금 건수에 맞춘다. 열린 알림이 있으면 내용을 고치고, 0이면 닫는다.
 * 없고 1건 이상이면 새로 남긴다. 누가 정리해서 0이 됐으면 그 사람이 확인한 것으로.
 */
async function syncCountNotice(c: Client, kind: string, count: number, detail: Record<string, unknown>, resolvedBy: number | null = null) {
  const full = kind === "old_backups" || kind === "backup_prune_failed" ? { ...detail, count } : detail;
  if (count === 0) {
    await c.query("UPDATE notifications SET resolved_by = $2, resolved_at = now() WHERE kind = $1 AND resolved_at IS NULL", [kind, resolvedBy]);
    return;
  }
  const { rowCount } = await c.query("UPDATE notifications SET detail = $2 WHERE kind = $1 AND resolved_at IS NULL", [kind, JSON.stringify(full)]);
  if (!rowCount) await notify(c, kind, full);
}

/** 3년 넘은 자동 백업 파일 알림을 지금 개수에 맞춘다(파일은 책임자가 직접 지운다). */
export async function syncOldBackupsNotice(pool: Pool, count: number, day: string): Promise<void> {
  await withTx(pool, async (c) => {
    await c.query(RETENTION_LOCK);
    await syncCountNotice(c, "old_backups", count, { cutoff: day });
  });
}

/** 오래된 매일 밤 백업 가운데 지우지 못한 파일 수에 알림을 맞춘다. 다음에 다 지우면 닫는다. */
export async function syncBackupPruneNotice(pool: Pool, failed: number): Promise<void> {
  await withTx(pool, async (c) => {
    await c.query(RETENTION_LOCK);
    await syncCountNotice(c, "backup_prune_failed", failed, {});
  });
}

/**
 * 하루 몇 번 도는 확인. 지울 때가 된 기록·고객, 오래 안 쓴 기기가 있으면 책임자 알림을 남긴다
 * (열린 알림이 있으면 새로 만들지 않고 건수만 맞춘다. 대상이 없어졌으면 닫는다).
 * 알림 내용에는 개인정보 없이 건수·기기 이름·id만. 무엇도 지우지 않는다.
 */
export async function runRetentionChecks(pool: Pool, now: Date): Promise<{ oldRecords: number; oldCustomers: number; idleDevices: number }> {
  const day = cutoffDay(now);
  return withTx(pool, async (c) => {
    // 동시에 두 번 돌아도 알림이 겹치지 않게.
    await c.query(RETENTION_LOCK);
    const { oldRecords, oldCustomers } = await syncPurgeNotice(c, day);

    const idleBefore = new Date(now.getTime() - IDLE_DEVICE_DAYS * 86_400_000);
    // 다시 쓰기 시작했거나 중지·삭제한 기기의 알림은 저절로 닫는다(누가 확인한 것은 아니므로 resolved_by 없음).
    await c.query(
      `UPDATE notifications n SET resolved_at = now()
        WHERE n.kind = 'idle_device' AND n.resolved_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.id = (n.detail->>'deviceId')::bigint AND d.status = 'active' AND d.last_used_at < $1)`,
      [idleBefore],
    );
    const { rows: idle } = await c.query<{ id: number; name: string }>(
      `SELECT d.id, d.name FROM devices d
        WHERE d.status = 'active' AND d.kind <> 'main' AND d.last_used_at < $1
          AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.kind = 'idle_device' AND n.resolved_at IS NULL AND n.detail->>'deviceId' = d.id::text)
        ORDER BY d.id`,
      [idleBefore],
    );
    for (const d of idle) await notify(c, "idle_device", { deviceId: d.id, nodeName: d.name });
    return { oldRecords, oldCustomers, idleDevices: idle.length };
  });
}

import { audit, notify } from "./access.js";
import { deleteCustomer } from "./customer-store.js";
import type { Client, Pool, Queryable } from "./db.js";
import { withTx } from "./db.js";
import { HttpError } from "./errors.js";
import { kstDate } from "./kst.js";

/**
 * 보관 기간과 정리(설계 4장). 앱은 스스로 지우지 않는다. 지울 때가 되면 알림만 남기고,
 * 관리직이 건수를 보고 확인 문구를 넣어야 한 트랜잭션으로 지운다.
 */

/** 기록 보관 햇수. */
export const KEEP_YEARS = 3;
/** 이 일수보다 오래 안 쓴 기기는 알림. */
export const IDLE_DEVICE_DAYS = 90;
/** 오래된 고객 정리 대상 상태. */
export const INACTIVE_STATUSES = ["중단", "제외", "사망"] as const;
/** 한 번에 지울 수 있는 고객 수. */
export const MAX_CUSTOMER_DELETE = 500;
/** 오래된 고객 명단에 보이는 최대 수. */
export const MAX_CUSTOMER_LIST = 2000;
/** 기록 정리 확인 문구(예전 앱과 같음). */
export const PURGE_PHRASE = "DELETE-DATA";

/** 알림 확인과 정리가 겹치지 않게 잡는 잠금(트랜잭션이 끝나면 풀림). */
const RETENTION_LOCK = "SELECT pg_advisory_xact_lock(hashtext('retention_checks'))";

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * 기준일: 오늘(KST)에서 3년을 뺀 날('YYYY-MM-DD'). 그날 0시(KST)보다 앞선 기록이 대상이다.
 * 2월 29일은 3년 전에 없으므로 2월 28일로 둔다.
 */
export function cutoffDay(now: Date): string {
  const t = kstDate(now);
  const year = t.year - KEEP_YEARS;
  const last = new Date(Date.UTC(year, t.month, 0)).getUTCDate();
  return `${year}-${pad(t.month)}-${pad(Math.min(t.day, last))}`;
}

/** 기준일 0시(KST)의 시각. */
export function cutoffInstant(day: string): Date {
  return new Date(`${day}T00:00:00+09:00`);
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
// :at = 기준일 0시(KST)의 시각, :day = 기준일(방문 날짜는 KST 날짜로 저장돼 있다).
const RECORD_TABLES: { key: keyof RecordCounts; table: string; where: string }[] = [
  { key: "provisions", table: "provisions", where: "provided_at < :at" },
  { key: "visits", table: "visits", where: "visit_date < :day" },
  { key: "approvals", table: "approvals", where: "status <> 'pending' AND COALESCE(decided_at, requested_at) < :at" },
  { key: "auditLogs", table: "audit_logs", where: "created_at < :at" },
  { key: "loginEvents", table: "login_events", where: "at < :at" },
  { key: "notifications", table: "notifications", where: "resolved_at IS NOT NULL AND resolved_at < :at" },
  { key: "deletedRequests", table: "deleted_provision_requests", where: "deleted_at < :at" },
];
const bind = (where: string) => where.replace(":at", "$1::timestamptz").replace(":day", "$2::date");

export async function countOldRecords(db: Queryable, day: string): Promise<RecordCounts> {
  const at = cutoffInstant(day);
  const parts = RECORD_TABLES.map((t) => `(SELECT count(*) FROM ${t.table} WHERE ${bind(t.where)}) AS "${t.key}"`);
  const { rows } = await db.query<RecordCounts>(`SELECT ${parts.join(", ")}`, [at, day]);
  return rows[0]!;
}

export const totalOf = (c: RecordCounts) => Object.values(c).reduce((s, n) => s + n, 0);

/**
 * 오래된 기록을 한 트랜잭션으로 지운다. 화면이 본 기준일과 지금 기준일이 다르면(자정을 넘김) 다시 보게 한다.
 * 감사 기록에는 건수만 남긴다.
 */
export async function purgeOldRecords(pool: Pool, day: string, now: Date, actor: { id: number; login: string }): Promise<RecordCounts> {
  if (day !== cutoffDay(now)) throw new HttpError(409, "CUTOFF_CHANGED", "그사이 날짜가 바뀌어 지울 기록이 달라졌어요. 건수를 다시 확인하세요.");
  const at = cutoffInstant(day);
  return withTx(pool, async (c) => {
    // 알림 확인과 겹치면 지운 뒤 낡은 건수로 알림이 다시 생길 수 있어 같은 잠금을 먼저 잡는다.
    await c.query(RETENTION_LOCK);
    // 제공 지우기·고객 바꾸기와 같은 잠금 순서(고객 표 → 제공 줄).
    await c.query("LOCK TABLE customers IN ROW EXCLUSIVE MODE");
    const out = {} as RecordCounts;
    for (const t of RECORD_TABLES) {
      const byDay = t.where.includes(":day");
      const { rowCount } = await c.query(`DELETE FROM ${t.table} WHERE ${t.where.replace(":at", "$1::timestamptz").replace(":day", "$1::date")}`, [byDay ? day : at]);
      out[t.key] = rowCount ?? 0;
    }
    await c.query("UPDATE notifications SET resolved_by = $1, resolved_at = now() WHERE kind = 'old_records' AND resolved_at IS NULL", [actor.id]);
    await audit(c, "records_purged", actor.login, { cutoff: day, ...out });
    return out;
  });
}

export interface OldCustomer {
  id: number;
  name: string;
  birth: string | null;
  status: string;
  lastVisit: string | null;
  createdAt: string;
}

/**
 * 오래된 비활성 고객의 조건. $1 = 기준일. 마지막 방문·제공(없으면 등록일, KST)이 기준일보다 앞선 중단·제외·사망 고객.
 * 옮겨 온 기록에는 방문 없이 제공만 있을 수 있어 제공일도 본다.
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

export async function listOldCustomers(db: Queryable, day: string): Promise<{ total: number; customers: OldCustomer[] }> {
  const { rows } = await db.query<{ id: number; name: string; birth: string | null; status: string; last_visit: string | null; created: string; total: number }>(
    `SELECT c.id, c.name, c.birth, c.status, lv.last_visit, to_char(c.created_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS created,
            count(*) OVER () AS total
       ${OLD_CUSTOMER_FROM}
      ORDER BY COALESCE(lv.last_visit, (c.created_at AT TIME ZONE 'Asia/Seoul')::date), c.id
      LIMIT ${MAX_CUSTOMER_LIST}`,
    [day, INACTIVE_STATUSES],
  );
  return {
    total: rows[0]?.total ?? 0,
    customers: rows.map((r) => ({ id: r.id, name: r.name, birth: r.birth, status: r.status, lastVisit: r.last_visit, createdAt: r.created })),
  };
}

export async function countOldCustomers(db: Queryable, day: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n ${OLD_CUSTOMER_FROM}`, [day, INACTIVE_STATUSES]);
  return rows[0]!.n;
}

/**
 * 고른 고객을 지운다. 그사이 방문했거나 상태가 바뀌어 더는 대상이 아닌 고객은 건너뛴다.
 * 고객 지우기는 늘 deleteCustomer로(방문 묶음 번호를 옮긴 뒤 지움). 제공·방문 기록은 남고 고객 칸만 비워진다.
 */
export async function deleteOldCustomers(pool: Pool, ids: number[], day: string, now: Date, actor: { id: number; login: string }) {
  if (day !== cutoffDay(now)) throw new HttpError(409, "CUTOFF_CHANGED", "그사이 날짜가 바뀌어 대상이 달라졌을 수 있어요. 명단을 다시 불러오세요.");
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  return withTx(pool, async (c) => {
    await c.query(RETENTION_LOCK);
    // 고객 지우기와 같은 잠금 순서(표 → 줄, id 순).
    await c.query("LOCK TABLE customers IN ROW EXCLUSIVE MODE");
    await c.query("SELECT id FROM customers WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE", [sorted]);
    const { rows } = await c.query<{ id: number }>(`SELECT c.id ${OLD_CUSTOMER_FROM} AND c.id = ANY($3::bigint[]) ORDER BY c.id`, [day, INACTIVE_STATUSES, sorted]);
    for (const r of rows) await deleteCustomer(c, r.id);
    const deleted = rows.length;
    const skipped = sorted.length - deleted;
    if (deleted) await audit(c, "customers_purged", actor.login, { cutoff: day, count: deleted });
    if ((await countOldCustomers(c, day)) === 0) {
      await c.query("UPDATE notifications SET resolved_by = $1, resolved_at = now() WHERE kind = 'old_customers' AND resolved_at IS NULL", [actor.id]);
    }
    return { deleted, skipped };
  });
}

async function hasOpen(c: Client, kind: string): Promise<boolean> {
  const { rows } = await c.query("SELECT 1 FROM notifications WHERE kind = $1 AND resolved_at IS NULL LIMIT 1", [kind]);
  return rows.length > 0;
}

/**
 * 하루 몇 번 도는 확인. 지울 때가 된 기록·고객, 오래 안 쓴 기기가 있으면 관리직 알림을 남긴다(열린 알림이 있으면 새로 만들지 않음).
 * 알림 내용에는 개인정보 없이 건수·기기 이름·id만. 무엇도 지우지 않는다.
 */
export async function runRetentionChecks(pool: Pool, now: Date): Promise<{ oldRecords: number; oldCustomers: number; idleDevices: number }> {
  const day = cutoffDay(now);
  return withTx(pool, async (c) => {
    // 동시에 두 번 돌아도 알림이 겹치지 않게.
    await c.query(RETENTION_LOCK);
    const counts = await countOldRecords(c, day);
    const oldRecords = totalOf(counts);
    if (oldRecords > 0 && !(await hasOpen(c, "old_records"))) await notify(c, "old_records", { cutoff: day, ...counts });

    const oldCustomers = await countOldCustomers(c, day);
    if (oldCustomers > 0 && !(await hasOpen(c, "old_customers"))) await notify(c, "old_customers", { cutoff: day, count: oldCustomers });

    const idleBefore = new Date(now.getTime() - IDLE_DEVICE_DAYS * 86_400_000);
    // 다시 쓰기 시작했거나 해제된 기기의 알림은 저절로 닫는다(누가 확인한 것은 아니므로 resolved_by 없음).
    await c.query(
      `UPDATE notifications n SET resolved_at = now()
        WHERE n.kind = 'idle_device' AND n.resolved_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.id = (n.detail->>'deviceId')::bigint AND d.status = 'active' AND d.last_seen < $1)`,
      [idleBefore],
    );
    const { rows: idle } = await c.query<{ id: number; user_id: number; node_name: string }>(
      `SELECT d.id, d.user_id, d.node_name FROM devices d
        WHERE d.status = 'active' AND d.last_seen < $1
          AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.kind = 'idle_device' AND n.resolved_at IS NULL AND n.detail->>'deviceId' = d.id::text)
        ORDER BY d.id`,
      [idleBefore],
    );
    for (const d of idle) await notify(c, "idle_device", { deviceId: d.id, userId: d.user_id, nodeName: d.node_name });
    return { oldRecords, oldCustomers, idleDevices: idle.length };
  });
}

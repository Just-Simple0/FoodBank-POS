import { auditLogsByIds } from "./audit-view.js";
import type { Pool, Queryable } from "./db.js";
import { readSnapshot } from "./db.js";
import { handlerNameSql } from "./provision-store.js";
import { laterCustomers, listOldCustomers, MAX_PURGE_CUSTOMERS, oldRecordIds } from "./retention.js";
import { approvalSelect, approvalView, type ApprovalListRow } from "./routes/approvals.js";

/** 3년 지난 기록 정리의 '자세히 보기'(#45): 지울 고객과 기록을 종류마다 실제 줄로, 한 쪽씩. 읽기만 한다. */
export const CLEANUP_KINDS = ["customers", "provisions", "visits", "approvals", "auditLogs", "loginEvents", "notifications"] as const;
export type CleanupKind = (typeof CLEANUP_KINDS)[number];
export const CLEANUP_PAGE = 20;

/** 고른 번호의 줄을 그 순서대로 읽는다. $1 = 번호들. */
const LOAD: Record<Exclude<CleanupKind, "customers">, (db: Queryable, ids: number[]) => Promise<unknown[]>> = {
  provisions: async (db, ids) =>
    (
      await db.query(
        `SELECT p.id, p.provided_at AS "providedAt", p.customer_name AS "customerName", COALESCE(${handlerNameSql("p.handled_by")}, p.handled_by) AS "handledBy", p.total::float8 AS total,
                COALESCE((SELECT jsonb_agg(jsonb_build_object('name', i.name, 'quantity', i.quantity) ORDER BY i.id) FROM provision_items i WHERE i.provision_id = p.id), '[]'::jsonb) AS items
           FROM provisions p WHERE p.id = ANY($1::bigint[]) ORDER BY array_position($1::bigint[], p.id)`,
        [ids],
      )
    ).rows,
  visits: async (db, ids) =>
    (
      await db.query(
        `SELECT v.id, v.visit_date AS day, c.name, c.birth, COALESCE(v.customer_id::text, v.former_customer_id::text, v.legacy_customer_id) AS "customerRef"
           FROM visits v LEFT JOIN customers c ON c.id = v.customer_id
          WHERE v.id = ANY($1::bigint[]) ORDER BY array_position($1::bigint[], v.id)`,
        [ids],
      )
    ).rows,
  approvals: async (db, ids) =>
    (await db.query<ApprovalListRow>(`${approvalSelect(true)} WHERE a.id = ANY($1::bigint[]) ORDER BY array_position($1::bigint[], a.id)`, [ids])).rows.map((a) =>
      approvalView(a),
    ),
  auditLogs: auditLogsByIds,
  loginEvents: async (db, ids) =>
    (
      await db.query(
        `SELECT e.id, e.at, COALESCE(NULLIF(u.display_name, ''), u.email) AS name, e.providers
           FROM login_events e LEFT JOIN users u ON u.id = e.user_id
          WHERE e.id = ANY($1::bigint[]) ORDER BY array_position($1::bigint[], e.id)`,
        [ids],
      )
    ).rows,
  notifications: async (db, ids) =>
    (
      await db.query(
        `SELECT n.id, n.kind, n.detail, n.created_at AS "createdAt", n.resolved_by AS "resolvedBy", n.resolved_at AS "resolvedAt", NULLIF(u.display_name, '') AS who
           FROM notifications n LEFT JOIN users u ON u.id::text = COALESCE(n.detail->>'user_id', n.detail->>'userId')
          WHERE n.id = ANY($1::bigint[]) ORDER BY array_position($1::bigint[], n.id)`,
        [ids],
      )
    ).rows,
};

export async function cleanupRows(pool: Pool, day: string, kind: CleanupKind, page: number): Promise<{ total: number; rows: unknown[] }> {
  const offset = (page - 1) * CLEANUP_PAGE;
  return readSnapshot(pool, async (c) => {
    if (kind === "customers") {
      // 한 번에 지울 수까지만 보인다(다음에 지울 고객은 이번 목록에 넣지 않는다).
      const r = await listOldCustomers(c, day, Math.max(0, Math.min(CLEANUP_PAGE, MAX_PURGE_CUSTOMERS - offset)), offset);
      return { total: Math.min(r.total, MAX_PURGE_CUSTOMERS), rows: r.customers };
    }
    const { total, ids } = await oldRecordIds(c, day, kind, CLEANUP_PAGE, offset, await laterCustomers(c, day));
    return { total, rows: ids.length ? await LOAD[kind](c, ids) : [] };
  });
}

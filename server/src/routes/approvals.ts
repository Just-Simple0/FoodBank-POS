import { Router } from "express";
import { z } from "zod";
import { audit, notifyRequester } from "../access.js";
import { summarySchema } from "../customer-import.js";
import { applyApproval, CUSTOMER_APPROVAL_TYPES, planBulkRequest, type ApprovalRow, type BulkPayload } from "../customer-store.js";
import type { Client, Pool, Queryable } from "../db.js";
import { readSnapshot, withTx } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, requireManager, type AccessDeps } from "../gate.js";
import { idParam } from "../input.js";
import { dayKey, kstDate } from "../kst.js";
import { applyProvisionApproval, handlerNameSql, PROVISION_APPROVAL_TYPES } from "../provision-store.js";
import { stillManager } from "../still-manager.js";
import { applyProductApproval, lockProductDelete, PRODUCT_APPROVAL_TYPES } from "./products.js";
import { text } from "../text.js";

const listQuery = z.object({ status: z.enum(["pending", "approved", "rejected", "cancelled"]).default("pending") });
const approveBody = z.object({
  allowDuplicate: z.boolean().default(false),
  /** 엑셀 올리기: 요청할 때와 숫자가 달라졌을 때, 책임자가 화면에서 보고 승인한 새 결과. */
  expected: summarySchema.optional(),
});
const rejectBody = z.object({ note: text().pipe(z.string().trim().max(200)).default("") });

const COLS = "id, type, target_id, payload, changes, status, requested_by, requested_at, decided_by, decided_at, decision_note, applied_result";

/** 예전 앱에서 옮겨 온 요청의 target_id는 숫자가 아닐 수 있어 CASE로 막는다. */
const TARGET_ID = "CASE WHEN a.target_id ~ '^[0-9]{1,18}$' THEN a.target_id::bigint END";
/**
 * 책임자의 승인 화면에만 싣는 것(4판 AD-01·AD-02).
 * - saved_note: 담당자가 이 요청과 함께 고쳐 바로 저장된 비고(#34). 한 트랜잭션이라 감사 기록의 시각이 요청 시각과 같다.
 * - from_device: 요청을 보낸 PC의 지금 이름. from_main_pc: 그 PC가 메인 PC인지.
 * - batch: 한 번에 함께 보낸 고객 등록(#38). 한 트랜잭션으로 들어와 요청 시각이 같다.
 * - provision: 제공 요청의 지금 제공 내역. target_gone: 대상이 그사이 지워졌는지.
 */
const MANAGER_COLS = `,
              CASE WHEN a.type = 'customer_update' THEN (
                SELECT COALESCE(l.data->>'to', '') FROM audit_logs l
                 WHERE l.type = 'customer_note_changed' AND l.created_at = a.requested_at AND l.actor = a.requested_by AND l.data->>'customerId' = a.target_id LIMIT 1
              ) END AS saved_note,
              fd.name AS from_device, fd.kind = 'main' AS from_main_pc,
              CASE WHEN a.type = 'customer_add' THEN (
                SELECT jsonb_agg(jsonb_build_object('id', b.id, 'name', b.payload->'customer'->>'name', 'status', b.status) ORDER BY b.id) FROM approvals b
                 WHERE b.type = 'customer_add' AND b.requested_by = a.requested_by AND b.requested_at = a.requested_at
              ) END AS batch,
              CASE WHEN a.type IN ('provision_update', 'provision_delete', 'lifelove_add', 'lifelove_delete') THEN (
                SELECT jsonb_build_object('handledBy', p.handled_by, 'handlerName', ${handlerNameSql("p.handled_by")}, 'total', p.total, 'items',
                         COALESCE((SELECT jsonb_agg(jsonb_build_object('name', i.name, 'quantity', i.quantity) ORDER BY i.id) FROM provision_items i WHERE i.provision_id = p.id), '[]'::jsonb))
                  FROM provisions p WHERE p.id = ${TARGET_ID}
              ) END AS provision,
              CASE WHEN a.type IN ('customer_update', 'customer_delete') THEN tc.id IS NULL
                   WHEN a.type IN ('provision_update', 'provision_delete', 'lifelove_add', 'lifelove_delete') THEN NOT EXISTS (SELECT 1 FROM provisions p WHERE p.id = ${TARGET_ID})
                     -- 맞바꾸는 요청은 상대 제공이 지워져도 승인할 수 없다.
                     OR (a.payload->'swap' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM provisions p WHERE p.id = (a.payload->'swap'->>'id')::bigint))
                   WHEN a.type = 'product_delete' THEN NOT EXISTS (SELECT 1 FROM products p WHERE p.id = ${TARGET_ID})
                   ELSE false END AS target_gone`;

/** 요청과 같은 트랜잭션에서 남긴 감사 기록에 어느 PC인지 있다. */
const FROM_DEVICE_JOIN = `
         LEFT JOIN LATERAL (
           SELECT d.name, d.kind FROM audit_logs l JOIN devices d ON d.id::text = l.data->>'shared_device_id'
            WHERE l.type = 'approval_requested' AND l.created_at = a.requested_at AND l.data->>'approvalId' = a.id::text LIMIT 1
         ) fd ON true`;

/**
 * 목록 화면용: 요청자·처리자 이름과, 고객 고치기·지우기 요청이면 대상 고객의 지금 이름도 함께 읽는다.
 * allSupport가 false면(담당자의 '내가 보낸 승인 요청') 지금 지원 중인 고객의 이름·생년월일만 싣는다.
 * 담당자는 비지원 고객을 볼 수 없으므로(설계 3장), 요청한 뒤 비지원으로 바뀐 고객은 target_hidden으로만 알린다.
 */
export function approvalSelect(allStatuses: boolean): string {
  const visible = allStatuses ? "true" : "tc.status = '지원'";
  return `SELECT ${COLS.split(", ").map((c) => `a.${c}`).join(", ")}, ru.display_name AS requested_by_name, du.display_name AS decided_by_name,
              CASE WHEN ${visible} THEN tc.name END AS target_name,
              CASE WHEN ${visible} THEN to_char(tc.birth, 'YYYY-MM-DD') END AS target_birth,
              CASE WHEN a.changes ? 'handledBy' THEN ${handlerNameSql("a.changes->'handledBy'->>'from'")} END AS handler_from,
              CASE WHEN a.changes ? 'handledBy' THEN ${handlerNameSql("a.changes->'handledBy'->>'to'")} END AS handler_to,
              (tc.id IS NOT NULL AND NOT (${visible})) AS target_hidden${allStatuses ? MANAGER_COLS : ""}
         FROM approvals a
         LEFT JOIN users ru ON ru.tailscale_login = a.requested_by
         LEFT JOIN users du ON du.tailscale_login = a.decided_by
         LEFT JOIN customers tc ON a.type IN ('customer_update', 'customer_delete') AND tc.id::text = a.target_id${allStatuses ? FROM_DEVICE_JOIN : ""}`;
}

export type ApprovalListRow = ApprovalRow & {
  requested_by_name?: string | null;
  decided_by_name?: string | null;
  target_name?: string | null;
  target_birth?: string | null;
  target_hidden?: boolean;
  handler_from?: string | null;
  handler_to?: string | null;
  saved_note?: string | null;
  from_device?: string | null;
  from_main_pc?: boolean | null;
  batch?: { id: number; name: string | null; status: string }[] | null;
  provision?: { handledBy: string | null; handlerName: string | null; total: number; items: { name: string; quantity: number }[] } | null;
  target_gone?: boolean;
};

/** 처리자를 바꾸는 요청의 요약에 적어 둔 이름을, 이름을 바꾼 직원이면 지금 이름으로. 계정이 없는 옛 기록은 적힌 그대로. */
function withHandlerNames(a: ApprovalListRow): unknown {
  const p = a.payload as { summary?: Record<string, unknown> } | null;
  if (!p?.summary || (!a.handler_from && !a.handler_to)) return a.payload;
  return { ...p, summary: { ...p.summary, ...(a.handler_from ? { handlerName: a.handler_from } : {}), ...(a.handler_to ? { newHandlerName: a.handler_to } : {}) } };
}

export function approvalView(a: ApprovalListRow, forManager = true) {
  // 일괄 올리기 요청은 줄이 많아 목록에는 줄 수와 요약, 중단될 고객만 싣는다.
  // 담당자의 '내가 보낸 승인 요청'에는 중단될 고객 이름을 싣지 않는다: 승인 뒤에는 볼 수 없는 고객이 된다(설계 3장).
  const payload =
    a.type === "customer_bulk_upload" && a.payload && typeof a.payload === "object"
      ? (({ rows, stop, ...rest }: { rows?: unknown[]; stop?: unknown[] }) => ({ ...rest, rowCount: rows?.length ?? 0, ...(forManager && stop ? { stop } : {}) }))(
          a.payload as { rows?: unknown[]; stop?: unknown[] },
        )
      : withHandlerNames(a);
  return {
    id: a.id,
    type: a.type,
    targetId: a.target_id === null ? null : Number(a.target_id),
    payload,
    changes: a.changes,
    status: a.status,
    requestedBy: a.requested_by,
    ...(a.requested_by_name !== undefined ? { requestedByName: a.requested_by_name || null, decidedByName: a.decided_by_name || null } : {}),
    // 고객 고치기·지우기 요청의 지금 고객(관리 화면의 '대상'). 이미 지워졌으면 null.
    // 담당자가 지금 볼 수 없는 고객(비지원)이면 이름 없이 targetHidden만.
    ...(a.target_name !== undefined ? { target: a.target_name === null ? null : { name: a.target_name, birth: a.target_birth ?? null } } : {}),
    ...(a.target_hidden ? { targetHidden: true } : {}),
    ...(a.saved_note != null ? { savedNote: a.saved_note } : {}),
    ...(a.from_device ? { fromDevice: a.from_device } : {}),
    ...(a.from_main_pc ? { fromMainPc: true } : {}),
    ...(a.batch && a.batch.length > 1 ? { batch: a.batch } : {}),
    ...(a.provision ? { provision: a.provision } : {}),
    ...(a.target_gone ? { targetGone: true } : {}),
    requestedAt: a.requested_at,
    decidedBy: a.decided_by,
    decidedAt: a.decided_at,
    note: a.decision_note,
    result: a.applied_result,
  };
}

/**
 * 엑셀 올리기 요청의 줄 미리 보기: 지금 승인하면 누가 중단되고, 누가 새로 들어오고, 누구의 어느 칸이 바뀌는지.
 * 요청한 뒤 고객이 바뀌었으면 숫자가 요청할 때와 다르다(승인할 때 이 숫자로 다시 묻는다).
 */
async function bulkPreview(db: Queryable, payload: BulkPayload, today: string) {
  const plan = await planBulkRequest(db, payload, today);
  const ids = [...plan.stop.map((s) => s.id), ...plan.rows.filter((r) => r.action === "update").map((r) => r.customerId!)];
  const { rows } = await db.query<{ id: number; name: string; birth: string | null; region1: string; last_visit: string | null }>(
    `SELECT c.id, c.name, c.birth, c.region1,
            GREATEST((SELECT max(v.visit_date) FROM visits v WHERE v.customer_id = c.id),
                     (SELECT max((p.provided_at AT TIME ZONE 'Asia/Seoul')::date) FROM provisions p WHERE p.customer_id = c.id)) AS last_visit
       FROM customers c WHERE c.id = ANY($1::bigint[])`,
    [ids],
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return {
    summary: plan.summary,
    stop: plan.stop.map((s) => ({ id: s.id, name: s.name, birth: s.birth, region1: byId.get(s.id)?.region1 ?? "", lastVisit: byId.get(s.id)?.last_visit ?? null })),
    added: plan.rows
      .filter((r) => r.action === "new")
      .map((r) => ({ row: r.row, name: r.values.name ?? "", birth: r.values.birth ?? null, region1: r.values.region1 ?? "", userType: r.values.userType ?? "" })),
    updated: plan.rows
      .filter((r) => r.action === "update")
      .map((r) => {
        const c = byId.get(r.customerId!);
        return {
          id: r.customerId!,
          name: c?.name ?? "",
          birth: c?.birth ?? null,
          changes: Object.fromEntries(Object.entries(r.values).map(([k, to]) => [k, { from: (r.before as Record<string, unknown> | undefined)?.[k] ?? null, to }])),
        };
      }),
  };
}

async function lockPending(c: Client, id: number, owner?: string): Promise<ApprovalRow> {
  const { rows } = await c.query<ApprovalRow>(`SELECT ${COLS} FROM approvals WHERE id = $1 FOR UPDATE`, [id]);
  const a = rows[0];
  // 남의 요청은 없는 것처럼.
  if (!a || (owner !== undefined && a.requested_by !== owner)) throw new HttpError(404, "APPROVAL_NOT_FOUND", "없는 요청이에요.");
  if (a.status !== "pending") throw new HttpError(409, "APPROVAL_DECIDED", "이미 처리된 요청이에요.");
  return a;
}

async function closeNotice(c: Client, id: number, userId: number) {
  await c.query(
    "UPDATE notifications SET resolved_by = $2, resolved_at = now() WHERE kind = 'pending_approval' AND resolved_at IS NULL AND detail->>'approvalId' = $1::text",
    [id, userId],
  );
}

/**
 * 책임자의 승인 처리(고객 요청과 6단계의 제공 기록 요청). 승인하면 요청 상태·실제 반영·감사 기록을 한 트랜잭션으로.
 * 승인 큐 화면은 7단계(관리 → 승인 요청).
 */
export function adminApprovalsRouter(pool: Pool, deps: AccessDeps, now: () => Date): Router {
  const r = Router();
  r.use(requireAccess(deps), requireManager());

  r.get("/", async (req, res) => {
    const { status } = listQuery.parse(req.query);
    // 관리 화면에 요청자·처리자 이름과, 고객 요청이면 대상 고객의 이름도 보인다.
    const { rows } = await pool.query<ApprovalListRow>(`${approvalSelect(true)} WHERE a.status = $1 ORDER BY a.requested_at DESC, a.id DESC LIMIT 200`, [status]);
    res.json({ approvals: rows.map((a) => approvalView(a)) });
  });

  // 요청 하나(판). 엑셀 올리기는 기다리는 동안만 줄 미리 보기를 함께 준다(처리한 뒤에는 지금 고객과 맞춰 볼 수 없다).
  r.get("/:id", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const out = await readSnapshot(pool, async (c) => {
      const { rows } = await c.query<ApprovalListRow>(`${approvalSelect(true)} WHERE a.id = $1`, [id]);
      const a = rows[0];
      if (!a) throw new HttpError(404, "APPROVAL_NOT_FOUND", "없는 요청이에요.");
      const preview =
        a.type === "customer_bulk_upload" && a.status === "pending" ? await bulkPreview(c, a.payload as BulkPayload, dayKey(kstDate(now()))) : undefined;
      return { approval: approvalView(a), ...(preview ? { preview } : {}) };
    });
    res.json(out);
  });

  r.post("/:id/approve", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { allowDuplicate, expected } = approveBody.parse(req.body);
    const me = req.access!.user;
    const out = await withTx(pool, async (c) => {
      await stillManager(c, req.access!, now());
      // 상품 지우기 요청은 승인 요청 줄보다 상품 지우기 잠금을 먼저 잡는다(책임자의 직접 지우기와 같은 순서).
      const peek = await c.query<{ type: string; target_id: string | null }>("SELECT type, target_id FROM approvals WHERE id = $1", [id]);
      const p0 = peek.rows[0];
      if (p0 && (PRODUCT_APPROVAL_TYPES as readonly string[]).includes(p0.type) && p0.target_id !== null) await lockProductDelete(c, Number(p0.target_id));
      const a = await lockPending(c, id);
      let result: Record<string, unknown>;
      if ((CUSTOMER_APPROVAL_TYPES as readonly string[]).includes(a.type)) {
        result = await applyApproval(c, a, me.tailscale_login, dayKey(kstDate(now())), allowDuplicate, expected);
      } else if ((PROVISION_APPROVAL_TYPES as readonly string[]).includes(a.type)) {
        result = await applyProvisionApproval(c, a, me.tailscale_login, now());
      } else if ((PRODUCT_APPROVAL_TYPES as readonly string[]).includes(a.type)) {
        result = await applyProductApproval(c, a, me.tailscale_login);
      } else {
        throw new HttpError(400, "UNSUPPORTED_APPROVAL", "이 화면에서 처리할 수 없는 요청이에요.");
      }
      const { rows } = await c.query<ApprovalRow>(
        `UPDATE approvals SET status = 'approved', decided_by = $2, decided_at = now(), applied_result = $3 WHERE id = $1 RETURNING ${COLS}`,
        [id, me.tailscale_login, JSON.stringify(result)],
      );
      await closeNotice(c, id, me.id);
      await notifyRequester(c, id, "approved");
      await audit(c, "approval_approved", me.tailscale_login, { approvalId: id, type: a.type, ...result });
      return rows[0]!;
    });
    res.json({ approval: approvalView(out) });
  });

  r.post("/:id/reject", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { note } = rejectBody.parse(req.body);
    const me = req.access!.user;
    const out = await withTx(pool, async (c) => {
      await stillManager(c, req.access!, now());
      const a = await lockPending(c, id);
      const { rows } = await c.query<ApprovalRow>(
        `UPDATE approvals SET status = 'rejected', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1 RETURNING ${COLS}`,
        [id, me.tailscale_login, note || null],
      );
      await closeNotice(c, id, me.id);
      await notifyRequester(c, id, "rejected");
      await audit(c, "approval_rejected", me.tailscale_login, { approvalId: id, type: a.type });
      return rows[0]!;
    });
    res.json({ approval: approvalView(out) });
  });

  return r;
}

/** 내가 보낸 승인 요청 보기와 취소(처리 전만). */
export function myApprovalsRouter(pool: Pool, deps: AccessDeps): Router {
  const r = Router();
  r.use(requireAccess(deps));

  r.get("/", async (req, res) => {
    // 내 정보 화면의 '내가 보낸 승인 요청': 관리 화면과 같은 모양(처리자 이름·대상 고객·거부 사유)으로.
    // 요청 이력·처리 결과는 늘 남기되, 대상 고객의 지금 이름은 지금 볼 수 있는 고객만(담당자는 지원 중인 고객).
    // 최근 100건과, 그보다 오래됐어도 결과 알림을 아직 확인하지 않은 요청(알림에서 열 수 있게).
    const me = req.access!.user;
    const { rows } = await pool.query<ApprovalListRow>(
      `${approvalSelect(me.role === "manager")} WHERE a.requested_by = $1
          AND (a.id IN (SELECT id FROM approvals WHERE requested_by = $1 ORDER BY requested_at DESC, id DESC LIMIT 100)
               OR a.id::text IN (SELECT detail->>'approvalId' FROM notifications WHERE user_id = $2 AND resolved_at IS NULL))
        ORDER BY a.requested_at DESC, a.id DESC`,
      [me.tailscale_login, me.id],
    );
    res.json({ approvals: rows.map((a) => approvalView(a, me.role === "manager")) });
  });

  // 내 요청 한 건. 목록(최근 100건) 밖의 요청도 연 채로 볼 수 있게. 남의 요청은 없는 것처럼.
  r.get("/:id", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const me = req.access!.user;
    const { rows } = await pool.query<ApprovalListRow>(`${approvalSelect(me.role === "manager")} WHERE a.id = $1 AND a.requested_by = $2`, [id, me.tailscale_login]);
    if (!rows[0]) throw new HttpError(404, "APPROVAL_NOT_FOUND", "없는 요청이에요.");
    res.json({ approval: approvalView(rows[0], me.role === "manager") });
  });

  // 내 요청을 열어 결과를 봤음: 그 요청의 내 알림만 확인 처리한다(#47). 남의 요청은 없는 것처럼.
  r.post("/:id/seen", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const me = req.access!.user;
    const own = await pool.query("SELECT 1 FROM approvals WHERE id = $1 AND requested_by = $2", [id, me.tailscale_login]);
    if (!own.rowCount) throw new HttpError(404, "APPROVAL_NOT_FOUND", "없는 요청이에요.");
    await pool.query("UPDATE notifications SET resolved_by = $2, resolved_at = now() WHERE user_id = $2 AND detail->>'approvalId' = $1::text AND resolved_at IS NULL", [id, me.id]);
    res.status(204).end();
  });

  r.post("/:id/cancel", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const me = req.access!.user;
    const out = await withTx(pool, async (c) => {
      const a = await lockPending(c, id, me.tailscale_login);
      const { rows } = await c.query<ApprovalRow>(
        `UPDATE approvals SET status = 'cancelled', decided_by = $2, decided_at = now() WHERE id = $1 RETURNING ${COLS}`,
        [id, me.tailscale_login],
      );
      await closeNotice(c, id, me.id);
      await audit(c, "approval_cancelled", me.tailscale_login, { approvalId: id, type: a.type });
      return rows[0]!;
    });
    res.json({ approval: approvalView(out, me.role === "manager") });
  });

  return r;
}

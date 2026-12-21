import { Router } from "express";
import { z } from "zod";
import { audit } from "../access.js";
import { applyApproval, CUSTOMER_APPROVAL_TYPES, type ApprovalRow } from "../customer-store.js";
import type { Client, Pool } from "../db.js";
import { withTx } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, requireManager, type AccessDeps } from "../gate.js";
import { dayKey, kstDate } from "../kst.js";
import { applyProvisionApproval, PROVISION_APPROVAL_TYPES } from "../provision-store.js";
import { applyProductApproval, lockProductDelete, PRODUCT_APPROVAL_TYPES } from "./products.js";
import { text } from "../text.js";

const idParam = z.object({ id: z.coerce.number().int().positive() });
const listQuery = z.object({ status: z.enum(["pending", "approved", "rejected", "cancelled"]).default("pending") });
const approveBody = z.object({ allowDuplicate: z.boolean().default(false) });
const rejectBody = z.object({ note: text().pipe(z.string().trim().max(200)).default("") });

const COLS = "id, type, target_id, payload, changes, status, requested_by, requested_at, decided_by, decided_at, decision_note, applied_result";

/**
 * 목록 화면용: 요청자·처리자 이름과, 고객 고치기·지우기 요청이면 대상 고객의 지금 이름도 함께 읽는다.
 * allSupport가 false면(담당자의 '내가 보낸 승인 요청') 지금 지원 중인 고객의 이름·생년월일만 싣는다.
 * 담당자는 비지원 고객을 볼 수 없으므로(설계 3장), 요청한 뒤 비지원으로 바뀐 고객은 target_hidden으로만 알린다.
 */
function listSelect(allStatuses: boolean): string {
  const visible = allStatuses ? "true" : "tc.status = '지원'";
  return `SELECT ${COLS.split(", ").map((c) => `a.${c}`).join(", ")}, ru.display_name AS requested_by_name, du.display_name AS decided_by_name,
              CASE WHEN ${visible} THEN tc.name END AS target_name,
              CASE WHEN ${visible} THEN to_char(tc.birth, 'YYYY-MM-DD') END AS target_birth,
              (tc.id IS NOT NULL AND NOT (${visible})) AS target_hidden
         FROM approvals a
         LEFT JOIN users ru ON ru.tailscale_login = a.requested_by
         LEFT JOIN users du ON du.tailscale_login = a.decided_by
         LEFT JOIN customers tc ON a.type IN ('customer_update', 'customer_delete') AND tc.id::text = a.target_id`;
}

type ListRow = ApprovalRow & {
  requested_by_name?: string | null;
  decided_by_name?: string | null;
  target_name?: string | null;
  target_birth?: string | null;
  target_hidden?: boolean;
};

function view(a: ListRow, forManager = true) {
  // 일괄 올리기 요청은 줄이 많아 목록에는 줄 수와 요약, 중단될 고객만 싣는다.
  // 담당자의 '내가 보낸 승인 요청'에는 중단될 고객 이름을 싣지 않는다: 승인 뒤에는 볼 수 없는 고객이 된다(설계 3장).
  const payload =
    a.type === "customer_bulk_upload" && a.payload && typeof a.payload === "object"
      ? (({ rows, stop, ...rest }: { rows?: unknown[]; stop?: unknown[] }) => ({ ...rest, rowCount: rows?.length ?? 0, ...(forManager && stop ? { stop } : {}) }))(
          a.payload as { rows?: unknown[]; stop?: unknown[] },
        )
      : a.payload;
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
    requestedAt: a.requested_at,
    decidedBy: a.decided_by,
    decidedAt: a.decided_at,
    note: a.decision_note,
    result: a.applied_result,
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
    const { rows } = await pool.query<ListRow>(`${listSelect(true)} WHERE a.status = $1 ORDER BY a.requested_at DESC, a.id DESC LIMIT 200`, [status]);
    res.json({ approvals: rows.map((a) => view(a)) });
  });

  r.post("/:id/approve", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { allowDuplicate } = approveBody.parse(req.body);
    const me = req.access!.user;
    const out = await withTx(pool, async (c) => {
      // 상품 지우기 요청은 승인 요청 줄보다 상품 지우기 잠금을 먼저 잡는다(책임자의 직접 지우기와 같은 순서).
      const peek = await c.query<{ type: string; target_id: string | null }>("SELECT type, target_id FROM approvals WHERE id = $1", [id]);
      const p0 = peek.rows[0];
      if (p0 && (PRODUCT_APPROVAL_TYPES as readonly string[]).includes(p0.type) && p0.target_id !== null) await lockProductDelete(c, Number(p0.target_id));
      const a = await lockPending(c, id);
      let result: Record<string, unknown>;
      if ((CUSTOMER_APPROVAL_TYPES as readonly string[]).includes(a.type)) {
        result = await applyApproval(c, a, me.tailscale_login, dayKey(kstDate(now())), allowDuplicate);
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
      await audit(c, "approval_approved", me.tailscale_login, { approvalId: id, type: a.type, ...result });
      return rows[0]!;
    });
    res.json({ approval: view(out) });
  });

  r.post("/:id/reject", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { note } = rejectBody.parse(req.body);
    const me = req.access!.user;
    const out = await withTx(pool, async (c) => {
      const a = await lockPending(c, id);
      const { rows } = await c.query<ApprovalRow>(
        `UPDATE approvals SET status = 'rejected', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1 RETURNING ${COLS}`,
        [id, me.tailscale_login, note || null],
      );
      await closeNotice(c, id, me.id);
      await audit(c, "approval_rejected", me.tailscale_login, { approvalId: id, type: a.type });
      return rows[0]!;
    });
    res.json({ approval: view(out) });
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
    const me = req.access!.user;
    const { rows } = await pool.query<ListRow>(
      `${listSelect(me.role === "manager")} WHERE a.requested_by = $1 ORDER BY a.requested_at DESC, a.id DESC LIMIT 100`,
      [me.tailscale_login],
    );
    res.json({ approvals: rows.map((a) => view(a, me.role === "manager")) });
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
    res.json({ approval: view(out, me.role === "manager") });
  });

  return r;
}

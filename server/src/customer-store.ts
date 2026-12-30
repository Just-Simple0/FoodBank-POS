import { audit, notify } from "./access.js";
import {
  COLUMN,
  CUSTOMER_COLS,
  digestWithoutNote,
  fieldsOf,
  NAME_NORM_SQL,
  nameNormSql,
  normalizeName,
  type Changes,
  type CustomerDbRow,
  type CustomerFields,
  type FieldName,
} from "./customer-data.js";
import { applyImport, planImport, sameSummary, stopView, type ImportMode, type ImportRow, type ImportSummary, type StopView } from "./customer-import.js";
import type { Client, Queryable } from "./db.js";
import { HttpError } from "./errors.js";
import type { ProvisionChanges } from "./provision-store.js";

/** 고객 행과 고칠 때 맞춰 볼 판(version). */
export type CustomerWithVersion = CustomerDbRow & { version: string };
const NAME_NORM_SQL_IN_CUSTOMERS = nameNormSql("customers.name");
const CUSTOMER_SELECT = `${CUSTOMER_COLS}, updated_at::text AS version`;

export const notFound = () => new HttpError(404, "CUSTOMER_NOT_FOUND", "고객을 찾지 못했어요.");
export const stale = () => new HttpError(409, "STALE", "다른 자리에서 먼저 고쳤어요. 새로 불러온 뒤 다시 하세요.");

export async function lockCustomer(c: Client, id: number): Promise<CustomerWithVersion | undefined> {
  // 잠금 순서를 엑셀 반영과 같게(표 → 행) 맞춘다. 행을 먼저 잡으면 반영의 표 잠금과 서로 기다릴 수 있다.
  await c.query("LOCK TABLE customers IN ROW EXCLUSIVE MODE");
  const { rows } = await c.query<CustomerWithVersion>(`SELECT ${CUSTOMER_SELECT} FROM customers WHERE id = $1 FOR UPDATE`, [id]);
  return rows[0];
}

/**
 * 이름(공백·하이픈·대소문자 무시)과 생년월일이 같은 고객. 예전 앱처럼 이것을 같은 사람으로 본다.
 * 같은 이름·생년월일의 다른 사람도 있을 수 있어, 막지 않고 확인을 받는다(allowDuplicate).
 */
export async function findDuplicates(db: Queryable, name: string, birth: string | null, opts: { exceptId?: number; supportOnly?: boolean } = {}): Promise<number[]> {
  if (!birth) return [];
  // 같은 사람을 두 자리에서 동시에 추가하면 둘 다 확인을 통과하지 않도록, 이 이름·생년월일을 트랜잭션 끝까지 잠근다.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`customer:${normalizeName(name)}|${birth}`]);
  const { rows } = await db.query<{ id: number }>(
    `SELECT id FROM customers
      WHERE ${NAME_NORM_SQL} = $1 AND birth = $2 AND id <> $3 ${opts.supportOnly ? "AND status = '지원'" : ""}
      ORDER BY id`,
    [normalizeName(name), birth, opts.exceptId ?? 0],
  );
  return rows.map((r) => r.id);
}

/** 이름·생년월일이 같은 고객 가운데 점검에 보일 것. */
export interface SameCustomer {
  id: number;
  region1: string;
  lastVisit: string | null;
}

/** 줄마다 이름·생년월일이 같은 고객(먼저 등록한 순). 읽기만 하고 잠그지 않는다. 생년월일을 읽을 수 없는 줄은 비워 둔다. */
export async function sameCustomers(db: Queryable, people: readonly { name: string; birth: string | null }[], supportOnly: boolean): Promise<SameCustomer[][]> {
  const { rows } = await db.query<{ n: number; id: number; region1: string; last_visit: string | null }>(
    `SELECT t.n, c.id, c.region1,
            GREATEST((SELECT max(v.visit_date) FROM visits v WHERE v.customer_id = c.id),
                     (SELECT max((p.provided_at AT TIME ZONE 'Asia/Seoul')::date) FROM provisions p WHERE p.customer_id = c.id)) AS last_visit
       FROM unnest($1::text[], $2::date[]) WITH ORDINALITY AS t(name, birth, n)
       CROSS JOIN LATERAL (SELECT id, region1 FROM customers
                            WHERE ${NAME_NORM_SQL_IN_CUSTOMERS} = t.name AND customers.birth = t.birth ${supportOnly ? "AND status = '지원'" : ""}) c
      ORDER BY t.n, c.id`,
    [people.map((p) => normalizeName(p.name)), people.map((p) => p.birth)],
  );
  const out: SameCustomer[][] = people.map(() => []);
  for (const r of rows) out[r.n - 1]!.push({ id: r.id, region1: r.region1, lastVisit: r.last_visit });
  return out;
}

export function duplicateError(ids: number[]): HttpError {
  return new HttpError(409, "DUPLICATE", "이름과 생년월일이 같은 고객이 이미 있어요.", { customerIds: ids });
}

export async function insertCustomer(db: Queryable, v: CustomerFields, actor: string): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO customers(name, birth, gender, status, region1, address, phone_primary, phone_secondary, user_type, category, note, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    [v.name, v.birth, v.gender, v.status, v.region1, v.address, v.phonePrimary, v.phoneSecondary, v.userType, v.category, v.note, actor],
  );
  return rows[0]!.id;
}

/** 바뀐 칸만 고치고 새 판(version)을 돌려준다. */
export async function updateCustomer(db: Queryable, id: number, changes: Changes, actor: string): Promise<string> {
  const keys = Object.keys(changes) as FieldName[];
  const sets = keys.map((k, i) => `${COLUMN[k]} = $${i + 2}`);
  const { rows } = await db.query<{ version: string }>(
    `UPDATE customers SET ${sets.join(", ")}, updated_at = clock_timestamp(), updated_by = $${keys.length + 2} WHERE id = $1 RETURNING updated_at::text AS version`,
    [id, ...keys.map((k) => changes[k]!.to), actor],
  );
  return rows[0]!.version;
}

/**
 * 고객을 지운다. 제공·방문 기록은 남고 고객 번호만 비워진다(ON DELETE SET NULL).
 * 방문에는 지우기 전 고객 번호를 옮겨 두어, 통계에서 같은 고객의 방문이 한 줄로 묶이게 한다(이름 없이). 고객을 지울 때는 늘 이 함수를 쓴다.
 */
export async function deleteCustomer(db: Queryable, id: number): Promise<void> {
  await db.query("UPDATE visits SET former_customer_id = $1 WHERE customer_id = $1", [id]);
  await db.query("DELETE FROM customers WHERE id = $1", [id]);
}

// ── 담당자의 승인 요청 ──────────────────────────────────────────

type ApprovalPayload =
  | { type: "customer_add"; payload: { customer: CustomerFields; allowDuplicate: boolean } }
  | { type: "customer_update"; targetId: number; payload: { version: string; allowDuplicate: boolean; /** 비고를 뺀 칸을 줄인 값(digestWithoutNote) */ rest: string; /** 같이 고친 비고를 바로 저장했으면 true(#34) */ noteSaved?: true }; changes: Changes }
  | { type: "customer_delete"; targetId: number; payload: { version: string; name: string; birth: string | null } }
  | { type: "customer_bulk_upload"; payload: { rows: ImportRow[]; mode: ImportMode; summary: ImportSummary; /** 중단될 고객(승인 화면에 보일 이름) */ stop: StopView[]; /** 올린 파일 이름(승인 화면에 보임) */ fileName?: string } }
  // 통계 화면의 제공 기록 고치기·지우기·생명사랑 표시 붙이기와 떼기(6단계). summary는 승인 화면에 보일 이름·제공일시.
  | { type: "provision_update"; targetId: number; payload: { version: number; summary: ProvisionSummary; swap?: SwapSummary }; changes: ProvisionChanges }
  | { type: "provision_delete"; targetId: number; payload: { version: number; summary: ProvisionSummary } }
  | { type: "lifelove_add"; targetId: number; payload: { version: number; summary: ProvisionSummary; /** 그 분기에 이미 받은 것을 요청한 사람이 확인했으면. */ confirm?: { lifeloveRepeat: true } } }
  | { type: "lifelove_delete"; targetId: number; payload: { version: number; summary: ProvisionSummary } }
  // 담당자의 상품 지우기(기능 추가 12). 요청할 때의 상품 정보를 승인 화면에 보인다.
  | { type: "product_delete"; targetId: number; payload: { version: string; name: string; category: string; price: number; barcode: string | null } };

export interface ProvisionSummary {
  customerName: string;
  providedAt: string;
  /** 고객을 바꾸는 요청이면 새 고객 이름. */
  newCustomerName?: string;
  /** 처리자를 바꾸는 요청이면 지금 처리자와 새 처리자의 이름. 지금 처리자가 명단에 없는 옛 기록이면 newHandlerName만. */
  handlerName?: string;
  newHandlerName?: string;
}

/** 고객을 맞바꾸는 요청(#21)의 상대 제공. */
export interface SwapSummary {
  id: number;
  version: number;
  providedAt: string;
  lifelove: boolean;
  total: number;
  items: { name: string; quantity: number }[];
}

export const CUSTOMER_APPROVAL_TYPES = ["customer_add", "customer_update", "customer_delete", "customer_bulk_upload"] as const;

/** 승인 요청을 남기고 책임자에게 알린다. extra는 감사 기록에 덧붙일 것. */
export async function requestApproval(c: Client, req: ApprovalPayload, requestedBy: string, extra: Record<string, unknown> = {}): Promise<number> {
  const { rows } = await c.query<{ id: number }>(
    "INSERT INTO approvals(type, target_id, payload, changes, requested_by) VALUES ($1, $2, $3, $4, $5) RETURNING id",
    [
      req.type,
      "targetId" in req ? String(req.targetId) : null,
      JSON.stringify(req.payload),
      "changes" in req ? JSON.stringify(req.changes) : null,
      requestedBy,
    ],
  );
  const id = rows[0]!.id;
  // 알림에는 개인정보 없이 번호와 종류만.
  await notify(c, "pending_approval", { approvalId: id, type: req.type });
  await audit(c, "approval_requested", requestedBy, { approvalId: id, type: req.type, ...("targetId" in req ? { [req.type.startsWith("customer_") ? "customerId" : req.type.startsWith("product_") ? "productId" : "provisionId"]: req.targetId } : {}), ...extra });
  return id;
}

export interface ApprovalRow {
  id: number;
  type: string;
  target_id: string | null;
  payload: unknown;
  changes: Changes | ProvisionChanges | null;
  status: "pending" | "approved" | "rejected" | "cancelled";
  requested_by: string;
  requested_at: Date;
  decided_by: string | null;
  decided_at: Date | null;
  decision_note: string | null;
  applied_result: unknown;
}

/**
 * 승인한 요청을 실제로 반영한다(요청을 잠근 트랜잭션 안에서).
 * 요청 뒤 고객이 바뀌었거나 지워졌으면 반영하지 않고 까닭을 돌려준다. 책임자는 거부하고 다시 요청받으면 된다.
 * 엑셀 올리기는 반영할 숫자가 달라졌으면 새 숫자를 돌려주고, 책임자가 그 숫자를 보고 다시 승인하면(expected) 반영한다.
 */
export async function applyApproval(c: Client, a: ApprovalRow, actor: string, today: string, allowDuplicate: boolean, expected?: ImportSummary): Promise<Record<string, unknown>> {
  switch (a.type) {
    case "customer_add": {
      // 담당자의 allowDuplicate는 담당자가 본 '지원' 고객에 대한 것이라, 승인할 때는 모든 고객과 다시 비교한다.
      const p = a.payload as { customer: CustomerFields };
      if (!allowDuplicate) {
        const dups = await findDuplicates(c, p.customer.name, p.customer.birth);
        if (dups.length) throw duplicateError(dups);
      }
      const id = await insertCustomer(c, p.customer, actor);
      return { customerId: id };
    }
    case "customer_update": {
      const id = Number(a.target_id);
      const p = a.payload as { version: string; rest?: string };
      const cur = await lockCustomer(c, id);
      if (!cur) throw targetGone();
      // 요청한 뒤 비고만 바뀌었으면 반영한다. 요청에는 비고가 없으니 그 비고는 그대로 남는다.
      if (cur.version !== p.version && (!p.rest || digestWithoutNote(fieldsOf(cur)) !== p.rest)) throw changedSince();
      const changes = (a.changes ?? {}) as Changes;
      if ((changes.name || changes.birth) && !allowDuplicate) {
        const name = (changes.name?.to as string | undefined) ?? cur.name;
        const birth = changes.birth ? (changes.birth.to as string | null) : cur.birth;
        const dups = await findDuplicates(c, name, birth, { exceptId: id });
        if (dups.length) throw duplicateError(dups);
      }
      await updateCustomer(c, id, changes, actor);
      return { customerId: id, fields: Object.keys(changes) };
    }
    case "customer_delete": {
      const id = Number(a.target_id);
      const p = a.payload as { version: string };
      const cur = await lockCustomer(c, id);
      if (!cur) throw targetGone();
      if (cur.version !== p.version) throw changedSince();
      await deleteCustomer(c, id);
      return { customerId: id };
    }
    case "customer_bulk_upload": {
      const p = a.payload as BulkPayload;
      await c.query("LOCK TABLE customers IN SHARE ROW EXCLUSIVE MODE");
      const plan = await planBulkRequest(c, p, today);
      // 책임자가 마지막으로 본 숫자 하나와만 견준다(새 숫자를 보고 승인했으면 요청할 때의 숫자로 돌아와도 다시 묻는다).
      if (!sameSummary(plan.summary, expected ?? p.summary)) {
        throw new HttpError(409, "PREVIEW_STALE", "요청한 뒤 고객 정보가 바뀌어 결과가 달라졌어요. 새 숫자를 보고 다시 승인하거나 거부해 주세요.", { summary: plan.summary, stop: stopView(plan) });
      }
      return await applyImport(c, plan, p.mode, actor);
    }
    default:
      throw new HttpError(400, "UNSUPPORTED_APPROVAL", "이 화면에서 처리할 수 없는 요청이에요.");
  }
}

const targetGone = () => new HttpError(409, "TARGET_GONE", "요청한 고객이 이미 지워졌어요. 거부해 주세요.");
const changedSince = () => new HttpError(409, "STALE", "요청한 뒤에 이 고객이 고쳐졌어요. 거부하고, 바뀐 내용을 보고 다시 요청하게 해 주세요.");

export interface BulkPayload {
  rows: ImportRow[];
  mode: ImportMode;
  summary: ImportSummary;
  stop?: StopView[];
}

/**
 * 담당자의 엑셀 올리기 요청을 지금 고객과 다시 맞춰 본다(승인과 승인 화면의 미리 보기가 같은 규칙).
 * 여러 줄 올리기는 담당자만 승인 요청을 하므로 담당자 규칙으로 계획한다.
 * stop이 없으면 상태·구분·분류를 읽지 않던 때(#35 전)의 요청이라, 책임자와 담당자가 그때 본 결과로 계획한다.
 */
export function planBulkRequest(db: Queryable, p: BulkPayload, today: string) {
  return planImport(db, p.rows, p.mode, today, { staff: true, ignoreHidden: p.stop === undefined });
}

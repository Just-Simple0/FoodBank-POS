import { Router } from "express";
import { z } from "zod";
import { audit, type UserRow } from "../access.js";
import { checkSameStaff, counterSeen, openRecordSlot } from "../counter-store.js";
import type { Client, Pool } from "../db.js";
import { withTx } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, type AccessDeps } from "../gate.js";
import { idParam, list, rowId, rowIdText } from "../input.js";
import { dayKey, kstDate, periodKey, quarterKey } from "../kst.js";
import { categoryViolations, fromTenths, POINT_LIMIT, toTenths, type Violation } from "../points.js";
import { requestApproval, type ProvisionSummary, type SwapSummary } from "../customer-store.js";
import {
  applyDelete,
  applyEdit,
  applyLifeloveAdd,
  applyLifeloveCancel,
  checkHandler,
  checkLifeloveAdd,
  checkNewCustomer,
  checkNewCustomerLimits,
  checkSwap,
  checkSwapLifelove,
  checkVisible,
  handlerNameSql,
  loadTarget,
  lockProductRows,
  planChanges,
  provisionStale,
  refuseSecondRequest,
  type ProductRef,
  type ProvisionTarget,
} from "../provision-store.js";
import { MAX_LINES, MAX_QTY, provisionNote } from "../provision-input.js";
import { text } from "../text.js";
import { lifeloveInQuarter, monthVisit } from "./customers.js";
import { loadPolicies } from "./products.js";

/** 교환할 수 있는 기간(제공한 때부터) */
const EXCHANGE_DAYS = 50;
const LIMIT_TENTHS = POINT_LIMIT * 10;

const quantity = z.number().int().min(1).max(MAX_QTY);
/** 화면이 보여 주고 확인받은 분류 한도 초과 목록. 그사이 정책이 바뀌어 목록이 달라지면 다시 묻는다. */
const seenViolation = z.union([
  z.object({ category: z.string().max(200), mode: z.literal("category"), limit: z.number(), quantity: z.number() }),
  z.object({ category: z.string().max(200), mode: z.literal("price"), limit: z.number(), price: z.number(), quantity: z.number() }),
]);
const confirmSchema = z
  .object({ categoryLimits: list(seenViolation, 0, 500).default([]), lifeloveRepeat: z.boolean().default(false) })
  .default({});

const violationKey = (v: Violation) => JSON.stringify([v.category, v.mode, v.mode === "price" ? v.price : null, v.limit, v.quantity]);
/** 지금 경고가 확인받은 목록과 똑같은지(순서는 보지 않는다). */
function sameViolations(now: readonly Violation[], seen: readonly Violation[]): boolean {
  if (now.length !== seen.length) return false;
  const a = now.map(violationKey).sort();
  const b = seen.map(violationKey).sort();
  return a.every((k, i) => k === b[i]);
}

const createBody = z.object({
  requestId: z.string().uuid(),
  customerId: rowId,
  items: list(z.object({ productId: rowId, quantity }), 1, MAX_LINES),
  lifelove: z.boolean().default(false),
  note: provisionNote.default(""),
  /** 창구의 대기에서 기록할 때 화면이 보고 있던 것(창구 함께 보기). */
  counter: counterSeen.optional(),
  confirm: confirmSchema,
});

const exchangeBody = z.object({
  version: z.number().int().min(0),
  items: list(
    z.union([
      z.object({ productId: rowId, quantity }).strict(),
      // 상품이 지워져 상품 id가 없는 원래 품목을 그대로 두고 싶을 때
      z.object({ originalItemId: rowId, quantity }).strict(),
    ]),
    1,
    MAX_LINES,
  ),
  /** 보내면 비고를 이 값으로 고친다(빈 글자는 지우기). 보내지 않으면 그대로. */
  note: provisionNote.optional(),
  confirm: confirmSchema,
});


const editBody = z.object({
  version: z.number().int().min(0),
  customerId: rowId.optional(),
  /** 고객을 맞바꿀 제공(같은 달). customerId 대신 보낸다. */
  swapWith: z.object({ id: rowId, version: z.number().int().min(0) }).optional(),
  handledBy: text().pipe(z.string().trim().max(100)).optional(),
  /** 바꿀 고객이 이 분기에 이미 생명사랑을 받았다는 경고를 화면에서 확인했는지. */
  confirm: z.object({ lifeloveRepeat: z.boolean().default(false) }).default({}),
}).refine((b) => !(b.customerId !== undefined && b.swapWith), { message: "고객 바꾸기와 맞바꾸기를 함께 보낼 수 없어요.", path: ["swapWith"] });
const versionBody = z.object({ version: z.number().int().min(0) });
const lifeloveAddBody = versionBody.extend({
  /** 그 고객이 그 분기에 이미 생명사랑을 받았다는 경고를 화면에서 확인했는지. */
  confirm: z.object({ lifeloveRepeat: z.boolean().default(false) }).default({}),
});

interface Line {
  productId: number | null;
  name: string;
  category: string;
  priceTenths: number;
  quantity: number;
}

function lineView(l: Line) {
  return { productId: l.productId, name: l.name, category: l.category, price: fromTenths(l.priceTenths), quantity: l.quantity };
}

const sumTenths = (lines: readonly Line[]) => lines.reduce((s, l) => s + l.priceTenths * l.quantity, 0);

/** 같은 상품의 수량을 더한다. 줄을 나눠 보내도 한 상품은 999개를 넘을 수 없다. */
function addQty(m: Map<number, number>, id: number, q: number) {
  const total = (m.get(id) ?? 0) + q;
  if (total > MAX_QTY) throw new HttpError(400, "QTY_OVER", `한 상품은 ${MAX_QTY}개까지만 담을 수 있어요.`, { max: MAX_QTY });
  m.set(id, total);
}

/** 같은 상품 줄은 하나로 합친다(수량 더하기). */
function mergeByProduct<T extends { productId: number; quantity: number }>(items: readonly T[]): Map<number, number> {
  const m = new Map<number, number>();
  for (const it of items) addQty(m, it.productId, it.quantity);
  return m;
}

/** 품목에 넣을 상품 줄을 잠근다(lockProductRows). 그사이 지워진 상품은 PRODUCT_GONE으로 알린다. */
async function lockProducts(c: Client, ids: readonly number[]): Promise<Map<number, ProductRef>> {
  const found = await lockProductRows(c, ids);
  const gone = ids.filter((id) => !found.has(id));
  if (gone.length) throw new HttpError(409, "PRODUCT_GONE", "지워진 상품이 있어요. 목록에서 빼고 다시 해 주세요.", { productIds: gone });
  return found;
}

async function productLines(c: Client, qty: Map<number, number>): Promise<Line[]> {
  if (qty.size === 0) return [];
  const ids = [...qty.keys()];
  const found = await lockProducts(c, ids);
  return ids.map((id) => {
    const p = found.get(id)!;
    return { productId: id, name: p.name, category: p.category, priceTenths: toTenths(p.price), quantity: qty.get(id)! };
  });
}

function checkLimit(totalTenths: number) {
  if (totalTenths > LIMIT_TENTHS) {
    throw new HttpError(409, "POINTS_OVER", `합계가 ${POINT_LIMIT}점을 넘어요.`, { total: fromTenths(totalTenths), limit: POINT_LIMIT });
  }
}

/** 확인이 필요한 경고. 하나라도 확인 안 받았으면 모두 함께 돌려준다(화면에서 한 번에 묻게). */
function requireConfirm(
  warnings: { violations: Violation[]; lifeloveRepeat: string | null },
  confirm: { categoryLimits: readonly Violation[]; lifeloveRepeat: boolean },
) {
  const needCat = warnings.violations.length > 0 && !sameViolations(warnings.violations, confirm.categoryLimits);
  const needLife = warnings.lifeloveRepeat !== null && !confirm.lifeloveRepeat;
  if (needCat || needLife) {
    throw new HttpError(409, "CONFIRM_REQUIRED", "확인이 필요한 내용이 있어요.", {
      violations: warnings.violations,
      lifeloveRepeat: warnings.lifeloveRepeat ? { quarter: warnings.lifeloveRepeat } : null,
    });
  }
}

interface ProvisionRow {
  id: number;
  customer_id: number | null;
  customer_name: string;
  total: string;
  provided_at: Date;
  handled_by: string | null;
  lifelove: boolean;
  quarter_key: string | null;
  updated_at: Date | null;
  updated_by: string | null;
  version: number;
  note: string;
}
const PROVISION_COLS = "id, customer_id, customer_name, total, provided_at, handled_by, lifelove, quarter_key, updated_at, updated_by, version, note";

interface ItemRow {
  id: number;
  provision_id: number;
  product_id: number | null;
  name: string;
  category: string;
  price: string;
  quantity: number;
}

async function loadItems(db: Pick<Pool, "query">, provisionIds: number[]): Promise<Map<number, ItemRow[]>> {
  const m = new Map<number, ItemRow[]>();
  if (!provisionIds.length) return m;
  const { rows } = await db.query<ItemRow>(
    "SELECT id, provision_id, product_id, name, category, price, quantity FROM provision_items WHERE provision_id = ANY($1::bigint[]) ORDER BY id",
    [provisionIds],
  );
  for (const r of rows) {
    const list = m.get(r.provision_id) ?? [];
    list.push(r);
    m.set(r.provision_id, list);
  }
  return m;
}

function provisionView(p: ProvisionRow, items: ItemRow[], exchanges = 0) {
  return {
    id: p.id,
    customerId: p.customer_id,
    customerName: p.customer_name,
    total: Number(p.total),
    providedAt: p.provided_at.toISOString(),
    handledBy: p.handled_by,
    lifelove: p.lifelove,
    quarter: p.quarter_key,
    updatedAt: p.updated_at?.toISOString() ?? null,
    version: p.version,
    note: p.note,
    exchanges,
    items: items.map((i) => ({
      id: i.id,
      productId: i.product_id,
      name: i.name,
      category: i.category,
      price: Number(i.price),
      quantity: i.quantity,
    })),
  };
}

async function insertItems(c: Client, provisionId: number, lines: readonly Line[]) {
  await c.query(
    `INSERT INTO provision_items(provision_id, product_id, name, category, price, quantity)
     SELECT $1, * FROM unnest($2::bigint[], $3::text[], $4::text[], $5::numeric[], $6::int[])`,
    [
      provisionId,
      lines.map((l) => l.productId),
      lines.map((l) => l.name),
      lines.map((l) => l.category),
      lines.map((l) => fromTenths(l.priceTenths)),
      lines.map((l) => l.quantity),
    ],
  );
}

type Access = { user: UserRow };
const isManager = (a: Access) => a.user.role === "manager";
/** 담당자는 지원 중인 고객만 본다(설계 3장). 고객이 지워졌으면(없음) 책임자만. */
const visibleTo = (a: Access, status: string | undefined) => isManager(a) || status === "지원";
const notFound = () => new HttpError(404, "CUSTOMER_NOT_FOUND", "고객을 찾지 못했어요.");

/** 상품이 그사이 지워져 품목을 넣지 못하면(외래 키) PRODUCT_GONE으로 알린다. */
function productGone(err: unknown): never {
  if ((err as { code?: string }).code === "23503") {
    throw new HttpError(409, "PRODUCT_GONE", "지워진 상품이 있어요. 목록에서 빼고 다시 해 주세요.");
  }
  throw err;
}

export function provisionsRouter(pool: Pool, deps: AccessDeps, now: () => Date): Router {
  const r = Router();
  r.use(requireAccess(deps));

  r.post("/", async (req, res) => {
    const body = createBody.parse(req.body);
    const me = req.access!;
    checkSameStaff(body.counter?.by, me.user.id);
    const result = await withTx(pool, async (c) => {
      // 같은 요청 번호가 다른 고객으로 동시에 들어와도 차례로 보게 요청 번호별로 줄을 세운다.
      await c.query("SELECT pg_advisory_xact_lock(hashtext('provision-request:' || $1))", [body.requestId]);
      // 같은 고객을 두 자리에서 동시에 제공하지 않게 고객 줄을 잠근다(월 1회 검사가 겹치지 않게).
      const cust = await c.query<{ id: number; name: string; birth: string | null; status: string }>(
        "SELECT id, name, birth, status FROM customers WHERE id = $1 FOR UPDATE",
        [body.customerId],
      );
      const customer = cust.rows[0];
      if (!customer) throw notFound();
      // 담당자에게는 지원 중이 아닌 고객이 있는지도 모르게 한다(설계 3장). 다시 보낸 요청이어도 먼저 본다.
      if (customer.status !== "지원" && !isManager(me)) throw notFound();

      // 같은 요청이 다시 온 것(두 번 누름, 응답을 못 받아 다시 보냄)이면 처음 기록을 돌려준다.
      const dup = await c.query<ProvisionRow>(`SELECT ${PROVISION_COLS} FROM provisions WHERE request_id = $1`, [body.requestId]);
      if (dup.rows[0]) {
        if (dup.rows[0].customer_id !== body.customerId) throw new HttpError(409, "REQUEST_REUSED", "요청 번호가 겹쳤어요. 다시 시도해 주세요.");
        const items = await loadItems(c, [dup.rows[0].id]);
        return { status: 200, provision: provisionView(dup.rows[0], items.get(dup.rows[0].id) ?? []) };
      }
      // 이미 기록했다가 다른 자리에서 지운 요청이면 다시 기록하지 않는다.
      const gone = await c.query("SELECT 1 FROM deleted_provision_requests WHERE request_id = $1", [body.requestId]);
      if (gone.rowCount) throw new HttpError(409, "REQUEST_DELETED", "이 제공은 기록된 뒤 다른 자리에서 지워졌어요. 통계에서 제공 내역을 확인해 주세요.");

      if (customer.status !== "지원") {
        // 여기까지 오면 책임자다. 책임자에게만 상태를 알린다.
        throw new HttpError(409, "CUSTOMER_NOT_SUPPORTED", `지원 중인 고객이 아니에요(${customer.status}).`);
      }

      const at = now();
      const kd = kstDate(at);
      const wanted = mergeByProduct(body.items);
      // 다른 자리에서 이미 기록했으면 '이번 달에 받음'보다 누가 기록했는지를 먼저 알린다.
      const slot = await openRecordSlot(c, { customerId: customer.id, seen: body.counter, productIds: [...wanted.keys()], by: me.user.id, at });
      const visited = await monthVisit(c, customer.id, at);
      if (visited) throw new HttpError(409, "MONTHLY_LIMIT", "이번 달에 이미 받아 간 고객이에요.", { visitDate: visited });

      const lines = await productLines(c, wanted);
      const total = sumTenths(lines);
      await slot?.check({ quantities: wanted, lifelove: body.lifelove, totalTenths: total });
      checkLimit(total);

      const quarter = quarterKey(kd);
      const violations = categoryViolations(lines, await loadPolicies(c));
      const lifeloveRepeat = body.lifelove && (await lifeloveInQuarter(c, customer.id, quarter)) ? quarter : null;
      requireConfirm({ violations, lifeloveRepeat }, body.confirm);

      const ins = await c.query<ProvisionRow>(
        `INSERT INTO provisions(customer_id, customer_name, customer_birth, total, provided_at, handled_by, handled_by_user_id, lifelove, quarter_key, request_id, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING ${PROVISION_COLS}`,
        [customer.id, customer.name, customer.birth, fromTenths(total), at, me.user.tailscale_login, me.user.id, body.lifelove, quarter, body.requestId, body.note],
      );
      const p = ins.rows[0]!;
      await insertItems(c, p.id, lines).catch(productGone);
      await c.query(
        `INSERT INTO visits(customer_id, visit_date, period_key, created_at, created_by, source)
         VALUES ($1, $2, $3, $4, $5, 'app')
         ON CONFLICT (customer_id, visit_date) WHERE customer_id IS NOT NULL DO NOTHING`,
        [customer.id, dayKey(kd), periodKey(kd), at, me.user.tailscale_login],
      );
      await slot?.finish(p.id);
      // 감사 기록에는 id와 점수만 남긴다(이름 등 개인정보 없음).
      await audit(c, "provision_created", me.user.tailscale_login, {
        provision_id: p.id,
        customer_id: customer.id,
        total: fromTenths(total),
        lines: lines.length,
        lifelove: body.lifelove,
        // 비고 내용은 남기지 않고 적었는지만(고칠 때는 전후 값을 따로 남긴다).
        note: body.note !== "" || undefined,
        confirmed: violations.length > 0 || lifeloveRepeat !== null ? { violations: violations.length, lifelove_repeat: lifeloveRepeat !== null } : undefined,
      });
      const items = await loadItems(c, [p.id]);
      return { status: 201, provision: provisionView(p, items.get(p.id) ?? []) };
    });
    res.status(result.status).json({ provision: result.provision });
  });

  // 교환할 수 있는(최근 50일) 이 고객의 제공 목록. 최근 것부터.
  r.get("/exchangeable", async (req, res) => {
    const { customerId } = z.object({ customerId: rowIdText }).parse(req.query);
    const cust = await pool.query<{ status: string }>("SELECT status FROM customers WHERE id = $1", [customerId]);
    if (!visibleTo(req.access!, cust.rows[0]?.status)) throw notFound();
    // 목록(합계·버전)과 품목을 한 시점에서 읽는다. 그사이 다른 자리에서 교환해도 섞이지 않게.
    const { rows, items } = await withTx(pool, async (c) => {
      await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const { rows } = await c.query<ProvisionRow & { exchanges: number }>(
        `SELECT ${PROVISION_COLS},
                (SELECT count(*) FROM provision_exchanges e WHERE e.provision_id = p.id) AS exchanges
           FROM provisions p
          WHERE customer_id = $1 AND provided_at >= $2::timestamptz - make_interval(days => $3)
          ORDER BY provided_at DESC
          LIMIT 20`,
        [customerId, now(), EXCHANGE_DAYS],
      );
      return { rows, items: await loadItems(c, rows.map((p) => p.id)) };
    });
    res.json({ provisions: rows.map((p) => provisionView(p, items.get(p.id) ?? [], p.exchanges)), days: EXCHANGE_DAYS });
  });

  r.post("/:id/exchange", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = exchangeBody.parse(req.body);
    const me = req.access!;
    const out = await withTx(pool, async (c) => {
      const { rows } = await c.query<ProvisionRow>(`SELECT ${PROVISION_COLS} FROM provisions WHERE id = $1 FOR UPDATE`, [id]);
      const p = rows[0];
      if (!p) throw new HttpError(404, "PROVISION_NOT_FOUND", "제공 기록을 찾지 못했어요.");
      if (!isManager(me)) {
        const cust = p.customer_id === null ? undefined : (await c.query<{ status: string }>("SELECT status FROM customers WHERE id = $1", [p.customer_id])).rows[0];
        if (!visibleTo(me, cust?.status)) throw new HttpError(404, "PROVISION_NOT_FOUND", "제공 기록을 찾지 못했어요.");
      }
      const at = now();
      if (at.getTime() - p.provided_at.getTime() > EXCHANGE_DAYS * 24 * 60 * 60 * 1000) {
        throw new HttpError(409, "EXCHANGE_WINDOW", `제공한 지 ${EXCHANGE_DAYS}일이 지나 교환할 수 없어요.`);
      }
      if (p.version !== body.version) {
        throw new HttpError(409, "STALE", "그사이 다른 자리에서 이 제공을 바꿨어요. 목록을 새로 불러와 주세요.");
      }
      const original = (await loadItems(c, [id])).get(id) ?? [];
      const fromLines: Line[] = original.map((i) => ({
        productId: i.product_id,
        name: i.name,
        category: i.category,
        priceTenths: toTenths(i.price),
        quantity: i.quantity,
      }));

      // 원래 품목에 있던 상품은 그때의 이름·분류·단가를 그대로 쓰고, 새로 넣은 상품은 지금 정보를 쓴다.
      const byOriginalProduct = new Map<number, ItemRow>();
      for (const i of original) if (i.product_id !== null && !byOriginalProduct.has(i.product_id)) byOriginalProduct.set(i.product_id, i);
      const byOriginalId = new Map(original.map((i) => [i.id, i]));

      const keep = new Map<number, number>(); // originalItemId → 수량
      const prodQty = new Map<number, number>(); // productId → 수량
      for (const it of body.items) {
        if ("originalItemId" in it) {
          const o = byOriginalId.get(it.originalItemId);
          if (!o) throw new HttpError(400, "BAD_ITEM", "이 제공에 없는 품목이에요.");
          if (o.product_id !== null) addQty(prodQty, o.product_id, it.quantity);
          else addQty(keep, o.id, it.quantity);
        } else {
          addQty(prodQty, it.productId, it.quantity);
        }
      }
      // 남길 상품과 새로 넣을 상품을 품목을 바꾸기 전에 먼저 잠근다(상품 지우기와 잠금 순서를 맞춘다).
      await lockProducts(c, [...prodQty.keys()]);
      const newProducts = new Map([...prodQty].filter(([pid]) => !byOriginalProduct.has(pid)));
      const fresh = await productLines(c, newProducts);
      const freshById = new Map(fresh.map((l) => [l.productId!, l]));
      const toLines: Line[] = [];
      for (const [pid, q] of prodQty) {
        const o = byOriginalProduct.get(pid);
        toLines.push(
          o ? { productId: pid, name: o.name, category: o.category, priceTenths: toTenths(o.price), quantity: q } : freshById.get(pid)!,
        );
      }
      for (const [oid, q] of keep) {
        const o = byOriginalId.get(oid)!;
        // 지워진 상품은 더 내줄 수 없으니 원래 수량까지만 남길 수 있다.
        if (q > o.quantity) throw new HttpError(400, "KEPT_OVER", `${o.name}은(는) 지워진 상품이라 원래 수량(${o.quantity}개)보다 늘릴 수 없어요.`);
        toLines.push({ productId: null, name: o.name, category: o.category, priceTenths: toTenths(o.price), quantity: q });
      }

      const fromTotal = toTenths(p.total);
      const toTotal = sumTenths(toLines);
      // 비고는 보냈을 때만 고친다. 품목은 그대로 두고 비고만 고칠 수도 있다(이때는 교환 기록을 남기지 않는다).
      const nextNote = body.note ?? p.note;
      const noteChanged = nextNote !== p.note;
      const itemsChanged = !sameLines(fromLines, toLines);
      if (!itemsChanged && !noteChanged) throw new HttpError(409, "NO_CHANGE", "바뀐 품목이나 비고가 없어요.");

      let upd: ProvisionRow;
      if (itemsChanged) {
        if (toTotal < fromTotal) {
          throw new HttpError(409, "BELOW_ORIGINAL", "교환 후 합계가 원래 합계보다 적을 수 없어요.", {
            original: fromTenths(fromTotal),
            total: fromTenths(toTotal),
          });
        }
        checkLimit(toTotal);
        requireConfirm({ violations: categoryViolations(toLines, await loadPolicies(c)), lifeloveRepeat: null }, body.confirm);

        await c.query("DELETE FROM provision_items WHERE provision_id = $1", [id]);
        await insertItems(c, id, toLines).catch(productGone);
        upd = (
          await c.query<ProvisionRow>(
            `UPDATE provisions SET total = $2, note = $5, updated_at = $3, updated_by = $4, version = version + 1 WHERE id = $1 RETURNING ${PROVISION_COLS}`,
            [id, fromTenths(toTotal), at, me.user.tailscale_login, nextNote],
          )
        ).rows[0]!;
        await c.query(
          `INSERT INTO provision_exchanges(provision_id, at, by, by_user_id, from_items, to_items, from_total, to_total)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            id,
            at,
            me.user.tailscale_login,
            me.user.id,
            JSON.stringify(fromLines.map(lineView)),
            JSON.stringify(toLines.map(lineView)),
            fromTenths(fromTotal),
            fromTenths(toTotal),
          ],
        );
        await audit(c, "provision_exchanged", me.user.tailscale_login, {
          provision_id: id,
          from_total: fromTenths(fromTotal),
          to_total: fromTenths(toTotal),
        });
      } else {
        upd = (
          await c.query<ProvisionRow>(
            `UPDATE provisions SET note = $2, updated_at = $3, updated_by = $4, version = version + 1 WHERE id = $1 RETURNING ${PROVISION_COLS}`,
            [id, nextNote, at, me.user.tailscale_login],
          )
        ).rows[0]!;
      }
      if (noteChanged) {
        // 비고를 고친 기록: 누가(행위자)·언제(시각)와 이전 값·새 값.
        await audit(c, "provision_note_changed", me.user.tailscale_login, { provision_id: id, from: p.note, to: nextNote });
      }
      const exch = await c.query<{ n: number }>("SELECT count(*) AS n FROM provision_exchanges WHERE provision_id = $1", [id]);
      const items = await loadItems(c, [id]);
      return provisionView(upd, items.get(id) ?? [], exch.rows[0]!.n);
    });
    res.json({ provision: out });
  });

  // ── 통계 화면의 고치기·지우기(6단계). 책임자는 바로, 담당자는 승인 요청(예전 앱과 같음). ──

  /** 승인 화면에 보일 요약(이름·제공일시). 감사 기록에는 남기지 않는다. */
  const summaryOf = (t: ProvisionTarget, newName?: string): ProvisionSummary => ({
    customerName: t.customer_name,
    providedAt: t.provided_at.toISOString(),
    ...(newName !== undefined ? { newCustomerName: newName } : {}),
  });

  /** 맞바꿀 상대 제공. 판 번호는 승인할 때 다시 보고, 나머지는 승인 화면에 보인다. */
  const swapSummary = async (c: Client, o: ProvisionTarget): Promise<SwapSummary> => ({
    id: o.id,
    version: o.version,
    providedAt: o.provided_at.toISOString(),
    lifelove: o.lifelove,
    total: Number(o.total),
    items: (await c.query<{ name: string; quantity: number }>("SELECT name, quantity FROM provision_items WHERE provision_id = $1 ORDER BY id", [o.id])).rows,
  });

  /** 처리자를 바꾸는 요청의 요약에 넣을 이름. 요청한 뒤 직원 이름을 바꾸면 보여 줄 때 지금 이름으로 바꾼다(approvals.ts의 withHandlerNames). */
  const handlerNames = async (c: Client, from: string | null, to: string) => {
    const { rows } = await c.query<{ name: string | null }>(`SELECT ${handlerNameSql("$1::text")} AS name`, [from]);
    return { ...(rows[0]?.name ? { handlerName: rows[0].name } : {}), newHandlerName: to };
  };

  // 고객·처리자 고치기. swapWith를 보내면 같은 달의 다른 제공과 고객을 맞바꾼다(#21). 처리자는 비우면 그대로, 바꿀 때는 직원 명단에 있는 사람으로만.
  r.patch("/:id", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = editBody.parse(req.body);
    const me = req.access!;
    const manager = isManager(me);
    const out = await withTx(pool, async (c) => {
      // 담당자는 요청만 남기므로 잠그지 않는다(실제 반영은 승인할 때 다시 확인).
      const { target, other, customers } = await loadTarget(c, id, { newCustomerId: body.customerId, swapId: body.swapWith?.id, lock: manager });
      checkVisible(manager, target, customers);
      if (target.version !== body.version) throw provisionStale();
      const swap = body.swapWith && { version: body.swapWith.version, ...checkSwap(manager, target, other, body.swapWith.version, customers) };
      const changes = planChanges(target, swap ? { ...body, customerId: swap.to.id } : body);
      if (!manager) await refuseSecondRequest(c, id, swap?.other.id);
      const next = swap ? swap.to : changes.customerId ? checkNewCustomer(manager, changes.customerId.to, customers) : undefined;
      const handler = changes.handledBy ? await checkHandler(c, changes.handledBy.to) : undefined;
      if (!manager) {
        // 새 고객의 한 달 한 번·분기 생명사랑은 요청할 때 먼저 보고(바로 알리려고), 승인할 때 다시 본다.
        const limits = swap
          ? await checkSwapLifelove(c, target, swap.other, swap, body.confirm.lifeloveRepeat)
          : next
            ? await checkNewCustomerLimits(c, target, next.id, body.confirm.lifeloveRepeat)
            : { lifeloveRepeat: null };
        const approvalId = await requestApproval(
          c,
          {
            type: "provision_update",
            targetId: id,
            payload: {
              version: target.version,
              summary: { ...summaryOf(target, next?.name), ...(handler ? await handlerNames(c, target.handled_by, handler.name) : {}) },
              ...(swap ? { swap: await swapSummary(c, swap.other) } : {}),
              // 확인받은 경고만 남긴다. 승인하는 책임자 화면에도 보인다.
              ...(limits.lifeloveRepeat !== null ? { confirm: { lifeloveRepeat: true } } : {}),
            },
            changes,
          },
          me.user.tailscale_login,
        );
        return { status: 202, body: { approval: { id: approvalId } } };
      }
      const result = await applyEdit(c, target, customers, changes, me.user.tailscale_login, now(), { confirmLifelove: body.confirm.lifeloveRepeat, swap });
      await audit(c, "provision_update", me.user.tailscale_login, result);
      return { status: 200, body: { provision: { id, version: result.version } } };
    });
    res.status(out.status).json(out.body);
  });

  r.post("/:id/delete", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { version } = versionBody.parse(req.body);
    const me = req.access!;
    const manager = isManager(me);
    const out = await withTx(pool, async (c) => {
      const { target, customers } = await loadTarget(c, id, { lock: manager });
      checkVisible(manager, target, customers);
      if (target.version !== version) throw provisionStale();
      if (!manager) {
        await refuseSecondRequest(c, id);
        const approvalId = await requestApproval(
          c,
          { type: "provision_delete", targetId: id, payload: { version, summary: summaryOf(target) } },
          me.user.tailscale_login,
        );
        return { status: 202, body: { approval: { id: approvalId } } };
      }
      const result = await applyDelete(c, target, now());
      await audit(c, "provision_delete", me.user.tailscale_login, result);
      return { status: 200, body: { deleted: { id } } };
    });
    res.status(out.status).json(out.body);
  });

  // 창구에서 빠뜨린 생명사랑 표시 붙이기(#110). 제공일시·방문·처리자·품목은 그대로 둔다.
  r.post("/:id/lifelove-add", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { version, confirm } = lifeloveAddBody.parse(req.body);
    const me = req.access!;
    const manager = isManager(me);
    const out = await withTx(pool, async (c) => {
      const { target, customers } = await loadTarget(c, id, { lock: manager });
      checkVisible(manager, target, customers);
      if (target.version !== version) throw provisionStale();
      if (!manager) {
        await refuseSecondRequest(c, id);
        // 겹치는지는 요청할 때 먼저 보고(바로 물으려고), 승인할 때 다시 본다.
        const { lifeloveRepeat } = await checkLifeloveAdd(c, target, confirm.lifeloveRepeat);
        const approvalId = await requestApproval(
          c,
          {
            type: "lifelove_add",
            targetId: id,
            payload: { version, summary: summaryOf(target), ...(lifeloveRepeat !== null ? { confirm: { lifeloveRepeat: true as const } } : {}) },
          },
          me.user.tailscale_login,
        );
        return { status: 202, body: { approval: { id: approvalId } } };
      }
      const result = await applyLifeloveAdd(c, target, me.user.tailscale_login, now(), confirm.lifeloveRepeat);
      await audit(c, "lifelove_add", me.user.tailscale_login, result);
      return { status: 200, body: { provision: { id, version: result.version } } };
    });
    res.status(out.status).json(out.body);
  });

  // 생명사랑 표시 떼기(예전 앱의 '생명사랑 내역 삭제'). 제공 기록은 남는다.
  r.post("/:id/lifelove-cancel", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { version } = versionBody.parse(req.body);
    const me = req.access!;
    const manager = isManager(me);
    const out = await withTx(pool, async (c) => {
      const { target, customers } = await loadTarget(c, id, { lock: manager });
      checkVisible(manager, target, customers);
      if (target.version !== version) throw provisionStale();
      if (!target.lifelove) throw new HttpError(409, "NOT_LIFELOVE", "생명사랑으로 제공한 기록이 아니에요.");
      if (!manager) {
        await refuseSecondRequest(c, id);
        const approvalId = await requestApproval(
          c,
          { type: "lifelove_delete", targetId: id, payload: { version, summary: summaryOf(target) } },
          me.user.tailscale_login,
        );
        return { status: 202, body: { approval: { id: approvalId } } };
      }
      const result = await applyLifeloveCancel(c, target, me.user.tailscale_login, now());
      await audit(c, "lifelove_cancel", me.user.tailscale_login, { ...result, customerId: target.customer_id });
      return { status: 200, body: { provision: { id, version: result.version } } };
    });
    res.status(out.status).json(out.body);
  });

  return r;
}

function lineKey(l: Line) {
  return `${l.productId ?? `x:${l.name}:${l.category}`}:${l.priceTenths}`;
}

function sameLines(a: readonly Line[], b: readonly Line[]): boolean {
  const qty = (ls: readonly Line[]) => {
    const m = new Map<string, number>();
    for (const l of ls) m.set(lineKey(l), (m.get(lineKey(l)) ?? 0) + l.quantity);
    return m;
  };
  const ma = qty(a);
  const mb = qty(b);
  if (ma.size !== mb.size) return false;
  for (const [k, v] of ma) if (mb.get(k) !== v) return false;
  return true;
}

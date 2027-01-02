import { createHash } from "node:crypto";
import express, { Router, type Request } from "express";
import { z } from "zod";
import { audit, notifyRequester } from "../access.js";
import { assertNoBlocked, batchDone, batchRequestId, batchRows, parseBatch, type BlockedRow } from "../batch.js";
import { chosungPattern, chosungSql } from "../chosung.js";
import { requestApproval } from "../customer-store.js";
import { tidyName, tidyNameSql } from "../customer-data.js";
import type { Pool, Queryable } from "../db.js";
import { readSnapshot, withTx } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, requireManager, type AccessDeps } from "../gate.js";
import { idParam, list } from "../input.js";
import { CATEGORY_MAX, COLUMN, diffProduct, productInput, tidyBarcode, type ProductFields } from "../product-data.js";
import { text } from "../text.js";
import {
  applyProductImport,
  planProductImport,
  productImportBody,
  productImportChanges,
  productPlanView,
  productSummarySchema,
  sameProductSummary,
} from "../product-import.js";
import { isEan13 } from "../points.js";
import { stillManager } from "../still-manager.js";
import { storeBarcodeMaker } from "../store-barcode.js";

interface ProductRow {
  id: number;
  name: string;
  category: string;
  price: string;
  barcode: string | null;
}

const PRODUCT_COLS = "id, name, category, price, barcode";

function productView(p: ProductRow) {
  return { id: p.id, name: p.name, category: p.category, price: Number(p.price), barcode: p.barcode };
}

/** LIKE 패턴 안의 특수 문자를 글자 그대로 찾게 한다. */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * 상품 목록 전체의 지문. 하나라도 넣거나 고치거나 지우면 달라진다.
 * xmin은 그 줄을 마지막으로 쓴 트랜잭션이라, 고치는 쪽에서 시각을 적지 않았거나 먼저 시작한 트랜잭션이 늦게 끝나도 놓치지 않는다.
 */
export async function productsTag(db: Queryable): Promise<string> {
  const { rows } = await db.query<{ tag: string }>(
    "SELECT count(*) || '.' || COALESCE(sum(hashtextextended(id || ' ' || xmin::text, 0)::numeric), 0) AS tag FROM products",
  );
  return rows[0]!.tag;
}

const catalogQuery = z.object({ tag: z.string().max(64).optional() });

const PRODUCT_PAGE_SIZE = 50;
/** 내보내기 한 번에 넣는 최대 줄 수. */
const PRODUCT_EXPORT_LIMIT = 20000;

const barcodeParam = z.object({ code: z.string() });
const version = z.string().min(1).max(64);
// 고치기는 이름·분류를 그대로 두면 옛 데이터의 글자(겹친 띄어쓰기, 긴 이름)도 받는다. 바꾼 칸만 새 규칙으로 본다.
const looseText = text().pipe(z.string().max(200));
const updateBody = z.object({
  version,
  product: productInput.extend({ name: looseText, category: looseText.default("") }),
});
const deleteBody = z.object({ version });
const batchBody = z.object({ requestId: batchRequestId, products: batchRows });
/** 점검은 덜 적은 줄도 함께 보낸다(빈 칸·형식은 화면이 본다). */
const batchCheckBody = z.object({ products: batchRows.pipe(z.array(z.object({ name: looseText, barcode: text().pipe(z.string().max(40)) }))) });
const flag = z.enum(["", "1"]).default("");
/** chosung이 1이면 이름을 초성으로도 찾는다(창구와 상품 탭의 찾기 칸). 전체 찾기도 같은 주소를 쓰는데 거기서는 초성으로 찾지 않는다(#104). */
const searchQuery = z.object({ q: text().pipe(z.string().trim().min(1).max(50)), chosung: flag });
const SORTS = {
  name: 'p.name COLLATE "C"',
  category: 'p.category COLLATE "C"',
  price: "p.price",
  barcode: "p.barcode",
  created: "p.created_at",
} as const;
const filterQuery = z.object({
  q: text().pipe(z.string().trim().max(60)).default(""),
  chosung: flag,
  /** 이 분류만. 빈 값은 모든 분류. */
  category: text().pipe(z.string().max(200)).default(""),
  /** 1이면 분류가 빈 상품만. */
  uncategorized: flag,
  /** 1이면 다른 상품과 바코드가 겹치는 상품만(옛 데이터 정리용). */
  dup: flag,
  /** 1이면 바코드가 없는 상품만(옛 데이터 정리용). */
  nobc: flag,
});
const listQuery = filterQuery.extend({
  sort: z.enum(["name", "category", "price", "barcode", "created"]).default("name"),
  dir: z.enum(["asc", "desc"]).default("asc"),
  /** 방금 추가한 상품들. 정렬과 상관없이 적힌 차례 그대로 맨 앞에 둔다. */
  first: z.string().regex(/^\d{1,15}(,\d{1,15}){0,49}$/).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
});
/** 엑셀 올리기 본문은 다른 요청보다 크게 받는다. 신원·권한 확인을 지난 뒤에만 읽는다. */
const importJson = express.json({ limit: "4mb" });
const commitBody = productImportBody.extend({ expected: productSummarySchema });

const productNotFound = () => new HttpError(404, "PRODUCT_NOT_FOUND", "상품을 찾지 못했어요. 그사이 지워졌을 수 있어요.");
const barcodeRequired = () => new HttpError(400, "BARCODE_REQUIRED", "바코드를 찍거나 바코드 만들기를 눌러 주세요.");
const stale = () => new HttpError(409, "STALE", "다른 자리에서 먼저 고쳤어요. 새로 불러온 뒤 다시 하세요.");

/** 다른 상품과 바코드가 겹치는지(바깥 별칭 p). */
const DUP_SQL = "(p.barcode IS NOT NULL AND EXISTS (SELECT 1 FROM products o WHERE o.barcode = p.barcode AND o.id <> p.id))";

/** 바코드가 없는 상품(바깥 별칭 p). 지금은 바코드가 있어야 저장되니 옛 데이터뿐이다. */
const NO_BARCODE_SQL = "coalesce(p.barcode, '') = ''";

interface ListRow extends ProductRow {
  created_at: Date;
  version: string;
  dup: boolean;
  total: number;
}

function listSql(where: string): string {
  return `SELECT p.id, p.name, p.category, p.price, p.barcode, p.created_at, p.updated_at::text AS version, ${DUP_SQL} AS dup,
                 count(*) OVER () AS total
            FROM products p
           WHERE ${where}`;
}

/** 검색 조건. 낱말마다 이름·분류에 들어 있거나, 숫자면 바코드에 들어 있어야 한다. 초성은 이름에서만 본다. */
function listFilter(f: z.infer<typeof filterQuery>): { where: string; params: unknown[] } {
  const params: unknown[] = [];
  const conds: string[] = [];
  if (f.uncategorized === "1") conds.push("p.category = ''");
  else if (f.category) {
    params.push(f.category);
    conds.push(`p.category = $${params.length}`);
  }
  if (f.dup === "1") conds.push(DUP_SQL);
  if (f.nobc === "1") conds.push(NO_BARCODE_SQL);
  const words: string[] = [];
  const terms = f.q.split(/\s+/).filter(Boolean);
  for (const t of terms.slice(0, 5)) {
    params.push(escapeLike(t.toLowerCase()));
    const p = `$${params.length}`;
    const ors = [`lower(p.name) LIKE '%' || ${p} || '%'`, `lower(p.category) LIKE '%' || ${p} || '%'`];
    if (/^\d{2,}$/.test(t)) ors.push(`p.barcode LIKE '%' || ${p} || '%'`);
    const initials = f.chosung ? chosungPattern(t) : null;
    if (initials) {
      params.push(initials);
      ors.push(chosungSql("p.name", `$${params.length}`));
    }
    words.push(`(${ors.join(" OR ")})`);
  }
  // ‘ㅅㄹ ㅂ’처럼 띄어 적은 초성은 이어 붙여서도 본다. 이름 찾기(/search)에 나온 상품이 여기에도 늘 있게.
  const whole = f.chosung && terms.length > 1 ? chosungPattern(f.q) : null;
  if (whole) params.push(whole);
  if (words.length) conds.push(whole ? `((${words.join(" AND ")}) OR ${chosungSql("p.name", `$${params.length}`)})` : words.join(" AND "));
  return { where: conds.length ? conds.join(" AND ") : "TRUE", params };
}

function listView(p: ListRow) {
  return { ...productView(p), createdAt: p.created_at.toISOString(), version: p.version, duplicateBarcode: p.dup };
}

async function lockProduct(c: Queryable, id: number) {
  const { rows } = await c.query<ProductRow & { version: string }>(
    `SELECT ${PRODUCT_COLS}, updated_at::text AS version FROM products WHERE id = $1 FOR UPDATE`,
    [id],
  );
  return rows[0];
}

/** 잠근 상품을 지우고, 행이 없어지므로 무엇을 지웠는지 감사 기록에 남긴다(상품 정보는 개인정보가 아니다). */
async function deleteLocked(c: Queryable, cur: ProductRow, actor: string, extra: Record<string, unknown> = {}) {
  await c.query("DELETE FROM products WHERE id = $1", [cur.id]);
  await audit(c, "product_deleted", actor, {
    product_id: cur.id,
    name: cur.name,
    category: cur.category,
    price: Number(cur.price),
    barcode: cur.barcode,
    ...extra,
  });
}

/**
 * 책임자가 상품을 직접 지우면 그 상품의 기다리는 지우기 요청은 더 할 일이 없으니 거절로 닫는다(알림도 닫고 감사 기록).
 * 요청한 담당자는 내 정보의 '내가 보낸 승인 요청'에서 거부 사유로 본다.
 */
async function rejectPendingDeletes(c: Queryable, productId: number, userId: number, actor: string) {
  const { rows } = await c.query<{ id: number }>(
    `UPDATE approvals SET status = 'rejected', decided_by = $2, decided_at = now(), decision_note = $3
      WHERE type = 'product_delete' AND target_id = $1 AND status = 'pending' RETURNING id`,
    [String(productId), actor, "책임자가 상품을 직접 지웠어요."],
  );
  for (const r of rows) {
    await c.query(
      "UPDATE notifications SET resolved_by = $2, resolved_at = now() WHERE kind = 'pending_approval' AND resolved_at IS NULL AND detail->>'approvalId' = $1::text",
      [r.id, userId],
    );
    await notifyRequester(c, r.id, "rejected");
    await audit(c, "approval_rejected", actor, { approvalId: Number(r.id), type: "product_delete", reason: "product_deleted" });
  }
}

export const PRODUCT_APPROVAL_TYPES = ["product_delete"] as const;

/**
 * 상품 지우기의 공통 잠금. 담당자의 지우기 요청, 책임자의 직접 지우기, 지우기 요청 승인이 모두 맨 먼저 잡는다.
 * 그래서 셋이 같은 상품에 동시에 와도 하나씩 차례로 처리되고, 그 안의 잠금 순서(승인 요청 줄·상품 줄)가 엇갈려도 서로 기다리다 멈추지 않는다.
 * 같은 트랜잭션에서 다시 잡아도 된다.
 */
export async function lockProductDelete(c: Queryable, productId: number) {
  await c.query("SELECT pg_advisory_xact_lock(hashtext('product-delete:' || $1))", [String(productId)]);
}

/**
 * 책임자가 담당자의 상품 지우기 요청을 승인할 때. 그사이 상품이 지워졌으면 TARGET_GONE, 고쳐졌으면 STALE로 막는다
 * (고친 상품을 모르고 지우지 않게). 반영과 요청 상태·감사 기록은 승인 라우터가 한 트랜잭션으로 묶는다.
 */
export async function applyProductApproval(
  c: Queryable,
  a: { id: number; type: string; target_id: string | null; payload: unknown },
  actor: string,
): Promise<Record<string, unknown>> {
  if (a.type !== "product_delete") throw new HttpError(400, "UNSUPPORTED_APPROVAL", "이 화면에서 처리할 수 없는 요청이에요.");
  const id = Number(a.target_id);
  const p = a.payload as { version: string };
  await lockProductDelete(c, id);
  await lockForWrite(c);
  const cur = await lockProduct(c, id);
  if (!cur) throw new HttpError(409, "TARGET_GONE", "요청한 상품이 이미 지워졌어요. 거부해 주세요.");
  if (cur.version !== p.version) throw new HttpError(409, "STALE", "요청한 뒤에 이 상품이 고쳐졌어요. 거부하고, 바뀐 상품을 보고 다시 요청하게 해 주세요.");
  await deleteLocked(c, cur, actor, { approval_id: a.id });
  return { productId: id };
}

/**
 * 상품을 넣고·고치고·지우는 트랜잭션은 먼저 이 표 잠금을 잡는다. 엑셀 반영(SHARE ROW EXCLUSIVE)이 도는 동안에는 기다렸다가,
 * 반영이 끝난 뒤의 상품으로 바코드를 확인한다. 줄 잠금보다 먼저 잡아서 엑셀 반영과 서로 기다리다 멈추지 않는다.
 */
async function lockForWrite(c: Queryable) {
  await c.query("LOCK TABLE products IN ROW EXCLUSIVE MODE");
}

/** 같은 바코드를 동시에 등록·고치지 않게 바코드별로 줄을 세우고, 이미 쓰는 상품이 있으면 돌려준다. */
async function lockBarcode(c: Queryable, barcode: string, exceptId?: number) {
  await c.query("SELECT pg_advisory_xact_lock(hashtext('product-barcode:' || $1))", [barcode]);
  const { rows } = await c.query<ProductRow & { created_at: Date }>(
    `SELECT ${PRODUCT_COLS}, created_at FROM products WHERE barcode = $1 AND id <> $2 ORDER BY id LIMIT 1`,
    [barcode, exceptId ?? 0],
  );
  return rows[0];
}

async function claimBarcode(c: Queryable, barcode: string, exceptId?: number) {
  const other = await lockBarcode(c, barcode, exceptId);
  if (other) {
    throw new HttpError(409, "BARCODE_EXISTS", "이미 등록된 바코드예요.", {
      product: { ...productView(other), createdAt: other.created_at.toISOString() },
    });
  }
}

/** 상품 한 개를 넣고 감사 기록을 남긴다. extra는 감사 기록에 덧붙일 것. */
async function insertProduct(c: Queryable, v: ProductFields, actor: string, extra: Record<string, unknown> = {}): Promise<ProductRow> {
  const { rows } = await c.query<ProductRow>(
    `INSERT INTO products(name, category, price, barcode) VALUES ($1, $2, $3, $4) RETURNING ${PRODUCT_COLS}`,
    [v.name, v.category, v.price, v.barcode],
  );
  const p = rows[0]!;
  // 0점이나 새 분류로 만든 상품도 나중에 찾아볼 수 있게 점수·분류를 함께 남긴다.
  await audit(c, "product_created", actor, { product_id: p.id, price: Number(p.price), category: p.category, barcode: p.barcode !== null, ...extra });
  return p;
}

/** 이름 견주기: 공백·대소문자 무시(엑셀 올리기와 같음). */
const PRODUCT_NAME_KEY = `lower(${tidyNameSql("p.name")})`;

export function productsRouter(pool: Pool, deps: AccessDeps): Router {
  const r = Router();
  r.use(requireAccess(deps));
  const actor = (req: Request) => req.access!.user.tailscale_login;
  const makeStoreBarcode = storeBarcodeMaker();

  // 이름(어디든 포함) 또는 바코드(앞부분, 두 자리부터)로 찾는다. 이름이 정확히 같은 것, 이름이 그걸로 시작하는 것 순.
  // total은 같은 말로 상품 탭에서 찾을 때의 수. 전체 찾기에 적힌 수와 '더 보기'로 가서 보는 수가 같게.
  r.get("/search", async (req, res) => {
    const { q, chosung } = searchQuery.parse(req.query);
    const initials = chosung ? chosungPattern(q) : null;
    const like = escapeLike(q.toLowerCase());
    const all = listFilter(filterQuery.parse({ q, chosung }));
    const [{ rows }, count] = await Promise.all([
      pool.query<ProductRow>(
        `SELECT ${PRODUCT_COLS} FROM products
          WHERE lower(name) LIKE '%' || $1 || '%' OR (length($2) >= 2 AND barcode LIKE $1 || '%')${initials ? ` OR ${chosungSql("name", "$3")}` : ""}
          ORDER BY lower(name) = $2 DESC, lower(name) LIKE $1 || '%'${initials ? ` OR ${chosungSql("name", "('^' || $3)")}` : ""} DESC, name COLLATE "C", id
          LIMIT 10`,
        [like, q.toLowerCase(), ...(initials ? [initials] : [])],
      ),
      pool.query<{ n: number }>(`SELECT count(*) AS n FROM products p WHERE ${all.where}`, all.params),
    ]);
    res.json({ products: rows.map(productView), total: count.rows[0]!.n });
  });

  r.get("/barcode/:code", async (req, res) => {
    const { code } = barcodeParam.parse(req.params);
    if (!isEan13(code)) throw new HttpError(400, "BAD_BARCODE", "올바른 바코드가 아니에요.");
    // 옛 데이터에 같은 바코드가 둘 있을 수 있어 먼저 만든 것을 쓴다.
    const { rows } = await pool.query<ProductRow>(`SELECT ${PRODUCT_COLS} FROM products WHERE barcode = $1 ORDER BY id LIMIT 1`, [code]);
    if (!rows[0]) throw new HttpError(404, "PRODUCT_NOT_FOUND", "등록되지 않은 바코드예요.");
    res.json({ product: productView(rows[0]) });
  });

  // 창구가 미리 받아 두는 상품 전체. 바코드와 이름을 브라우저에서 바로 찾게 한다. tag가 그대로면 목록 없이 답한다.
  // 만든 차례로 준다: 옛 데이터에 같은 바코드가 둘 있으면 앞의 것(먼저 만든 것)을 쓴다(위의 바코드 찾기와 같게).
  r.get("/catalog", async (req, res) => {
    const known = catalogQuery.parse(req.query).tag;
    res.json(
      await readSnapshot(pool, async (c) => {
        const tag = await productsTag(c);
        if (tag === known) return { tag };
        const { rows } = await c.query<ProductRow>(`SELECT ${PRODUCT_COLS} FROM products ORDER BY id`);
        return { tag, products: rows.map(productView) };
      }),
    );
  });

  r.get("/categories", async (_req, res) => {
    const { rows } = await pool.query<{ category: string }>(
      "SELECT DISTINCT category COLLATE \"C\" AS category FROM products WHERE category <> '' ORDER BY 1",
    );
    res.json({ categories: rows.map((r) => r.category) });
  });

  // 가게용 바코드 번호 하나를 만들어 준다(담당자도 됨). 아직 상품에 붙지 않고, 상품을 저장할 때 붙는다.
  r.post("/store-barcode", async (_req, res) => {
    res.json({ barcode: await makeStoreBarcode(pool) });
  });

  // 바코드 인쇄 화면용: 가게용 바코드(2로 시작)가 붙은 상품만. 그릴 수 없는 옛 번호(검사 숫자가 틀린 것)는 뺀다.
  // 여러 상품에 같은 번호가 붙은 옛 데이터도 뺀다. 찍으면 먼저 만든 상품이 담겨, 다른 이름으로 인쇄한 라벨이 엉뚱한 물품을 담는다.
  r.get("/store-barcodes", async (_req, res) => {
    const { rows } = await pool.query<ProductRow & { shared: boolean }>(
      `SELECT ${PRODUCT_COLS}, ${DUP_SQL} AS shared FROM products p WHERE p.barcode LIKE '2%' ORDER BY p.name COLLATE "C", p.id`,
    );
    const usable = rows.filter((p) => isEan13(p.barcode!));
    res.json({ products: usable.filter((p) => !p.shared).map(productView), duplicates: usable.filter((p) => p.shared).length });
  });

  // 상품 목록(50개씩). 겹치는 바코드가 있는 상품 수와 바코드가 없는 상품 수도 함께 준다(옛 데이터 정리용).
  r.get("/", async (req, res) => {
    const qy = listQuery.parse(req.query);
    const { where, params } = listFilter(qy);
    const order = `${SORTS[qy.sort]} ${qy.dir === "asc" ? "ASC" : "DESC"} NULLS LAST, p.name COLLATE "C", p.id`;
    params.push(PRODUCT_PAGE_SIZE, (qy.page - 1) * PRODUCT_PAGE_SIZE);
    const paging = `LIMIT $${params.length - 1} OFFSET $${params.length}`;
    const first = qy.first?.split(",").map(Number);
    const [{ rows }, dup, nobc] = await Promise.all([
      pool.query<ListRow>(
        `${listSql(where)} ORDER BY ${first ? `array_position($${params.length + 1}::bigint[], p.id) NULLS LAST, ` : ""}${order} ${paging}`,
        first ? [...params, first] : params,
      ),
      pool.query<{ n: number; codes: number }>(`SELECT count(*) AS n, count(DISTINCT p.barcode) AS codes FROM products p WHERE ${DUP_SQL}`),
      pool.query<{ n: number }>(`SELECT count(*) AS n FROM products p WHERE ${NO_BARCODE_SQL}`),
    ]);
    const total =
      rows[0]?.total ??
      (qy.page > 1 ? (await pool.query<{ n: number }>(`SELECT count(*) AS n FROM products p WHERE ${where}`, params.slice(0, -2))).rows[0]!.n : 0);
    res.json({
      products: rows.map(listView),
      total,
      page: qy.page,
      pageSize: PRODUCT_PAGE_SIZE,
      duplicateBarcodes: dup.rows[0]?.n ?? 0,
      duplicateBarcodeCodes: dup.rows[0]?.codes ?? 0,
      missingBarcodes: nobc.rows[0]?.n ?? 0,
    });
  });

  // 엑셀 내보내기용 전체 목록(화면이 파일을 만든다). 올리기 양식과 같은 칸이라 고쳐서 다시 올릴 수 있다.
  r.get("/export", async (req, res) => {
    const f = filterQuery.parse(req.query);
    const { where, params } = listFilter(f);
    params.push(PRODUCT_EXPORT_LIMIT + 1);
    const { rows } = await pool.query<ProductRow>(
      `SELECT p.id, p.name, p.category, p.price, p.barcode FROM products p WHERE ${where}
        ORDER BY p.category COLLATE "C", p.name COLLATE "C", p.id LIMIT $${params.length}`,
      params,
    );
    if (rows.length > PRODUCT_EXPORT_LIMIT) {
      throw new HttpError(400, "EXPORT_TOO_LARGE", `한 번에 ${PRODUCT_EXPORT_LIMIT.toLocaleString("ko-KR")}개까지 내보낼 수 있어요. 검색으로 좁혀 주세요.`);
    }
    res.json({ products: rows.map(productView) });
  });

  // 엑셀 올리기 미리 보기: 새로 넣을 상품, 고칠 상품, 그대로인 상품, 오류 줄.
  r.post("/import/preview", importJson, async (req, res) => {
    const body = productImportBody.parse(req.body);
    res.json(productPlanView(await deps.hub.imports.run(() => planProductImport(pool, body.rows))));
  });

  // 엑셀 올리기 반영(담당자도 됨, 예전 앱과 같음). 미리 본 결과(expected)와 지금 결과가 다르면 다시 보게 한다.
  r.post("/import", importJson, async (req, res) => {
    const body = commitBody.parse(req.body);
    const result = await deps.hub.imports.run(() => withTx(pool, async (c) => {
      // 미리 보기와 반영 사이에 다른 자리에서 상품을 바꾸지 못하게 표를 잠근다(읽기는 된다).
      await c.query("LOCK TABLE products IN SHARE ROW EXCLUSIVE MODE");
      const plan = await planProductImport(c, body.rows);
      if (!sameProductSummary(plan.summary, body.expected)) {
        throw new HttpError(409, "PREVIEW_STALE", "미리 본 뒤 상품 정보가 바뀌었어요. 다시 미리 보고 올리세요.", { summary: plan.summary });
      }
      if (plan.summary.new + plan.summary.update === 0) throw new HttpError(400, "NOTHING_TO_IMPORT", "새로 넣거나 고칠 상품이 없어요.");
      const { createdIds, ...out } = await applyProductImport(c, plan);
      // 누가 어떤 상품의 점수·바코드를 바꿨는지 나중에 볼 수 있게 상품마다 전후 값을 남긴다.
      await audit(c, "product_import", actor(req), {
        ...out,
        skipped: plan.summary.error,
        created_ids: createdIds,
        changes: productImportChanges(plan),
      });
      return out;
    }));
    res.json({ result });
  });

  // 상품 등록은 담당자도 승인 없이 할 수 있다(예전 앱과 같음). 제공 화면에서 처음 보는 바코드를 바로 등록할 때도 쓴다.
  r.post("/", async (req, res) => {
    const body = productInput.parse(req.body);
    const barcode = body.barcode;
    if (barcode === null) throw barcodeRequired();
    const product = await withTx(pool, async (c) => {
      await lockForWrite(c);
      await claimBarcode(c, barcode);
      return insertProduct(c, { ...body, barcode }, actor(req));
    });
    res.status(201).json({ product: productView(product) });
  });

  // 이어서 적은 상품을 저장하기 전 점검(#38): 줄마다 그 바코드를 쓰는 상품과 이름이 같은 상품. 아무것도 바꾸지 않는다.
  r.post("/batch/check", async (req, res) => {
    const { products } = batchCheckBody.parse(req.body);
    const barcodes = products.map((p) => tidyBarcode(p.barcode));
    const names = products.map((p) => tidyName(p.name).toLowerCase());
    const [byBarcode, byName] = await Promise.all([
      pool.query<ProductRow>(`SELECT DISTINCT ON (barcode) ${PRODUCT_COLS} FROM products WHERE barcode = ANY($1::text[]) ORDER BY barcode, id`, [barcodes.filter((b) => b !== null)]),
      pool.query<ProductRow & { key: string }>(
        `SELECT DISTINCT ON (key) * FROM (SELECT ${PRODUCT_COLS}, ${PRODUCT_NAME_KEY} AS key FROM products p) s WHERE key = ANY($1::text[]) ORDER BY key, id`,
        [names.filter((n) => n !== "")],
      ),
    ]);
    const owner = new Map(byBarcode.rows.map((p) => [p.barcode, productView(p)]));
    const same = new Map(byName.rows.map((p) => [p.key, productView(p)]));
    res.json({ rows: products.map((_, i) => ({ barcodeOwner: owner.get(barcodes[i] ?? null) ?? null, sameName: same.get(names[i]!) ?? null })) });
  });

  // 여러 개를 한 번에 추가(#38, 담당자도 바로). 하나라도 막히면 아무것도 넣지 않고 막힌 줄을 모두 알려 준다.
  r.post("/batch", async (req, res) => {
    const body = batchBody.parse(req.body);
    const items = parseBatch(productInput, body.products);
    const ids = await withTx(pool, async (c) => {
      const done = await batchDone(c, body.requestId, actor(req), "product_created", "product_id");
      if (done) return done;
      const blocked: BlockedRow[] = [];
      const firstRow = new Map<string, number>();
      items.forEach((p, i) => {
        const row = i + 1;
        if (p.barcode === null) blocked.push({ row, code: "BARCODE_REQUIRED" });
        else if (firstRow.has(p.barcode)) blocked.push({ row, code: "BARCODE_REPEATED", sameAs: firstRow.get(p.barcode)! });
        else firstRow.set(p.barcode, row);
      });
      // 한 건 추가와 같은 순서(표 → 바코드). 바코드는 늘 같은 순서로 잠가, 두 묶음이 같은 바코드를 엇갈려 기다리지 않게 한다.
      await lockForWrite(c);
      for (const barcode of [...firstRow.keys()].sort()) {
        const other = await lockBarcode(c, barcode);
        if (other) blocked.push({ row: firstRow.get(barcode)!, code: "BARCODE_EXISTS", product: productView(other) });
      }
      assertNoBlocked(blocked.sort((a, b) => a.row - b.row));
      const out: number[] = [];
      for (const p of items) out.push((await insertProduct(c, p, actor(req), { request_id: body.requestId })).id);
      return out;
    });
    res.status(201).json({ ids });
  });

  r.get("/:id", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { rows } = await pool.query<ListRow>(`${listSql("p.id = $1")}`, [id]);
    if (!rows[0]) throw productNotFound();
    res.json({ product: listView(rows[0]) });
  });

  // 고치기(담당자도 됨). 불러온 뒤 다른 자리에서 고쳤으면(version) 막는다.
  // 바코드를 그대로 두면 옛 데이터의 겹친 바코드여도 고칠 수 있다. 다른 바코드로 바꿀 때만 겹침을 막는다.
  r.patch("/:id", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = updateBody.parse(req.body);
    const product = await withTx(pool, async (c) => {
      await lockForWrite(c);
      const cur = await lockProduct(c, id);
      if (!cur) throw productNotFound();
      if (cur.version !== body.version) throw stale();
      const before: ProductFields = { name: cur.name, category: cur.category, price: Number(cur.price), barcode: cur.barcode };
      const raw = body.product;
      const want: ProductFields = {
        name: raw.name === cur.name ? cur.name : productInput.shape.name.parse(raw.name),
        category: raw.category === cur.category ? cur.category : productInput.shape.category.parse(raw.category),
        price: raw.price,
        barcode: raw.barcode,
      };
      const changes = diffProduct(before, want);
      if (Object.keys(changes).length === 0) throw new HttpError(400, "NO_CHANGES", "바뀐 내용이 없어요.");
      // 바코드 없는 옛 상품은 무엇을 고치든 바코드를 넣어야 저장된다.
      if (want.barcode === null) throw barcodeRequired();
      if (changes.barcode) await claimBarcode(c, changes.barcode, id);
      const keys = Object.keys(changes) as (keyof ProductFields)[];
      const { rows } = await c.query<ProductRow & { version: string }>(
        `UPDATE products SET ${keys.map((k, i) => `${COLUMN[k]} = $${i + 2}`).join(", ")}, updated_at = now()
          WHERE id = $1 RETURNING ${PRODUCT_COLS}, updated_at::text AS version`,
        [id, ...keys.map((k) => changes[k])],
      );
      await audit(c, "product_updated", actor(req), {
        product_id: id,
        fields: keys,
        before: Object.fromEntries(keys.map((k) => [k, before[k]])),
        after: changes,
      });
      return rows[0]!;
    });
    // 화면은 판을 연 채로 이어서 고칠 수 있어서 새 판(version)도 준다.
    res.json({ product: productView(product), version: product.version });
  });

  // 지우기: 책임자는 바로, 담당자는 승인 요청(예전 앱에 없던 것, 기능 추가 12).
  // 지난 제공 기록은 상품 이름·분류·점수를 따로 갖고 있어 그대로 남는다.
  r.post("/:id/delete", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = deleteBody.parse(req.body);
    const manager = req.access!.user.role === "manager";
    const out = await withTx(pool, async (c) => {
      // 요청·직접 지우기·승인이 같은 상품에 동시에 와도 차례로(잠근 뒤에 상품이 있는지와 판을 본다).
      await lockProductDelete(c, id);
      if (!manager) {
        // 요청만 남기므로 상품 줄은 잠그지 않는다. 승인할 때 다시 잠그고 판(version)을 본다.
        const { rows } = await c.query<ProductRow & { version: string }>(
          `SELECT ${PRODUCT_COLS}, updated_at::text AS version FROM products WHERE id = $1`,
          [id],
        );
        const cur = rows[0];
        if (!cur) throw productNotFound();
        if (cur.version !== body.version) throw stale();
        const pending = await c.query("SELECT 1 FROM approvals WHERE type = 'product_delete' AND target_id = $1 AND status = 'pending' LIMIT 1", [String(id)]);
        if (pending.rowCount) throw new HttpError(409, "ALREADY_REQUESTED", "이 상품을 지우는 승인 요청이 이미 기다리고 있어요.");
        const approvalId = await requestApproval(
          c,
          {
            type: "product_delete",
            targetId: id,
            // 승인 화면에 보일 상품 정보(요청할 때의 것). 상품 정보는 개인정보가 아니다.
            payload: { version: cur.version, name: cur.name, category: cur.category, price: Number(cur.price), barcode: cur.barcode },
          },
          actor(req),
        );
        return { status: 202, body: { approval: { id: approvalId } } };
      }
      await lockForWrite(c);
      const cur = await lockProduct(c, id);
      if (!cur) throw productNotFound();
      if (cur.version !== body.version) throw stale();
      await deleteLocked(c, cur, actor(req));
      await rejectPendingDeletes(c, id, req.access!.user.id, actor(req));
      return { status: 200, body: { deleted: id } };
    });
    res.status(out.status).json(out.body);
  });

  return r;
}

/** 새 분류 이름은 정리하고 30자까지. 이미 있는 분류(상품이나 정책에 있는 글자)는 그대로 받는다. */
const newCategory = text().pipe(z.string().transform(tidyName).pipe(z.string().min(1, "분류가 비어 있어요.").max(CATEGORY_MAX)));
const knownCategory = text().pipe(z.string().min(1).max(200));
const policyRule = z.object({
  mode: z.enum(["category", "price"]),
  limit: z.number().int().min(1).max(999),
  active: z.boolean(),
});
const policyInput = policyRule.extend({ category: knownCategory });
const policiesBody = z.object({
  version,
  policies: list(policyInput, 0, 500),
});
const mergeBody = z.object({
  version,
  /** 합칠 분류(남길 이름이 이미 있는 분류면 그것도)와 화면이 본 상품 수. 하나면 이름 바꾸기다. */
  from: list(z.object({ category: knownCategory, products: z.number().int().min(0) }), 1, 500),
  to: newCategory,
  /** 남길 한도. 합칠 분류 가운데 하나의 것이거나 null(한도 없음). */
  policy: policyRule.nullable(),
});

interface PolicyDbRow {
  category: string;
  mode: "category" | "price";
  limit_qty: number;
  active: boolean;
  updated_at: string;
}

/**
 * 정책 관리 화면용: 상품에 쓰인 분류와 정책이 있는 분류를 모두, 상품 수와 함께. version은 정책 전체의 판.
 * 정책이 없는 분류끼리 합치거나 이름을 바꿔도 판이 달라지게 마지막 합치기의 번호를 넣는다(없어진 분류에 정책을 새로 저장하지 않게).
 */
async function policyBoard(db: Queryable) {
  const [{ rows: policies }, { rows: cats }, { rows: merged }] = await Promise.all([
    db.query<PolicyDbRow>(
      'SELECT category, mode, limit_qty, active, updated_at::text AS updated_at FROM category_policies ORDER BY category COLLATE "C"',
    ),
    db.query<{ category: string; n: number }>("SELECT category, count(*) AS n FROM products WHERE category <> '' GROUP BY category"),
    db.query<{ id: number | null }>("SELECT max(id) AS id FROM audit_logs WHERE type IN ('category_merged', 'category_renamed')"),
  ]);
  const counts = new Map(cats.map((c) => [c.category, c.n]));
  const byCat = new Map(policies.map((p) => [p.category, p]));
  const all = [...new Set([...counts.keys(), ...byCat.keys()])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const version = createHash("sha256")
    .update(JSON.stringify([merged[0]!.id, ...policies.map((p) => [p.category, p.mode, p.limit_qty, p.active, p.updated_at])]))
    .digest("base64url");
  return {
    version,
    categories: all.map((category) => {
      const p = byCat.get(category);
      return {
        category,
        products: counts.get(category) ?? 0,
        // 한도가 1보다 작게 들어 있으면 1로 본다(제공 화면과 같음).
        policy: p ? { mode: p.mode, limit: Math.max(1, p.limit_qty), active: p.active } : null,
      };
    }),
  };
}

/** 같은 한도인지. null은 한도 없음. */
const samePolicy = (a: z.infer<typeof policyRule> | null, b: z.infer<typeof policyRule> | null) =>
  a === b || (a !== null && b !== null && a.mode === b.mode && a.limit === b.limit && a.active === b.active);

export function categoryPoliciesRouter(pool: Pool, deps: AccessDeps, now: () => Date): Router {
  const r = Router();
  r.use(requireAccess(deps));
  r.get("/", async (_req, res) => {
    res.json({ policies: await loadPolicies(pool) });
  });

  r.get("/board", async (_req, res) => {
    res.json(await policyBoard(pool));
  });

  // 정책 전체를 한 번에 저장한다(담당자도 됨, 예전 앱과 같음). 목록에서 뺀 분류의 정책은 지운다.
  // 불러온 뒤 다른 자리에서 저장했으면(version) 막는다.
  r.put("/", async (req, res) => {
    const body = policiesBody.parse(req.body);
    const actor = req.access!.user.tailscale_login;
    const board = await withTx(pool, async (c) => {
      await c.query("LOCK TABLE category_policies IN SHARE ROW EXCLUSIVE MODE");
      const cur = await policyBoard(c);
      if (cur.version !== body.version) throw stale();
      const known = new Set(cur.categories.map((x) => x.category));
      const policies = body.policies.map((p) => ({ ...p, category: known.has(p.category) ? p.category : newCategory.parse(p.category) }));
      if (new Set(policies.map((p) => p.category)).size !== policies.length) {
        throw new HttpError(400, "DUPLICATE_CATEGORY", "같은 분류가 두 번 들어 있어요.");
      }
      const before = new Map(cur.categories.filter((x) => x.policy).map((x) => [x.category, x.policy!]));
      const wanted = new Set(policies.map((p) => p.category));
      const removed = [...before.keys()].filter((k) => !wanted.has(k));
      const changed = policies.filter((p) => {
        const b = before.get(p.category);
        return !b || b.mode !== p.mode || b.limit !== p.limit || b.active !== p.active;
      });
      if (removed.length === 0 && changed.length === 0) throw new HttpError(400, "NO_CHANGES", "바뀐 내용이 없어요.");
      if (removed.length) await c.query("DELETE FROM category_policies WHERE category = ANY($1::text[])", [removed]);
      for (const p of changed) {
        await c.query(
          `INSERT INTO category_policies(category, mode, limit_qty, active) VALUES ($1, $2, $3, $4)
           ON CONFLICT (category) DO UPDATE SET mode = EXCLUDED.mode, limit_qty = EXCLUDED.limit_qty, active = EXCLUDED.active, updated_at = now()`,
          [p.category, p.mode, p.limit, p.active],
        );
      }
      await audit(c, "category_policies_updated", actor, {
        changed: changed.map((p) => ({ category: p.category, mode: p.mode, limit: p.limit, active: p.active })),
        removed,
      });
      return policyBoard(c);
    });
    res.json(board);
  });

  // 분류를 하나로 합치거나 이름을 바꾼다(#113, 책임자만). 상품의 분류와 정책을 한 트랜잭션으로 옮기고, 지난 제공 기록은 그대로 둔다.
  // 화면이 본 판(version)과 상품 수가 지금과 다르면 막는다. 이미 있는 이름인데 from에 없으면 화면이 그 분류를 못 본 것이라 역시 막는다.
  r.post("/merge", requireManager(), async (req, res) => {
    const body = mergeBody.parse(req.body);
    const board = await withTx(pool, async (c) => {
      await stillManager(c, req.access!, now());
      // 정책 표를 먼저(정책 저장과 같음). 상품 표는 엑셀 반영처럼 잠가, 세고 옮기는 사이에 상품이 끼어들지 않게 한다.
      await c.query("LOCK TABLE category_policies IN SHARE ROW EXCLUSIVE MODE");
      await c.query("LOCK TABLE products IN SHARE ROW EXCLUSIVE MODE");
      const cur = await policyBoard(c);
      const sent = new Map(body.from.map((f) => [f.category, f.products]));
      const from = cur.categories.filter((x) => sent.has(x.category));
      if (
        cur.version !== body.version ||
        from.length !== sent.size ||
        from.some((x) => x.products !== sent.get(x.category)) ||
        cur.categories.some((x) => x.category === body.to && !sent.has(x.category)) ||
        !from.some((x) => samePolicy(x.policy, body.policy))
      ) {
        throw stale();
      }
      const names = [...sent.keys()];
      if (names.length === 1 && names[0] === body.to) throw new HttpError(400, "NO_CHANGES", "바뀐 내용이 없어요.");
      const { rows: moved } = await c.query<{ id: number }>(
        "UPDATE products SET category = $1, updated_at = now() WHERE category = ANY($2::text[]) AND category <> $1 RETURNING id",
        [body.to, names],
      );
      await c.query("DELETE FROM category_policies WHERE category = ANY($1::text[])", [names]);
      if (body.policy) {
        await c.query("INSERT INTO category_policies(category, mode, limit_qty, active) VALUES ($1, $2, $3, $4)", [body.to, body.policy.mode, body.policy.limit, body.policy.active]);
      }
      // 잘못 합쳤을 때 어느 상품이었는지 찾을 수 있게 번호를 남긴다.
      await audit(c, names.length === 1 ? "category_renamed" : "category_merged", req.access!.user.tailscale_login, {
        from,
        to: body.to,
        policy: body.policy,
        products: moved.length,
        product_ids: moved.map((p) => p.id).sort((a, b) => a - b),
      });
      return policyBoard(c);
    });
    res.json(board);
  });

  return r;
}

export async function loadPolicies(db: Pick<Pool, "query">) {
  const { rows } = await db.query<{ category: string; mode: "category" | "price"; limit_qty: number; active: boolean }>(
    "SELECT category, mode, limit_qty, active FROM category_policies ORDER BY category COLLATE \"C\"",
  );
  // 한도가 1보다 작게 들어 있으면 1로 본다(예전 앱과 같음).
  return rows.map((p) => ({ category: p.category, mode: p.mode, limit: Math.max(1, p.limit_qty), active: p.active }));
}

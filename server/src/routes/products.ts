import { Router } from "express";
import { z } from "zod";
import { audit } from "../access.js";
import type { Pool } from "../db.js";
import { withTx } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, type AccessDeps } from "../gate.js";
import { isEan13 } from "../points.js";

export interface ProductRow {
  id: number;
  name: string;
  category: string;
  price: string;
  barcode: string | null;
}

export const PRODUCT_COLS = "id, name, category, price, barcode";

export function productView(p: ProductRow) {
  return { id: p.id, name: p.name, category: p.category, price: Number(p.price), barcode: p.barcode };
}

/** LIKE 패턴 안의 특수 문자를 글자 그대로 찾게 한다. */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** PostgreSQL 글자열에 넣을 수 없는 NUL 글자는 받지 않는다(500 대신 400). */
export const text = () => z.string().refine((s) => !s.includes("\0"), "쓸 수 없는 글자가 있어요.");

const searchQuery = z.object({ q: text().pipe(z.string().trim().min(1).max(50)) });
const barcodeParam = z.object({ code: z.string() });
const createBody = z.object({
  name: text().pipe(z.string().trim().min(1).max(60)),
  category: text().pipe(z.string().trim().max(30)).default(""),
  // 점수는 0.5점 단위
  price: z
    .number()
    .min(0)
    .max(999.5)
    .refine((v) => Number.isInteger(v * 2), "0.5점 단위로 적으세요."),
  barcode: z
    .string()
    .trim()
    .refine(isEan13, "바코드는 13자리(EAN-13)여야 해요.")
    .nullable()
    .default(null),
});

export function productsRouter(pool: Pool, deps: AccessDeps): Router {
  const r = Router();
  r.use(requireAccess(deps));

  // 이름(어디든 포함) 또는 바코드(앞부분)로 찾는다. 이름이 정확히 같은 것, 이름이 그걸로 시작하는 것 순.
  r.get("/search", async (req, res) => {
    const { q } = searchQuery.parse(req.query);
    const like = escapeLike(q.toLowerCase());
    const { rows } = await pool.query<ProductRow>(
      `SELECT ${PRODUCT_COLS} FROM products
        WHERE lower(name) LIKE '%' || $1 || '%' OR barcode LIKE $1 || '%'
        ORDER BY lower(name) = $2 DESC, lower(name) LIKE $1 || '%' DESC, name COLLATE "C", id
        LIMIT 10`,
      [like, q.toLowerCase()],
    );
    res.json({ products: rows.map(productView) });
  });

  r.get("/barcode/:code", async (req, res) => {
    const { code } = barcodeParam.parse(req.params);
    if (!isEan13(code)) throw new HttpError(400, "BAD_BARCODE", "올바른 바코드가 아니에요.");
    // 옛 데이터에 같은 바코드가 둘 있을 수 있어 먼저 만든 것을 쓴다.
    const { rows } = await pool.query<ProductRow>(`SELECT ${PRODUCT_COLS} FROM products WHERE barcode = $1 ORDER BY id LIMIT 1`, [code]);
    if (!rows[0]) throw new HttpError(404, "PRODUCT_NOT_FOUND", "등록되지 않은 바코드예요.");
    res.json({ product: productView(rows[0]) });
  });

  r.get("/categories", async (_req, res) => {
    const { rows } = await pool.query<{ category: string }>(
      "SELECT DISTINCT category COLLATE \"C\" AS category FROM products WHERE category <> '' ORDER BY 1",
    );
    res.json({ categories: rows.map((r) => r.category) });
  });

  // 상품 등록은 사무직도 승인 없이 할 수 있다(예전 앱과 같음). 제공 화면에서 처음 보는 바코드를 바로 등록할 때 쓴다.
  r.post("/", async (req, res) => {
    const body = createBody.parse(req.body);
    const me = req.access!;
    const product = await withTx(pool, async (c) => {
      if (body.barcode) {
        // 같은 바코드를 동시에 등록하지 않게 바코드별로 줄을 세운다.
        await c.query("SELECT pg_advisory_xact_lock(hashtext('product-barcode:' || $1))", [body.barcode]);
        const { rows } = await c.query<ProductRow>(`SELECT ${PRODUCT_COLS} FROM products WHERE barcode = $1 ORDER BY id LIMIT 1`, [body.barcode]);
        if (rows[0]) {
          throw new HttpError(409, "BARCODE_EXISTS", "이미 등록된 바코드예요.", { product: productView(rows[0]) });
        }
      }
      const { rows } = await c.query<ProductRow>(
        `INSERT INTO products(name, category, price, barcode) VALUES ($1, $2, $3, $4) RETURNING ${PRODUCT_COLS}`,
        [body.name, body.category, body.price, body.barcode],
      );
      const p = rows[0]!;
      // 0점이나 새 분류로 만든 상품도 나중에 찾아볼 수 있게 점수·분류를 함께 남긴다.
      await audit(c, "product_created", me.user.tailscale_login, {
        product_id: p.id,
        price: Number(p.price),
        category: p.category,
        barcode: p.barcode !== null,
      });
      return p;
    });
    res.status(201).json({ product: productView(product) });
  });

  return r;
}

export function categoryPoliciesRouter(pool: Pool, deps: AccessDeps): Router {
  const r = Router();
  r.use(requireAccess(deps));
  r.get("/", async (_req, res) => {
    res.json({ policies: await loadPolicies(pool) });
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

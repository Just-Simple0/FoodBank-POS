import { createHash } from "node:crypto";
import { z } from "zod";
import { tidyName, tidyNameSql } from "./customer-data.js";
import type { Queryable } from "./db.js";
import { CATEGORY_MAX, COLUMN, isPrice, NAME_MAX, tidyBarcode, type ProductFields } from "./product-data.js";
import { isEan13 } from "./points.js";

/** 한 번에 올릴 수 있는 줄 수. */
export const MAX_PRODUCT_IMPORT_ROWS = 5000;

const cell = z
  .string()
  .max(200)
  .refine((s) => !s.includes("\0"), "쓸 수 없는 글자가 있어요.")
  .default("");

/** 화면이 엑셀에서 읽어 보내는 한 줄. 글자 그대로 보내고 서버가 정리한다. */
const productImportRow = z.object({
  /** 엑셀의 행 번호(안내용). */
  row: z.number().int().min(1).max(1_000_000),
  name: cell,
  /** 파일에 분류 칸이 없으면 null(있던 분류를 그대로 둔다). */
  category: cell.nullable(),
  price: cell,
  barcode: cell,
  /** 엑셀 오류 값(#N/A 등)이 들어 있던 칸 이름. 이런 줄은 오류로 둔다. */
  broken: z.array(z.string().max(20)).max(10).default([]),
});
export type ProductImportRow = z.infer<typeof productImportRow>;

export const productImportBody = z.object({
  rows: z
    .array(productImportRow)
    .min(1, "올릴 줄이 없어요.")
    .max(MAX_PRODUCT_IMPORT_ROWS, `한 번에 ${MAX_PRODUCT_IMPORT_ROWS}줄까지 올릴 수 있어요.`),
});

export const productSummarySchema = z.object({
  total: z.number().int(),
  new: z.number().int(),
  update: z.number().int(),
  same: z.number().int(),
  error: z.number().int(),
  /** 무엇을 어떻게 할지 전체를 줄인 값. 수가 같아도 대상이 바뀌면 다시 미리 보게 한다. */
  digest: z.string().max(100),
});
export type ProductImportSummary = z.infer<typeof productSummarySchema>;

type Action = "new" | "update" | "same" | "error";

interface PlannedProductRow {
  row: number;
  action: Action;
  productId?: number;
  /** 새 상품이면 넣을 값 전체, 있던 상품이면 바뀌는 칸만. */
  values: Partial<ProductFields>;
  /** 있던 상품의 지금 이름과, 바뀌는 칸의 지금 값. 화면에 "2 → 3"처럼 보인다. */
  before?: Partial<ProductFields>;
  /** 있던 상품의 판(고친 시각). 확인값(digest)에만 쓰고 화면에는 보내지 않는다. */
  version?: string;
  errors: string[];
}

interface ProductImportPlan {
  rows: PlannedProductRow[];
  summary: ProductImportSummary;
}

interface Normalized {
  row: number;
  name: string;
  category: string | undefined;
  price: number | undefined;
  barcode: string | null;
  errors: string[];
}

/** 이름을 맞춰 볼 때 쓰는 모양: 앞뒤 공백 떼고, 가운데 공백 하나로, 소문자. */
const nameKey = (s: string) => tidyName(s).toLowerCase();
/** nameKey와 같은 식(SQL). */
// JS의 nameKey와 같은 공백 목록을 쓴다(DB 로캘에 따라 \s가 달라지지 않게).
const NAME_KEY_SQL = `lower(${tidyNameSql("name")})`;

export function normalizeProductRow(r: ProductImportRow): Normalized {
  const errors: string[] = [];
  const name = tidyName(r.name);
  if (!name) errors.push("상품 이름이 비어 있어요.");
  else if (name.length > NAME_MAX) errors.push(`상품 이름이 ${NAME_MAX}자를 넘어요.`);

  let category: string | undefined;
  if (r.category !== null) {
    category = tidyName(r.category);
    if (category.length > CATEGORY_MAX) errors.push(`분류가 ${CATEGORY_MAX}자를 넘어요.`);
  }

  let price: number | undefined;
  const p = r.price.trim();
  if (p !== "") {
    const v = Number(p);
    if (isPrice(v)) price = v;
    else errors.push("점수는 0부터 999.5까지 0.5점 단위로 적으세요(예: 1, 1.5).");
  }

  const barcode = tidyBarcode(r.barcode);
  if (barcode === null) {
    // 엑셀 오류 값이 든 칸이면 아래에서 따로 알려 준다.
    if (!r.broken.includes("바코드")) errors.push("바코드가 비어 있어요.");
  } else if (!isEan13(barcode)) {
    errors.push(
      /^\d+(\.\d+)?e\+?\d+$/i.test(barcode)
        ? "바코드가 숫자 모양(1.23E+12)으로 바뀌어 있어요. 엑셀에서 바코드 칸을 텍스트로 바꾼 뒤 다시 적으세요."
        : /^\d{13}$/.test(barcode)
          ? "바코드 끝 숫자(검사 숫자)가 맞지 않아요."
          : "바코드는 13자리 숫자예요.",
    );
  }

  if (r.broken.length > 0) errors.push(`엑셀 오류 값(#N/A 등)이 든 칸이 있어요: ${r.broken.join(", ")}. 파일에서 고친 뒤 올리세요.`);

  return { row: r.row, name, category, price, barcode, errors };
}

interface ExistingRow {
  id: number;
  name: string;
  category: string;
  price: string;
  barcode: string | null;
  version: string;
  name_key: string;
}

/**
 * 파일 줄을 있던 상품과 바코드로 맞춰 본다. 바코드가 없는 줄은 이름으로 맞추지 않고 오류로 둔다(바코드는 필수).
 * 바코드가 어느 상품과도 맞지 않으면, 바코드 없는 옛 상품 중 이름이 같은 것에 그 바코드를 붙인다(내보낸 파일에 바코드를 적어 다시 올린 경우).
 * 맞는 상품이 여럿이거나, 파일의 두 줄이 한 상품을 가리키면 어느 것인지 알 수 없어 그 줄은 오류로 둔다.
 */
export async function planProductImport(db: Queryable, rows: readonly ProductImportRow[]): Promise<ProductImportPlan> {
  const norm = rows.map(normalizeProductRow);
  const barcodes = [...new Set(norm.map((n) => n.barcode).filter((b): b is string => b !== null && isEan13(b)))];
  const names = [...new Set(norm.filter((n) => n.name && n.barcode !== null).map((n) => nameKey(n.name)))];
  const { rows: found } = await db.query<ExistingRow>(
    `SELECT id, name, category, price::text AS price, barcode, updated_at::text AS version, ${NAME_KEY_SQL} AS name_key
       FROM products
      WHERE barcode = ANY($1::text[]) OR (barcode IS NULL AND ${NAME_KEY_SQL} = ANY($2::text[]))
      ORDER BY id`,
    [barcodes, names],
  );
  const byKey = new Map<string, ExistingRow[]>();
  for (const p of found) {
    const k = p.barcode ?? `name:${p.name_key}`;
    byKey.set(k, [...(byKey.get(k) ?? []), p]);
  }

  const firstRow = new Map<string, number>();
  const claimed = new Map<number, number>();
  const planned: PlannedProductRow[] = norm.map((n) => {
    const errors = [...n.errors];
    if (n.barcode === null) return { row: n.row, action: "error" as const, values: {}, errors };
    const prevRow = firstRow.get(n.barcode);
    if (prevRow !== undefined) errors.push(`파일 안에 같은 바코드가 또 있어요(${prevRow}행).`);
    else firstRow.set(n.barcode, n.row);
    let existing = byKey.get(n.barcode) ?? [];
    // 바코드로 맞는 상품이 없으면 바코드 없는 같은 이름 상품을 찾는다.
    const byName = existing.length === 0 && n.name !== "";
    if (byName) existing = byKey.get(`name:${nameKey(n.name)}`) ?? [];
    if (existing.length > 1) {
      errors.push(
        !byName
          ? "이 바코드를 쓰는 상품이 여럿이라 어느 것인지 알 수 없어요. 상품 화면에서 겹친 바코드를 정리한 뒤 올리세요."
          : "바코드 없이 이름이 같은 상품이 여럿이라 어느 것인지 알 수 없어요. 상품 화면에서 직접 고치세요.",
      );
    }
    const cur = existing.length === 1 ? existing[0]! : undefined;
    if (cur) {
      const prev = claimed.get(cur.id);
      if (prev !== undefined) errors.push(`파일 안에서 같은 상품을 또 고쳐요(${prev}행).`);
      else claimed.set(cur.id, n.row);
    }
    if (existing.length === 0 && n.price === undefined && n.name) errors.push("새 상품은 점수를 적어야 해요.");
    if (errors.length > 0) return { row: n.row, action: "error" as const, values: {}, errors };

    if (!cur) {
      const values: ProductFields = { name: n.name, category: n.category ?? "", price: n.price!, barcode: n.barcode };
      return { row: n.row, action: "new" as const, values, errors };
    }

    const before: ProductFields = { name: cur.name, category: cur.category, price: Number(cur.price), barcode: cur.barcode };
    const want: Partial<ProductFields> = {};
    // 바코드로 맞췄으면 이름도 파일대로. 이름으로 맞췄으면 띄어쓰기·대소문자만 다를 수 있어 그대로 둔다.
    if (byName) want.barcode = n.barcode;
    else want.name = n.name;
    if (n.category !== undefined) want.category = n.category;
    if (n.price !== undefined) want.price = n.price;
    const values: Partial<ProductFields> = {};
    const was: Partial<ProductFields> = { name: before.name };
    for (const k of Object.keys(want) as (keyof ProductFields)[]) {
      const b = before[k];
      // 옛 데이터의 이름·분류가 공백만 다르면(겹친 띄어쓰기 등) 바꾸지 않는다. 분류 정책이 옛 글자 그대로 걸려 있을 수 있다.
      const same = typeof b === "string" && (k === "name" || k === "category") ? tidyName(b) === want[k] : want[k] === b;
      if (!same) {
        (values as Record<string, unknown>)[k] = want[k];
        (was as Record<string, unknown>)[k] = b;
      }
    }
    return {
      row: n.row,
      action: Object.keys(values).length ? ("update" as const) : ("same" as const),
      productId: cur.id,
      values,
      before: was,
      version: cur.version,
      errors,
    };
  });

  const count = (a: Action) => planned.filter((p) => p.action === a).length;
  const digest = createHash("sha256")
    .update(JSON.stringify(planned.map((p) => [p.row, p.action, p.productId ?? null, p.version ?? null, p.values])))
    .digest("base64url");
  return {
    rows: planned,
    summary: { total: planned.length, new: count("new"), update: count("update"), same: count("same"), error: count("error"), digest },
  };
}

export function productPlanView(plan: ProductImportPlan) {
  return {
    summary: plan.summary,
    rows: plan.rows.map((r) => ({ row: r.row, action: r.action, productId: r.productId, values: r.values, before: r.before, errors: r.errors })),
  };
}

export function sameProductSummary(a: ProductImportSummary, b: ProductImportSummary): boolean {
  return (Object.keys(a) as (keyof ProductImportSummary)[]).every((k) => a[k] === b[k]);
}

/** 계획대로 넣고 고친다. 트랜잭션 안에서 부른다. */
export async function applyProductImport(db: Queryable, plan: ProductImportPlan): Promise<{ created: number; updated: number; createdIds: number[] }> {
  let created = 0;
  let updated = 0;
  const createdIds: number[] = [];
  for (const r of plan.rows) {
    if (r.action === "new") {
      const v = r.values as ProductFields;
      const { rows } = await db.query<{ id: number }>("INSERT INTO products(name, category, price, barcode) VALUES ($1, $2, $3, $4) RETURNING id", [
        v.name,
        v.category,
        v.price,
        v.barcode,
      ]);
      createdIds.push(rows[0]!.id);
      created++;
    } else if (r.action === "update") {
      const keys = Object.keys(r.values) as (keyof ProductFields)[];
      const sets = keys.map((k, i) => `${COLUMN[k]} = $${i + 2}`);
      await db.query(`UPDATE products SET ${sets.join(", ")}, updated_at = now() WHERE id = $1`, [r.productId, ...keys.map((k) => r.values[k])]);
      updated++;
    }
  }
  return { created, updated, createdIds };
}

/** 감사 기록용: 고친 상품마다 바뀐 칸의 전후 값. */
export function productImportChanges(plan: ProductImportPlan) {
  return plan.rows
    .filter((r) => r.action === "update")
    .map((r) => {
      const keys = Object.keys(r.values) as (keyof ProductFields)[];
      return {
        product_id: r.productId!,
        before: Object.fromEntries(keys.map((k) => [k, r.before?.[k] ?? null])),
        after: r.values,
      };
    });
}

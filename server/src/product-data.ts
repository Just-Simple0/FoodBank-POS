import { z } from "zod";
import { tidyName } from "./customer-data.js";
import { isEan13 } from "./points.js";
import { text } from "./text.js";

export const NAME_MAX = 60;
export const CATEGORY_MAX = 30;
export const PRICE_MAX = 999.5;

/** 점수는 0부터 999.5까지 0.5점 단위. */
export function isPrice(v: number): boolean {
  return Number.isFinite(v) && v >= 0 && v <= PRICE_MAX && Number.isInteger(v * 2);
}

/** 바코드 칸의 띄어쓰기·하이픈을 뗀다. 빈 값은 null. */
export function tidyBarcode(s: string): string | null {
  const v = s.replace(/[\s-]/g, "");
  return v === "" ? null : v;
}

export interface ProductFields {
  name: string;
  category: string;
  price: number;
  barcode: string | null;
}

/** 상품 한 개의 입력. 이름·분류는 앞뒤 공백을 떼고 가운데 공백은 하나로(분류 정책과 같은 글자로 맞게). */
export const productInput = z.object({
  name: text().pipe(z.string().transform(tidyName).pipe(z.string().min(1, "상품 이름을 적으세요.").max(NAME_MAX))),
  category: text().pipe(z.string().transform(tidyName).pipe(z.string().max(CATEGORY_MAX))).default(""),
  price: z.number().refine(isPrice, "점수는 0부터 999.5까지 0.5점 단위로 적으세요."),
  barcode: z
    .string()
    .transform(tidyBarcode)
    .refine((v) => v === null || isEan13(v), "바코드는 13자리(EAN-13)여야 해요.")
    .nullable()
    .default(null),
});

export const COLUMN: Record<keyof ProductFields, string> = { name: "name", category: "category", price: "price", barcode: "barcode" };

export function diffProduct(before: ProductFields, after: ProductFields): Partial<ProductFields> {
  const out: Partial<ProductFields> = {};
  for (const k of Object.keys(COLUMN) as (keyof ProductFields)[]) {
    if (before[k] !== after[k]) (out as Record<string, unknown>)[k] = after[k];
  }
  return out;
}

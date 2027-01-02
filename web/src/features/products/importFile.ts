import type { ProductImportRow } from "../../api/products";
import { writeTemplate, type TemplateColumn } from "../../lib/importTemplate";
import { matchAliases, normHeader } from "../../lib/sheetHeader";
import { readFirstSheet, XlsxError, type SheetRow } from "../../lib/xlsx";

/** 상품 목록 엑셀을 서버에 보낼 줄로 바꾼다. 내보내기·양식과 같은 칸 이름을 먼저 본다. */

type Field = "name" | "category" | "price" | "barcode";

/** 서버가 칸마다 받는 글자 수. */
const MAX_CELL = 200;

/** 머리줄 이름(공백·괄호 등을 뺀 소문자)과 맞춰 볼 이름들. 앞에 있을수록 먼저. */
const ALIASES: Record<Field, string[]> = {
  name: ["상품명", "상품이름", "품명", "품목", "상품", "이름", "name"],
  category: ["분류", "카테고리", "category"],
  // 「점수새상품만」은 양식의 「점수 (새 상품만 *)」.
  price: ["점수", "점수새상품만", "가격", "단가", "price"],
  barcode: ["바코드", "barcode", "ean", "ean13"],
};

export const FIELD_LABEL: Record<Field, string> = { name: "상품 이름", category: "분류", price: "점수", barcode: "바코드" };

export interface ColumnMap {
  headerRow: number;
  fields: Partial<Record<Field, number>>;
}

/**
 * 위에서 20줄 안에서 상품 이름 칸과 점수·바코드 칸이 함께 있는 줄을 머리줄로 본다(위에 제목 줄이 있어도 된다).
 * "상품"만 적힌 제목 줄을 머리줄로 잘못 고르지 않게, 이름 칸만 있는 줄은 다른 줄이 없을 때만 쓴다.
 */
export function findColumns(rows: SheetRow[]): ColumnMap | null {
  let nameOnly: ColumnMap | null = null;
  for (const r of rows.slice(0, 20)) {
    const heads = r.cells.map(normHeader);
    if (!heads.some((h) => ALIASES.name.includes(h))) continue;
    const used = new Set<number>();
    const fields: ColumnMap["fields"] = matchAliases(heads, ALIASES, used);
    if (fields.price === undefined && fields.barcode === undefined) {
      nameOnly ??= { headerRow: r.row, fields };
      continue;
    }
    return { headerRow: r.row, fields };
  }
  return nameOnly;
}

export interface ParsedProducts {
  rows: ProductImportRow[];
  columns: ColumnMap;
}

export function rowsFromSheet(sheet: SheetRow[]): ParsedProducts {
  const columns = findColumns(sheet);
  if (!columns) throw new XlsxError("상품명 칸을 찾지 못했어요. 빈 양식을 받아 칸 이름을 맞춰 주세요.");
  const { fields } = columns;
  // 바코드 칸이 없으면 모든 줄이 오류가 되니 미리 보기까지 가지 않고 바로 알린다.
  if (fields.barcode === undefined) throw new XlsxError("바코드 칸을 찾지 못했어요. 빈 양식을 받아 칸 이름을 맞춰 주세요.");
  // 서버는 칸마다 200자까지 받는다. 더 긴 칸은 잘라 보내고, 서버가 "60자를 넘어요" 같은 줄 오류로 알려 준다.
  const at = (r: SheetRow, i: number | undefined) => (i === undefined ? "" : (r.cells[i] ?? "").trim().slice(0, MAX_CELL));
  const rows: ProductImportRow[] = [];
  for (const r of sheet) {
    if (r.row <= columns.headerRow) continue;
    const row: ProductImportRow = {
      row: r.row,
      name: at(r, fields.name),
      // 분류 칸이 없는 파일은 있던 분류를 그대로 둔다.
      category: fields.category === undefined ? null : at(r, fields.category),
      price: at(r, fields.price),
      barcode: at(r, fields.barcode),
      broken: [],
    };
    // 엑셀 오류 값(#N/A 등)이 든 칸은 빈 칸으로 읽히니 그 줄을 오류로 보낸다.
    const errCols = new Set(r.errors ?? []);
    for (const [f, i] of Object.entries(fields) as [Field, number][]) {
      if (errCols.has(i)) row.broken.push(FIELD_LABEL[f]);
    }
    if (row.broken.length === 0 && Object.values(fields).every((i) => at(r, i) === "")) continue;
    rows.push(row);
  }
  return { rows, columns };
}

export async function parseProductFile(file: File): Promise<ParsedProducts> {
  const buf = new Uint8Array(await file.arrayBuffer());
  return rowsFromSheet(readFirstSheet(buf));
}

export const PRODUCT_COLUMNS = ["상품명", "분류", "점수", "바코드"];
export const PRODUCT_WIDTHS = [30, 14, 8, 16];

/** 내보낸 파일과 같은 칸이라 내보낸 파일을 고쳐 다시 올려도 된다. 적는 방법은 서버의 검사(product-import.ts)와 맞춘다. */
const TEMPLATE: TemplateColumn[] = [
  { name: "상품명", must: true, width: 30, how: "60자까지 적어요.", example: "라면 5개입" },
  {
    name: "분류",
    width: 16,
    how: "앱에 있는 분류와 똑같이 30자까지 적어요. 다르게 적으면 새 분류가 돼요. 비우면 분류가 없어지고, 있던 상품의 분류도 지워져요.",
    example: "라면",
  },
  { name: "점수", must: true, mustFor: "새 상품만", width: 19, how: "0부터 999.5까지 0.5점 단위로 숫자만 적어요. 있던 상품은 비우면 점수가 그대로예요.", example: "2.5", number: true },
  {
    name: "바코드",
    must: true,
    width: 19,
    how: "상품에 적힌 숫자 13자리를 그대로 적어요. 이 칸은 글자로 되어 있어 0이 빠지지 않아요. 바코드가 없는 상품은 앱의 상품 추가에서 바코드를 만들어 넣어 주세요.",
    example: "8800000000015",
  },
];

/** 빈 양식. */
export function templateFile(): Uint8Array {
  return writeTemplate({
    sheetName: "상품",
    columns: TEMPLATE,
    intro: "상품 시트에 한 줄에 상품 하나씩 적어 주세요. 이 시트는 읽지 않으니 지우지 않아도 돼요.",
    note: "바코드가 같은 상품이 앱에 있으면 그 상품을 적은 대로 고쳐요.",
  });
}

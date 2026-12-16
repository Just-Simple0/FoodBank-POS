import type { ProductImportRow } from "../../api/products";
import { readFirstSheet, XlsxError, writeSheet, type SheetRow } from "../../lib/xlsx";

/** 상품 목록 엑셀을 서버에 보낼 줄로 바꾼다. 내보내기·양식과 같은 칸 이름을 먼저 본다. */

type Field = "name" | "category" | "price" | "barcode";

/** 머리줄 이름(공백·괄호 등을 뺀 소문자)과 맞춰 볼 이름들. 앞에 있을수록 먼저. */
/** 서버가 칸마다 받는 글자 수. */
const MAX_CELL = 200;

const ALIASES: Record<Field, string[]> = {
  name: ["상품명", "상품이름", "품명", "품목", "상품", "이름", "name"],
  category: ["분류", "카테고리", "category"],
  price: ["점수", "가격", "단가", "price"],
  barcode: ["바코드", "barcode", "ean", "ean13"],
};

export const FIELD_LABEL: Record<Field, string> = { name: "상품 이름", category: "분류", price: "점수", barcode: "바코드" };

const normHeader = (s: string) => s.toLowerCase().replace(/[\s()[\]{}\-_:.·/]/g, "");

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
    const fields: ColumnMap["fields"] = {};
    const used = new Set<number>();
    for (const f of Object.keys(ALIASES) as Field[]) {
      for (const alias of ALIASES[f]) {
        const i = heads.findIndex((h, idx) => h === alias && !used.has(idx));
        if (i >= 0) {
          fields[f] = i;
          used.add(i);
          break;
        }
      }
    }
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
  if (!columns) throw new XlsxError("상품 이름 칸(상품명·이름)을 찾지 못했어요. 양식을 내려받아 칸 이름을 맞춰 주세요.");
  const { fields } = columns;
  if (fields.price === undefined && fields.barcode === undefined) {
    throw new XlsxError("점수 칸이나 바코드 칸을 찾지 못했어요. 양식을 내려받아 칸 이름을 맞춰 주세요.");
  }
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

/** 빈 양식. 내보낸 파일과 같은 칸이라 내보낸 파일을 고쳐 다시 올려도 된다. */
export function templateFile(): Uint8Array {
  return writeSheet({ sheetName: "상품", header: PRODUCT_COLUMNS, rows: [], widths: PRODUCT_WIDTHS });
}

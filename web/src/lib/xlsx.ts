import { strToU8, unzipSync, zipSync, type Unzipped } from "fflate";
import { josa } from "./josa";
import { saveBlob } from "./saveBlob";

/**
 * 엑셀(.xlsx) 첫 시트를 읽고, 간단한 표를 써 내는 작은 도구.
 * 필요한 것만 한다: 글자·숫자·날짜 칸 읽기, 글자 칸만으로 된 시트 쓰기. 수식은 계산하지 않고 저장된 값을 읽는다.
 */

export class XlsxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XlsxError";
  }
}

/** 올릴 수 있는 파일 크기. 고객 명단은 수천 줄이어도 1MB 안팎이다. */
const MAX_XLSX_BYTES = 10 * 1024 * 1024;
/** 압축을 푼 한 부분의 최대 크기(압축 폭탄 막기). */
const MAX_PART_BYTES = 60 * 1024 * 1024;
/** 풀어낸 부분을 모두 합친 크기 한도. */
const MAX_TOTAL_BYTES = 100 * 1024 * 1024;

export interface SheetRow {
  /** 엑셀의 행 번호(1부터). */
  row: number;
  /** 열 순서대로의 칸 값. 빈 칸은 "". */
  cells: string[];
  /** 엑셀 오류 값(#N/A, #REF! 등)이 든 칸의 열 번호. 값은 ""로 읽는다. */
  errors?: number[];
}

/** 양식에 붙는 안내 시트. 예시가 들어 있어 맨 앞으로 옮겨져도 읽지 않는다. 이름만 같은 보통 시트는 읽게 표의 머리줄까지 본다. */
export const GUIDE_SHEET = "작성 방법";
export const GUIDE_HEADER = ["칸", "꼭 적나요", "적는 방법", "예시"];
const isGuide = (rows: readonly SheetRow[]) => rows.some((r) => GUIDE_HEADER.every((h, i) => r.cells[i] === h));

const NS_ALL = "*";

function parseXml(bytes: Uint8Array | undefined, what: string): Document {
  if (!bytes) throw new XlsxError(`엑셀 파일 안에 ${josa(what, "이/가")} 없어요.`);
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(bytes), "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) throw new XlsxError("엑셀 파일을 읽지 못했어요. 엑셀에서 다시 저장해 보세요.");
  return doc;
}

const byName = (el: Document | Element, name: string) => Array.from(el.getElementsByTagNameNS(NS_ALL, name));
const firstChild = (el: Element, name: string) => byName(el, name)[0];

/** "AB12" → 열 번호 27(0부터). */
function colIndex(ref: string): number {
  const m = /^([A-Z]+)/.exec(ref);
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1]!) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** 엑셀 날짜 일련번호 → 'YYYY-MM-DD'. 1900 체계(1900-02-29 버그 포함)와 1904 체계. */
export function excelSerialToDay(serial: number, date1904 = false): string | null {
  if (!Number.isFinite(serial) || serial < 1) return null;
  const days = Math.floor(serial);
  // 1900 체계의 기준은 1899-12-30(60일째 가짜 2월 29일 뒤로 맞는다).
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const adj = !date1904 && days < 60 ? days + 1 : days;
  const d = new Date(base + adj * 86_400_000);
  const y = d.getUTCFullYear();
  if (y < 1800 || y > 2200) return null;
  return `${y}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

/** 표시 형식이 날짜인지. 따옴표 안의 글자와 [색] 같은 부분은 빼고 y·d가 있는지 본다. */
function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
  return /[yd]/i.test(bare) || /m+[^a-z]*d|d[^a-z]*m+/i.test(bare);
}

function dateStyles(styles: Document | null): Set<number> {
  const out = new Set<number>();
  if (!styles) return out;
  const custom = new Map<number, string>();
  for (const f of byName(styles, "numFmt")) custom.set(Number(f.getAttribute("numFmtId")), f.getAttribute("formatCode") ?? "");
  const xfs = byName(styles, "cellXfs")[0];
  if (!xfs) return out;
  Array.from(xfs.children)
    .filter((x) => x.localName === "xf")
    .forEach((xf, i) => {
      const id = Number(xf.getAttribute("numFmtId") ?? 0);
      if (BUILTIN_DATE_FORMATS.has(id) || (custom.has(id) && isDateFormat(custom.get(id)!))) out.add(i);
    });
  return out;
}

function textOf(el: Element | undefined): string {
  if (!el) return "";
  // 한 칸 안에서 글꼴이 바뀌면 <r><t>로 나뉜다. 읽는 법을 알려 주는 <rPh>(후리가나)는 뺀다.
  const ts = byName(el, "t").filter((t) => !(t.parentElement && t.parentElement.localName === "rPh"));
  return ts.length ? ts.map((t) => t.textContent ?? "").join("") : "";
}

function numberText(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  // 1.0E9 같은 모양 대신 정수는 그대로. 소수는 부동소수 오차(0.30000000000000004)를 정리한다.
  return Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(15)));
}

/** .xlsx의 첫 시트(양식의 작성 방법 시트는 건너뜀)를 줄 단위로 읽는다. 빈 줄은 뺀다. */
export function readFirstSheet(data: Uint8Array): SheetRow[] {
  if (data.byteLength > MAX_XLSX_BYTES) throw new XlsxError("파일이 너무 커요(10MB까지).");
  // xlsx는 zip이다. 옛 .xls(OLE)나 다른 파일이면 머리 글자가 다르다.
  if (!(data[0] === 0x50 && data[1] === 0x4b)) throw new XlsxError(
      ".xlsx 파일만 올릴 수 있어요. 옛 .xls 파일이면 엑셀에서 'Excel 통합 문서(.xlsx)'로 다시 저장하고, 암호가 걸려 있으면 풀어 주세요.",
    );
  let files: Unzipped;
  let tooBig = false;
  let total = 0;
  try {
    files = unzipSync(data, {
      // 읽는 데 필요한 부분만 푼다. 한 부분과 모두 합친 크기에 한도를 둬 압축 폭탄을 막는다.
      filter: (f) => {
        const wanted =
          f.name === "xl/workbook.xml" ||
          f.name === "xl/_rels/workbook.xml.rels" ||
          f.name === "xl/sharedStrings.xml" ||
          f.name === "xl/styles.xml" ||
          /^xl\/worksheets\/[^/]+\.xml$/.test(f.name);
        if (!wanted || tooBig) return false;
        total += f.originalSize;
        if (f.originalSize > MAX_PART_BYTES || total > MAX_TOTAL_BYTES) tooBig = true;
        return !tooBig;
      },
    });
  } catch {
    throw new XlsxError("엑셀 파일을 열지 못했어요. 파일이 깨졌거나 암호가 걸려 있을 수 있어요.");
  }
  if (tooBig) throw new XlsxError("엑셀 파일 안의 내용이 너무 커요. 시트 하나에 고객 명단만 남겨 다시 저장하세요.");

  const wb = parseXml(files["xl/workbook.xml"], "통합 문서");
  const date1904 = byName(wb, "workbookPr").some((p) => ["1", "true"].includes(p.getAttribute("date1904") ?? ""));
  const sheets = byName(wb, "sheet");
  if (sheets.length === 0) throw new XlsxError("엑셀 파일에 시트가 없어요.");
  const rels = parseXml(files["xl/_rels/workbook.xml.rels"], "연결 정보");
  const shared = files["xl/sharedStrings.xml"] ? byName(parseXml(files["xl/sharedStrings.xml"], "글자 목록"), "si").map((si) => textOf(si)) : [];
  const dates = dateStyles(files["xl/styles.xml"] ? parseXml(files["xl/styles.xml"], "서식") : null);

  const open = (sheet: Element) => {
    const rid =
      sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ??
      sheet.getAttribute("r:id");
    const rel = byName(rels, "Relationship").find((r) => r.getAttribute("Id") === rid);
    const target = rel?.getAttribute("Target") ?? "worksheets/sheet1.xml";
    const path = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
    return sheetRows(parseXml(files[path], "시트"), { shared, dates, date1904 });
  };
  for (const sheet of sheets) {
    const rows = open(sheet);
    if (sheet.getAttribute("name") !== GUIDE_SHEET || !isGuide(rows)) return rows;
  }
  throw new XlsxError("작성 방법 시트만 있어요. 빈 양식을 다시 받아 첫 시트에 적어 주세요.");
}

function sheetRows(ws: Document, { shared, dates, date1904 }: { shared: string[]; dates: ReadonlySet<number>; date1904: boolean }): SheetRow[] {
  const out: SheetRow[] = [];
  let lastRow = 0;
  for (const r of byName(ws, "row")) {
    const rowNo = Number(r.getAttribute("r")) || lastRow + 1;
    lastRow = rowNo;
    const cells: string[] = [];
    const errors: number[] = [];
    let lastCol = -1;
    for (const c of Array.from(r.children).filter((x) => x.localName === "c")) {
      const ref = c.getAttribute("r");
      const col = ref ? colIndex(ref) : lastCol + 1;
      lastCol = col;
      if (col < 0 || col > 300) continue;
      const t = c.getAttribute("t") ?? "n";
      const v = firstChild(c, "v")?.textContent ?? "";
      let text: string;
      if (t === "s") text = shared[Number(v)] ?? "";
      else if (t === "inlineStr") text = textOf(firstChild(c, "is"));
      else if (t === "e") {
        text = "";
        errors.push(col);
      } else if (t === "str") text = v;
      else if (t === "b") text = v === "1" ? "TRUE" : "FALSE";
      else if (t === "d") text = v.slice(0, 10);
      else if (v !== "" && dates.has(Number(c.getAttribute("s") ?? 0))) text = excelSerialToDay(Number(v), date1904) ?? numberText(v);
      else text = v === "" ? "" : numberText(v);
      while (cells.length < col) cells.push("");
      cells[col] = text.trim();
    }
    if (errors.length > 0) out.push({ row: rowNo, cells, errors });
    else if (cells.some((x) => x !== "")) out.push({ row: rowNo, cells });
  }
  return out;
}

// ── 쓰기 ──────────────────────────────────────────────

export function esc(s: string): string {
  return s
    // XML 1.0에 쓸 수 없는 제어 문자는 뺀다.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function colName(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** 쓸 칸 값. 숫자는 엑셀에서 더하고 정렬할 수 있게 숫자 칸으로 쓴다. */
export type SheetCell = string | number;

/** writeSheet의 서식: 0은 보통, 1은 굵게. */
const STYLES =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  `<fonts count="2"><font><sz val="11"/><name val="맑은 고딕"/></font><font><b/><sz val="11"/><name val="맑은 고딕"/></font></fonts>` +
  `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
  `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>` +
  `</styleSheet>`;

/**
 * 한 시트짜리 표를 만든다. 첫 줄(머리줄)은 굵게. 글자 값은 글자 칸(inlineStr)이라 '='로 시작해도
 * 수식이 되지 않고, 0으로 시작하는 전화번호도 그대로 남는다.
 * boldRows: 굵게 쓸 본문 줄 번호(rows 안에서 0부터, 예: 소계 줄).
 */
export function writeSheet(opts: { sheetName: string; header: string[]; rows: SheetCell[][]; widths?: number[]; boldRows?: ReadonlySet<number> }): Uint8Array {
  const { header, rows, widths, boldRows } = opts;
  const sheetName = esc(opts.sheetName.replace(/[\\/?*[\]:]/g, "").slice(0, 31) || "Sheet1");
  const cellXml = (v: SheetCell, ref: string, style: number) =>
    typeof v === "number" && Number.isFinite(v)
      ? `<c r="${ref}"${style ? ` s="${style}"` : ""}><v>${v}</v></c>`
      : `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ""}><is><t xml:space="preserve">${esc(String(v))}</t></is></c>`;
  const rowXml = (cells: SheetCell[], r: number, style: number) => `<row r="${r}">${cells.map((v, i) => cellXml(v, `${colName(i)}${r}`, style)).join("")}</row>`;
  const cols = widths?.length
    ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>`
    : "";
  const sheet =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/>${cols}` +
    `<sheetData>${rowXml(header, 1, 1)}${rows.map((r, i) => rowXml(r, i + 2, boldRows?.has(i) ? 1 : 0)).join("")}</sheetData></worksheet>`;

  return packBook([{ name: sheetName, xml: sheet }], STYLES);
}

/** 시트와 서식 XML을 .xlsx 하나로 묶는다. 시트 이름은 esc를 거친 글자로 받는다. */
export function packBook(sheets: { name: string; xml: string }[], styles: string): Uint8Array {
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
        sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") +
        `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
        `</Types>`,
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
        `</Relationships>`,
    ),
    "xl/workbook.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
        `<sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("") +
        `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        `</Relationships>`,
    ),
    "xl/styles.xml": strToU8(styles),
  };
  sheets.forEach((s, i) => (files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(s.xml)));
  return zipSync(files, { level: 6 });
}

/** 만든 파일을 내려받게 한다. */
export function downloadBytes(bytes: Uint8Array, filename: string) {
  saveBlob(new Blob([bytes as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), filename);
}

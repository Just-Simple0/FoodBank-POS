import { colName, esc, GUIDE_HEADER, GUIDE_SHEET, packBook } from "./xlsx";

/** 엑셀 올리기의 빈 양식. 첫 시트에 적고, 둘째 시트에 적는 방법과 예시가 있다(올릴 때는 첫 시트만 읽는다). */

export interface TemplateColumn {
  name: string;
  /** 꼭 적는 칸. 머리줄이 진한 초록이고 이름 뒤에 *가 붙는다. */
  must?: boolean;
  /** 늘 꼭 적는 것은 아닐 때, 머리줄의 * 앞과 안내의 「꼭 적어요」 앞에 적을 말(예: 새 상품만). */
  mustFor?: string;
  width: number;
  how: string;
  example: string;
  /** 목록에서 고르는 칸. other가 있으면 목록 밖의 글자도 그 말로 한 번 묻고 받는다(없으면 막는다). */
  list?: { values: readonly string[]; other?: string };
  /** 숫자로 적는 칸. 나머지 칸은 글자 칸이라 앞의 0이 남고, 3-1 같은 글자가 날짜로 바뀌지 않는다. */
  number?: boolean;
}

/** 머리줄 아래로 목록과 글자 칸 안내를 둘 줄. 한 번에 올릴 수 있는 5,000줄과 같다. */
const LAST_ROW = 5001;

const S = { plain: 0, input: 1, must: 2, optional: 3, title: 4, cell: 5, name: 6, mustCell: 7 } as const;

const FONT = `<name val="맑은 고딕"/>`;
const solid = (rgb: string) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${rgb}"/><bgColor indexed="64"/></patternFill></fill>`;
const side = (name: string) => `<${name} style="thin"><color rgb="FFD4D4D4"/></${name}>`;
/** numFmtId 49는 글자(@) 칸. */
const xf = (font: number, fill: number, border: number, align: string, text = true) =>
  `<xf numFmtId="${text ? 49 : 0}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"${text ? ' applyNumberFormat="1"' : ""} applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment ${align}/></xf>`;
const WRAP = `vertical="top" wrapText="1"`;

const STYLES =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  `<fonts count="5"><font><sz val="11"/>${FONT}</font><font><b/><sz val="11"/>${FONT}</font>` +
  `<font><b/><sz val="11"/><color rgb="FFFFFFFF"/>${FONT}</font><font><b/><sz val="11"/><color rgb="FF163D20"/>${FONT}</font>` +
  `<font><b/><sz val="13"/><color rgb="FF163D20"/>${FONT}</font></fonts>` +
  `<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${solid("163D20")}${solid("E7F4E5")}</fills>` +
  `<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>` +
  `<border>${["left", "right", "top", "bottom"].map(side).join("")}<diagonal/></border></borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  // S의 차례와 같아야 한다.
  `<cellXfs count="8"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `${xf(2, 2, 1, `vertical="center"`)}${xf(3, 3, 1, `vertical="center"`)}${xf(4, 0, 0, `vertical="center"`, false)}` +
  `${xf(0, 0, 1, WRAP)}${xf(1, 0, 1, WRAP)}${xf(1, 3, 1, WRAP)}</cellXfs>` +
  `</styleSheet>`;

const row = (r: number, cells: [text: string, style: number][], height?: number) =>
  `<row r="${r}"${height ? ` ht="${height}" customHeight="1"` : ""}>` +
  cells.map(([text, style], i) => `<c r="${colName(i)}${r}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${esc(text)}</t></is></c>`).join("") +
  `</row>`;

const cols = (list: { width: number; style?: number }[]) =>
  `<cols>${list.map(({ width, style }, i) => `<col min="${i + 1}" max="${i + 1}" width="${width}"${style ? ` style="${style}"` : ""} customWidth="1"/>`).join("")}</cols>`;

const worksheet = (view: string, body: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  `<sheetViews>${view}</sheetViews><sheetFormatPr defaultRowHeight="15"/>${body}</worksheet>`;

/** 글자 칸의 숫자에 붙는 초록 세모를 끈다. 세모에서 '숫자로 변환'을 누르면 앞의 0이 사라진다. */
const noMarks = (sqref: string) => `<ignoredErrors><ignoredError sqref="${sqref}" numberStoredAsText="1"/></ignoredErrors>`;

/** 첫 시트. 엑셀은 worksheet 안의 차례(cols, sheetData, dataValidations, ignoredErrors)가 다르면 파일이 깨졌다고 한다. */
function inputSheet(columns: readonly TemplateColumn[]): string {
  const lists = columns.flatMap(({ name, list }, i) => {
    if (!list) return [];
    const at = `${colName(i)}2:${colName(i)}${LAST_ROW}`;
    const error = list.other ?? `${list.values.join(", ")} 가운데 골라 주세요.`;
    return `<dataValidation type="list"${list.other ? ' errorStyle="warning"' : ""} allowBlank="1" showErrorMessage="1" errorTitle="${esc(name)}" error="${esc(error)}" sqref="${at}"><formula1>${esc(`"${list.values.join(",")}"`)}</formula1></dataValidation>`;
  });
  return worksheet(
    `<sheetView tabSelected="1" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView>`,
    cols(columns.map(({ width, number }) => ({ width, style: number ? S.plain : S.input }))) +
      `<sheetData>${row(1, columns.map((c) => (c.must ? [c.mustFor ? `${c.name} (${c.mustFor} *)` : `${c.name} *`, S.must] : [c.name, S.optional])), 24)}</sheetData>` +
      (lists.length ? `<dataValidations count="${lists.length}">${lists.join("")}</dataValidations>` : "") +
      noMarks(`A2:${colName(columns.length - 1)}${LAST_ROW}`),
  );
}

function guideSheet(columns: readonly TemplateColumn[], intro: string, note: string): string {
  return worksheet(
    `<sheetView workbookViewId="0"/>`,
    cols([{ width: 16 }, { width: 20 }, { width: 74 }, { width: 22 }]) +
      `<sheetData>${row(1, [[intro, S.title]], 28)}${row(2, [[note, S.plain]], 22)}` +
      row(3, GUIDE_HEADER.map((h) => [h, S.must]), 22) +
      columns
        .map((c, i) => row(i + 4, [[c.name, S.name], c.must ? [c.mustFor ? `${c.mustFor} 꼭 적어요` : "꼭 적어요", S.mustCell] : ["비워도 돼요", S.cell], [c.how, S.cell], [c.example, S.cell]]))
        .join("") +
      `</sheetData>` +
      noMarks(`D4:D${columns.length + 3}`),
  );
}

/** intro는 작성 방법 시트의 첫 줄, note는 그 아래 한 줄. */
export function writeTemplate(opts: { sheetName: string; columns: readonly TemplateColumn[]; intro: string; note: string }): Uint8Array {
  return packBook(
    [
      { name: opts.sheetName, xml: inputSheet(opts.columns) },
      { name: GUIDE_SHEET, xml: guideSheet(opts.columns, opts.intro, opts.note) },
    ],
    STYLES,
  );
}

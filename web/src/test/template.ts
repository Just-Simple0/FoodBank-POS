import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { readFirstSheet } from "../lib/xlsx";

/** 빈 양식에 손대는 흉내: 압축을 풀어 한 부분의 글자를 바꾸고 다시 묶는다. */
function edit(bytes: Uint8Array, name: string, change: (xml: string) => string): Uint8Array {
  const files = unzipSync(bytes);
  files[name] = strToU8(change(strFromU8(files[name]!)));
  return zipSync(files);
}

/** 첫 시트의 머리줄 아래에 적는다. */
export const fillTemplate = (bytes: Uint8Array, rows: string[][]) =>
  edit(bytes, "xl/worksheets/sheet1.xml", (xml) => {
    const body = rows.map((r, i) => `<row r="${i + 2}">${r.map((v) => `<c t="inlineStr" s="1"><is><t>${v}</t></is></c>`).join("")}</row>`);
    return xml.replace("</sheetData>", `${body.join("")}</sheetData>`);
  });

/** 작성 방법 시트를 맨 앞으로 옮긴다. */
export const guideFirst = (bytes: Uint8Array) => edit(bytes, "xl/workbook.xml", (xml) => xml.replace(/(<sheet [^>]*>)(<sheet [^>]*>)/, "$2$1"));

/** 작성 방법 표의 줄들(칸, 꼭 적나요, 적는 방법, 예시). */
export const guideRows = (bytes: Uint8Array) =>
  readFirstSheet(edit(guideFirst(bytes), "xl/workbook.xml", (xml) => xml.replace('name="작성 방법"', 'name="안내"')))
    .slice(3)
    .map((r) => r.cells);

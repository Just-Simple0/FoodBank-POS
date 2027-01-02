import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { excelSerialToDay, readFirstSheet, writeSheet, XlsxError } from "./xlsx";

// 모두 지어낸 값.
const xml = (s: string) => strToU8(`<?xml version="1.0" encoding="UTF-8"?>${s}`);
const NS = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;

/** 엑셀이 만드는 것과 비슷한 파일: 공유 글자, 날짜 서식, 빠진 칸, 두 번째 시트. */
function excelLike(opts: { date1904?: boolean } = {}) {
  return zipSync({
    "[Content_Types].xml": xml(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`),
    "xl/workbook.xml": xml(
      `<workbook ${NS}>${opts.date1904 ? '<workbookPr date1904="1"/>' : ""}<sheets><sheet name="명단" sheetId="3" r:id="rId7"/><sheet name="다른" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": xml(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml" Type="x"/><Relationship Id="rId7" Target="/xl/worksheets/sheet9.xml" Type="x"/></Relationships>`,
    ),
    "xl/sharedStrings.xml": xml(
      `<sst ${NS}><si><t>성명</t></si><si><t>생년월일</t></si><si><r><t>김</t></r><r><t>하늘</t></r><rPh><t>キム</t></rPh></si><si><t xml:space="preserve"> 비고 </t></si></sst>`,
    ),
    "xl/styles.xml": xml(
      `<styleSheet ${NS}><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy&quot;년&quot; m&quot;월&quot; d&quot;일&quot;"/><numFmt numFmtId="165" formatCode="0.00"/></numFmts><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>`,
    ),
    "xl/worksheets/sheet9.xml": xml(
      `<worksheet ${NS}><sheetData>` +
        `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="s"><v>3</v></c></row>` +
        `<row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3" s="1"><v>17604</v></c><c r="C3"><v>1000000001</v></c><c r="D3" t="inlineStr"><is><t>휠체어</t></is></c></row>` +
        `<row r="4"><c r="A4" t="str"><f>A3</f><v>이바다</v></c><c r="B4" s="2"><v>18629</v></c><c r="C4" s="3"><v>0.30000000000000004</v></c><c r="D4" t="b"><v>1</v></c></row>` +
        `<row r="5"><c r="A5"/></row>` +
        `<row r="6"><c r="A6" t="e"><v>#REF!</v></c><c r="B6" t="e"><v>#N/A</v></c></row>` +
        `</sheetData></worksheet>`,
    ),
    "xl/worksheets/sheet1.xml": xml(`<worksheet ${NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>다른 시트</t></is></c></row></sheetData></worksheet>`),
  });
}

describe("엑셀 읽기", () => {
  it("첫 시트의 글자·날짜·숫자를 읽고 빈 줄은 뺀다", () => {
    const rows = readFirstSheet(excelLike());
    expect(rows).toEqual([
      { row: 1, cells: ["성명", "생년월일", "", "비고"] },
      { row: 3, cells: ["김하늘", "1948-03-12", "1000000001", "휠체어"] },
      { row: 4, cells: ["이바다", "1951-01-01", "0.3", "TRUE"] },
      // 오류 값만 든 줄도 빼지 않고, 어느 칸이 오류인지 알려 준다
      { row: 6, cells: ["", ""], errors: [0, 1] },
    ]);
  });

  it("1904 날짜 체계", () => {
    expect(readFirstSheet(excelLike({ date1904: true }))[1]!.cells[1]).toBe("1952-03-13");
  });

  it("날짜 일련번호", () => {
    expect(excelSerialToDay(1)).toBe("1900-01-01");
    expect(excelSerialToDay(59)).toBe("1900-02-28");
    expect(excelSerialToDay(61)).toBe("1900-03-01");
    expect(excelSerialToDay(17604)).toBe("1948-03-12");
    expect(excelSerialToDay(0)).toBeNull();
  });

  it("xlsx가 아니면 알아듣게 거절한다", () => {
    expect(() => readFirstSheet(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))).toThrow(XlsxError);
    expect(() => readFirstSheet(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]))).toThrow(/열지 못했어요/);
    expect(() => readFirstSheet(zipSync({ "a.txt": strToU8("x") }))).toThrow(/통합 문서/);
  });

  it("이름만 작성 방법인 보통 시트는 전처럼 읽는다", () => {
    expect(readFirstSheet(writeSheet({ sheetName: "작성 방법", header: ["이름"], rows: [["홍길동"]] }))).toEqual([
      { row: 1, cells: ["이름"] },
      { row: 2, cells: ["홍길동"] },
    ]);
  });

  it("양식의 작성 방법 시트만 남았으면 거절한다", () => {
    const guide = writeSheet({ sheetName: "작성 방법", header: ["한 줄에 한 분씩"], rows: [["칸", "꼭 적나요", "적는 방법", "예시"], ["이름", "꼭 적어요", "40자까지", "홍길동"]] });
    expect(() => readFirstSheet(guide)).toThrow(/작성 방법 시트만 있어요/);
  });
});

describe("엑셀 쓰기", () => {
  it("쓴 파일을 다시 읽으면 같다. 수식처럼 보이는 글자와 0으로 시작하는 번호도 글자 그대로", () => {
    const bytes = writeSheet({
      sheetName: "고객/명단",
      header: ["이름", "전화번호", "비고"],
      rows: [
        ["김하늘", "010-0000-0001", "=1+1"],
        ["이<바다>&", "01000000002", "줄\n바꿈\u0007"],
      ],
      widths: [12, 14, 20],
    });
    expect(readFirstSheet(bytes)).toEqual([
      { row: 1, cells: ["이름", "전화번호", "비고"] },
      { row: 2, cells: ["김하늘", "010-0000-0001", "=1+1"] },
      { row: 3, cells: ["이<바다>&", "01000000002", "줄\n바꿈"] },
    ]);
  });

  it("숫자는 숫자 칸으로, 고른 줄은 굵게 쓴다", () => {
    const bytes = writeSheet({ sheetName: "제공내역", header: ["품목", "수량"], rows: [["두부", 2], ["소계", 2.5]], boldRows: new Set([1]) });
    const sheet = strFromU8(unzipSync(bytes)["xl/worksheets/sheet1.xml"]!);
    expect(sheet).toContain('<c r="B2"><v>2</v></c>');
    expect(sheet).toContain('<c r="A3" t="inlineStr" s="1">');
    expect(sheet).toContain('<c r="B3" s="1"><v>2.5</v></c>');
    expect(sheet).not.toContain('<c r="A2" t="inlineStr" s="1">');
    expect(readFirstSheet(bytes)[1]).toEqual({ row: 2, cells: ["두부", "2"] });
  });

  it("줄이 없어도 머리줄만 있는 파일", () => {
    expect(readFirstSheet(writeSheet({ sheetName: "고객", header: ["이름"], rows: [] }))).toEqual([{ row: 1, cells: ["이름"] }]);
  });
});

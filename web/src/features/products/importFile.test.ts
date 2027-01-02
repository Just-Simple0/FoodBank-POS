import { describe, expect, it } from "vitest";
import { readFirstSheet, writeSheet, XlsxError } from "../../lib/xlsx";
import { isEan13 } from "../../lib/points";
import { fillTemplate, guideFirst, guideRows } from "../../test/template";
import { PRODUCT_COLUMNS, rowsFromSheet, templateFile } from "./importFile";

// 모두 지어낸 값. 바코드는 200으로 시작하는 매장 내부용 번호.
const sheet = (header: string[], rows: string[][], title?: string) => {
  const all = title ? [[title], [], header, ...rows] : [header, ...rows];
  return readFirstSheet(writeSheet({ sheetName: "s", header: all[0]!, rows: all.slice(1) }));
};

describe("상품 엑셀 칸 맞추기", () => {
  it("제목 줄 아래 머리줄을 찾고, 칸 이름이 달라도 맞추고, 빈 줄은 뺀다", () => {
    const { rows, columns } = rowsFromSheet(
      sheet(
        ["번호", "품 명", "카테고리", "단가", "EAN"],
        [
          ["1", "쌀 10kg", "곡류", "5", "2000000000015"],
          ["", "", "", "", ""],
          ["2", "두부", "", "1.5", ""],
        ],
        "12월 상품표",
      ),
    );
    expect(columns.headerRow).toBe(3);
    expect(rows).toEqual([
      { row: 4, name: "쌀 10kg", category: "곡류", price: "5", barcode: "2000000000015", broken: [] },
      { row: 6, name: "두부", category: "", price: "1.5", barcode: "", broken: [] },
    ]);
  });

  it("\"상품\"만 적힌 제목 줄은 머리줄로 고르지 않고 아래 머리줄을 쓴다", () => {
    const { rows, columns } = rowsFromSheet(sheet(["상품명", "점수", "바코드"], [["두부", "1.5", ""]], "상품"));
    expect(columns.headerRow).toBe(3);
    expect(rows).toEqual([{ row: 4, name: "두부", category: null, price: "1.5", barcode: "", broken: [] }]);
  });

  it("분류 칸이 없으면 category는 null(있던 분류를 둔다)", () => {
    const { rows } = rowsFromSheet(sheet(["상품명", "점수", "바코드"], [["라면", "1", "2000000000015"]]));
    expect(rows[0]!.category).toBeNull();
    expect(rows[0]!.barcode).toBe("2000000000015");
  });

  it("서버가 받는 200자보다 긴 칸은 잘라 보낸다(길이 오류는 서버가 줄마다 알려 준다)", () => {
    const { rows } = rowsFromSheet(sheet(["상품명", "바코드"], [["가".repeat(250), "1"]]));
    expect(rows[0]!.name).toHaveLength(200);
  });

  it("이름 칸이나 바코드 칸이 없으면 알려 준다", () => {
    expect(() => rowsFromSheet(sheet(["분류", "점수"], [["곡류", "1"]]))).toThrow(XlsxError);
    expect(() => rowsFromSheet(sheet(["상품명", "분류"], [["라면", "면류"]]))).toThrow(/바코드 칸을 찾지 못했어요/);
    expect(() => rowsFromSheet(sheet(["상품명", "점수"], [["라면", "1"]]))).toThrow(/바코드 칸을 찾지 못했어요/);
  });

  it("빈 양식은 내보내기와 같은 칸이라 그대로 읽힌다", () => {
    const s = readFirstSheet(templateFile());
    // 있던 상품은 점수를 비워도 그대로라, 첫 시트에서도 늘 꼭 적는 칸과 가려 적는다.
    expect(s[0]!.cells).toEqual(["상품명 *", "분류", "점수 (새 상품만 *)", "바코드 *"]);
    expect(s[0]!.cells.map((h) => h.replace(/ .*/, ""))).toEqual(PRODUCT_COLUMNS);
    const { columns, rows } = rowsFromSheet(s);
    expect(columns.fields).toEqual({ name: 0, category: 1, price: 2, barcode: 3 });
    expect(rows).toEqual([]);
  });

  it("양식의 첫 시트에 적은 줄만 읽고 작성 방법의 예시는 읽지 않는다", () => {
    const example = guideRows(templateFile()).map((r) => r[3]!);
    const filled = fillTemplate(templateFile(), [example]);
    const want = [{ row: 2, name: "라면 5개입", category: "라면", price: "2.5", barcode: "8800000000015", broken: [] }];
    expect(rowsFromSheet(readFirstSheet(filled)).rows).toEqual(want);
    expect(rowsFromSheet(readFirstSheet(guideFirst(filled))).rows).toEqual(want);
    expect(isEan13(want[0]!.barcode)).toBe(true);
  });
});

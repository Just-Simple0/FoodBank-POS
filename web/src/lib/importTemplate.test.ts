import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { templateFile as customerTemplate } from "../features/customers/importFile";
import { templateFile as productTemplate } from "../features/products/importFile";

const part = (bytes: Uint8Array, name: string) => new DOMParser().parseFromString(strFromU8(unzipSync(bytes)[name]!), "application/xml");
const all = (el: Document | Element, name: string) => Array.from(el.getElementsByTagName(name));

/** 그 열의 빈 칸이 글자 칸(numFmt 49)인지. */
function textColumns(bytes: Uint8Array): boolean[] {
  const xfs = Array.from(all(part(bytes, "xl/styles.xml"), "cellXfs")[0]!.children);
  return all(part(bytes, "xl/worksheets/sheet1.xml"), "col").map((c) => xfs[Number(c.getAttribute("style") ?? 0)]!.getAttribute("numFmtId") === "49");
}

describe("빈 양식", () => {
  it("적는 시트와 작성 방법 시트가 있고, worksheet 안의 차례가 엑셀이 받는 차례다", () => {
    for (const [bytes, name] of [[customerTemplate(), "고객"], [productTemplate(), "상품"]] as const) {
      expect(all(part(bytes, "xl/workbook.xml"), "sheet").map((s) => s.getAttribute("name"))).toEqual([name, "작성 방법"]);
      const order = ["sheetViews", "sheetFormatPr", "cols", "sheetData", "dataValidations", "ignoredErrors"];
      for (const sheet of ["sheet1", "sheet2"]) {
        const names = Array.from(part(bytes, `xl/worksheets/${sheet}.xml`).documentElement.children).map((c) => c.localName);
        expect(names).toEqual(order.filter((n) => names.includes(n)));
      }
    }
  });

  it("점수 말고는 모두 글자 칸이라 적은 번호의 앞 0이 남는다", () => {
    expect(textColumns(customerTemplate())).toEqual(Array(11).fill(true));
    expect(textColumns(productTemplate())).toEqual([true, true, false, true]);
  });

  it("성별과 상태는 5,000줄까지 목록에서 고르고, 성별은 다른 글자도 묻고 받는다", () => {
    const rules = all(part(customerTemplate(), "xl/worksheets/sheet1.xml"), "dataValidation").map((d) => [d.getAttribute("sqref"), d.textContent, d.getAttribute("errorStyle"), d.getAttribute("allowBlank")]);
    expect(rules).toEqual([
      ["C2:C5001", '"남,여"', "warning", "1"],
      ["D2:D5001", '"지원,중단,제외,사망"', null, "1"],
    ]);
    expect(all(part(productTemplate(), "xl/worksheets/sheet1.xml"), "dataValidations")).toEqual([]);
  });
});

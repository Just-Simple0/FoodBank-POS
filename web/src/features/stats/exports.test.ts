import { describe, expect, it } from "vitest";
import type { LifeRow, ProvisionRow } from "../../api/stats";
import { kstDateTime, lifeSheet, provisionSheet, visitSheet } from "./exports";
import { addMonths, currentQuarter, dayWithWeekday, fiscalLabel, fiscalYears, monthEnd, quickRange } from "./periods";
import { changeOf } from "./StatCards";

// 모두 지어낸 값.
const prov: ProvisionRow = {
  id: 1,
  customerId: 3,
  customerName: "김하늘",
  customerBirth: "1950-01-02",
  providedAt: "2026-12-15T15:30:00.000Z",
  handledBy: "박도움",
  note: "",
  total: 6.5,
  lifelove: false,
  version: 1,
  items: [
    { name: "쌀 10kg", category: "곡류", price: 5, quantity: 1 },
    { name: "두부", category: "", price: 0.5, quantity: 3 },
  ],
};

describe("엑셀 내보내기", () => {
  it("제공 내역은 품목마다 한 줄, 끝에 굵은 소계 줄", () => {
    const s = provisionSheet([prov]);
    expect(kstDateTime(prov.providedAt)).toBe("2026.12.16 00:30");
    expect(s.header.at(-1)).toBe("비고");
    expect(s.rows).toEqual([
      ["2026.12.16 00:30", "김하늘", "1950.01.02", "쌀 10kg", 1, 5, 5, "박도움", ""],
      ["", "", "", "두부", 3, 0.5, 1.5, "", ""],
      ["", "", "", "소계", 4, "", 6.5, "", ""],
    ]);
    // 이번 제공 비고는 제공의 첫 줄에만.
    const noted = provisionSheet([{ ...prov, note: "두유 대신 두부로 바꿔 달라고 하심" }]);
    expect(noted.rows.map((r) => r.at(-1))).toEqual(["두유 대신 두부로 바꿔 달라고 하심", "", ""]);
    expect([...s.boldRows]).toEqual([2]);
    expect(s.filename).toMatch(/^물품제공내역_\d{4}\.\d\d\.\d\d\.xlsx$/);
  });

  it("방문 일자는 한 칸에 모으고, 지워진 고객은 '-'", () => {
    expect(visitSheet([{ key: "l1", customerId: null, name: null, birth: null, dates: ["2026-12-01", "2026-11-03"] }]).rows).toEqual([["-", "", "2026.12.01, 2026.11.03"]]);
  });

  it("생명사랑은 담당자에게 이용자구분·분류 칸이 없다", () => {
    const row: LifeRow = { id: 1, customerId: 3, name: "김하늘", birth: "1950-01-02", gender: "여", providedAt: prov.providedAt, version: 1, userType: "독거노인", category: "기초수급" };
    expect(lifeSheet([row], false).header).toEqual(["성명", "생년월일", "성별"]);
    expect(lifeSheet([row], false).rows[0]).toEqual(["김하늘", "1950.01.02", "여"]);
    expect(lifeSheet([row], true).rows[0]).toEqual(["김하늘", "1950.01.02", "여", "독거노인", "기초수급"]);
  });
});

describe("기간 계산", () => {
  it("바로 고르기", () => {
    expect(quickRange("yesterday", "2026-03-01")).toEqual({ from: "2026-02-28", to: "2026-02-28" });
    expect(quickRange("week", "2026-12-16")).toEqual({ from: "2026-12-10", to: "2026-12-16" });
    expect(quickRange("lastMonth", "2026-01-10")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(monthEnd("2028-02-05")).toBe("2028-02-29");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
  });

  it("회계연도는 3월에 바뀌고, 분기는 달력대로", () => {
    expect(fiscalYears(2, "2026-02-28")).toEqual(["25-26", "24-25"]);
    expect(fiscalYears(1, "2026-03-01")).toEqual(["26-27"]);
    expect(fiscalYears(2, "2099-12-01")).toEqual(["99-00", "98-99"]);
    expect(fiscalLabel("26-27")).toBe("2026년 3월 ~ 2027년 2월");
    expect(currentQuarter("2026-12-16")).toEqual({ year: 2026, q: 4 });
    expect(dayWithWeekday("2026-12-16")).toBe("12월 16일 (수)");
  });

  it("앞 영업일과 견준 변화", () => {
    expect(changeOf(12, 10)).toEqual({ kind: "up", diff: 2, pct: "20" });
    expect(changeOf(2, 3)).toEqual({ kind: "down", diff: 1, pct: "33.3" });
    expect(changeOf(5, 0)).toEqual({ kind: "up", diff: 5, pct: "0" });
    expect(changeOf(4, 4).kind).toBe("same");
  });
});

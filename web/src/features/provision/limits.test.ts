import { describe, expect, it } from "vitest";
import { categoryViolations, type CategoryPolicy } from "../../lib/points";
import { exchangeParts, limitChips, pointParts, roomText, warningTexts } from "./limits";

const policies: CategoryPolicy[] = [
  { category: "음료", mode: "category", limit: 2, active: true },
  { category: "면", mode: "price", limit: 1, active: true },
  { category: "곡물", mode: "category", limit: 1, active: false },
];
const soy = { category: "음료", price: 1.5, quantity: 1 };
const juice = { category: "음료", price: 1, quantity: 2 };

describe("창구 분류 한도", () => {
  it("담은 분류의 켜진 한도만 보이고, 점수별 분류는 담은 점수마다 센다", () => {
    expect(limitChips([], policies)).toEqual([]);
    expect(limitChips([soy], policies).map((c) => [c.category, c.count])).toEqual([["음료", 1]]);
    const lines = [soy, { category: "면", price: 2, quantity: 3 }, { category: "면", price: 1, quantity: 1 }, { category: "곡물", price: 6, quantity: 2 }];
    expect(limitChips(lines, policies).map((c) => [c.category, c.price, c.count, c.limit])).toEqual([
      ["음료", undefined, 1, 2],
      ["면", 1, 1, 1],
      ["면", 2, 3, 1],
    ]);
  });

  it("한도 뒤에 담은 물품의 점수만 넘은 것으로 본다", () => {
    // 두유 1개, 주스 2개: 한도 2개를 넘긴 것은 마지막 주스 1개(1점).
    const lines = [soy, juice];
    expect(pointParts(lines, categoryViolations(lines, policies))).toEqual([{ category: "음료", color: "var(--cat-1)", points: 3.5, over: { points: 1, count: 1 } }]);
    expect(pointParts([soy], [])).toEqual([{ category: "음료", color: "var(--cat-1)", points: 1.5 }]);
  });

  it("교환에서 늘어난 만큼(차액)을 더 담은 물품의 분류에 붙인다", () => {
    const line = (id: number, category: string, price: number, quantity: number) => ({ key: `p${id}`, productId: id, name: "", category, price, quantity });
    const original = [line(1, "조미료", 2, 1), line(2, "간식", 1, 3)];
    // 앞에 있던 간장을 하나 더: 맨 뒤 간식이 아니라 조미료가 2점 늘었다.
    expect(exchangeParts([line(1, "조미료", 2, 2), line(2, "간식", 1, 3)], [], original, ["조미료", "간식", "곡류"]).map((p) => [p.category, p.added])).toEqual([
      ["조미료", 2],
      ["간식", 0],
    ]);
    // 간식을 둘 빼고 7점짜리를 담으면 늘어난 것은 차액 5점.
    expect(exchangeParts([line(1, "조미료", 2, 1), line(2, "간식", 1, 1), line(3, "곡류", 7, 1)], [], original, ["조미료", "간식", "곡류"]).map((p) => p.added)).toEqual([0, 0, 5]);
  });

  it("무엇이 얼마나 넘었는지 문장으로 적는다", () => {
    const lines = [soy, juice, { category: "면", price: 2, quantity: 3 }];
    expect(warningTexts({ violations: categoryViolations(lines, policies), lifeloveRepeat: { quarter: "2026-Q4" } }, "박구름")).toEqual([
      "음료가 한도보다 1개 많아요(3개 · 한도 2개).",
      "면 2점짜리가 한도보다 2개 많아요(3개 · 한도 1개).",
      "박구름님은 이번 분기(2026년 4분기)에 이미 생명사랑을 받았어요.",
    ]);
  });

  it("30점이 안 되면 얼마나 더 담을 수 있는지 적는다(#99)", () => {
    expect(roomText(24)).toBe("합계가 24점이에요. 6점 더 담을 수 있어요.");
    expect(roomText(29.9)).toBe("합계가 29.9점이에요. 0.1점 더 담을 수 있어요.");
    expect(roomText(30)).toBeNull();
    expect(roomText(30.5)).toBeNull();
  });
});

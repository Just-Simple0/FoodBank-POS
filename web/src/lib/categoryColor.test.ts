import { describe, expect, it } from "vitest";
import { categoryColor, categorySlots } from "./category";

describe("분류 색", () => {
  it("담은 차례대로 자리를 얻고, 빠진 분류의 자리는 다음 새 분류가 쓴다. 남은 분류의 색은 그대로다", () => {
    const three = categorySlots([], ["라면", "음료 ", " ", "라면", "쌀"]);
    expect(three).toEqual(["라면", "음료", "쌀"]);
    const two = categorySlots(three, ["쌀", "음료"]);
    expect(two).toEqual(["", "음료", "쌀"]);
    expect(categoryColor("쌀", two)).toBe(categoryColor("쌀", three));
    expect(categorySlots(two, ["쌀", "음료", "간식", "세제"])).toEqual(["간식", "음료", "쌀", "세제"]);
    // 끝의 빈 자리는 남기지 않고, 달라진 것이 없으면 받은 것을 그대로 준다.
    expect(categorySlots(three, ["라면"])).toEqual(["라면"]);
    expect(categorySlots(three, ["쌀", "음료", "라면"])).toBe(three);
  });

  it("아홉 분류까지 모두 다른 색이고, 열째는 처음 색이다. 분류 없음과 모르는 분류는 회색", () => {
    const names = Array.from({ length: 10 }, (_, i) => `분류${i}`);
    const colors = names.map((n) => categoryColor(n, names));
    expect(new Set(colors.slice(0, 9)).size).toBe(9);
    expect(colors[9]).toBe(colors[0]);
    expect(categoryColor(" ", names)).toBe("var(--cat-none)");
    expect(categoryColor("없는 분류", names)).toBe("var(--cat-none)");
  });
});

import { describe, expect, it } from "vitest";
import { categoryViolations, isEan13 } from "../../lib/points";
import { cartReducer, cartTotal, emptyCart } from "./cart";

const rice = { productId: 1, name: "쌀", category: "곡류", price: 5 };
const milk = { productId: 2, name: "두유", category: "음료", price: 1.5 };

describe("장바구니", () => {
  it("같은 상품은 수량을 늘리고, 되돌리기·다시 하기가 된다", () => {
    let c = emptyCart();
    c = cartReducer(c, { type: "add", line: rice, quantity: 1 });
    c = cartReducer(c, { type: "add", line: milk, quantity: 2 });
    c = cartReducer(c, { type: "add", line: rice, quantity: 2 });
    expect(c.lines.map((l) => [l.key, l.quantity])).toEqual([
      ["p1", 3],
      ["p2", 2],
    ]);
    expect(cartTotal(c.lines)).toBe(18);
    c = cartReducer(c, { type: "undo" });
    expect(c.lines.find((l) => l.key === "p1")?.quantity).toBe(1);
    c = cartReducer(c, { type: "redo" });
    expect(c.lines.find((l) => l.key === "p1")?.quantity).toBe(3);
    c = cartReducer(c, { type: "clear" });
    expect(c.lines).toEqual([]);
    c = cartReducer(c, { type: "undo" });
    expect(c.lines).toHaveLength(2);
  });

  it("담은 뒤 고쳐진 상품은 새 점수로 맞추고, 되돌려도 옛 점수가 살아나지 않는다", () => {
    let c = cartReducer(emptyCart(), { type: "add", line: rice, quantity: 1 });
    c = cartReducer(c, { type: "add", line: milk, quantity: 1 });
    c = cartReducer(c, { type: "refresh", products: [{ id: 1, name: "쌀", category: "곡류", price: 6 }] });
    expect(cartTotal(c.lines)).toBe(7.5);
    c = cartReducer(c, { type: "undo" });
    expect(cartTotal(c.lines)).toBe(6);
    // 고쳐진 상품을 다시 찍으면 앞서 담은 것까지 새 점수로.
    c = cartReducer(c, { type: "add", line: { ...rice, price: 7 }, quantity: 1 });
    expect(cartTotal(c.lines)).toBe(14);
  });

  it("수량은 1~999로 맞추고, 바뀌지 않으면 기록을 남기지 않는다", () => {
    let c = cartReducer(emptyCart(), { type: "add", line: rice, quantity: 1 });
    const before = c;
    c = cartReducer(c, { type: "setQty", key: "p1", quantity: 1 });
    expect(c).toBe(before);
    c = cartReducer(c, { type: "setQty", key: "p1", quantity: 0 });
    expect(c.lines[0]?.quantity).toBe(1);
    c = cartReducer(c, { type: "setQty", key: "p1", quantity: 5000 });
    expect(c.lines[0]?.quantity).toBe(999);
  });

  it("0.5점 단위 합계에 부동소수 오차가 없다", () => {
    let c = emptyCart();
    for (let i = 0; i < 3; i++) c = cartReducer(c, { type: "add", line: { productId: 10 + i, name: "x", category: "", price: 0.1 }, quantity: 1 });
    expect(cartTotal(c.lines)).toBe(0.3);
  });
});

describe("점수 계산(서버와 같음)", () => {
  it("분류 정책과 EAN-13", () => {
    expect(
      categoryViolations(
        [
          { category: "라면", price: 1, quantity: 3 },
          { category: "과자", price: 0.5, quantity: 4 },
        ],
        [
          { category: "라면", mode: "category", limit: 2, active: true },
          { category: "과자", mode: "price", limit: 3, active: false },
        ],
      ),
    ).toEqual([{ category: "라면", mode: "category", limit: 2, quantity: 3 }]);
    expect(isEan13("2000000099026")).toBe(true);
    expect(isEan13("2000000099027")).toBe(false);
  });
});

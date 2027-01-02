import { fireEvent, render, screen } from "@testing-library/react";
import { useReducer } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DUR } from "../../lib/motion";
import { stubAnimate, stubReducedMotion } from "../../test/motion";
import { cartReducer, emptyCart } from "./cart";
import { CartTable } from "./CartTable";

let stub: ReturnType<typeof stubAnimate>;
beforeEach(() => {
  stub = stubAnimate();
  // 줄 하나의 높이를 50으로 보고 자리를 셈한다(jsdom은 배치를 하지 않는다).
  vi.spyOn(HTMLTableRowElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLTableRowElement) {
    return new DOMRect(0, this.sectionRowIndex * 50, 400, 50);
  });
});
afterEach(() => {
  stub.restore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const line = (id: number, name: string) => ({ key: `p${id}`, productId: id, name, category: "라면", price: 1, quantity: 1 });
function Cart({ added = null }: { added?: { key: string } | null }) {
  const [cart, dispatch] = useReducer(cartReducer, emptyCart([line(1, "컵라면"), line(2, "봉지라면"), line(3, "비빔면")]));
  return <CartTable cart={cart} dispatch={dispatch} violations={[]} categories={["라면"]} added={added} onBarcode={() => {}} onLostFocus={() => {}} />;
}
const names = () => stub.played.map((p) => p.el.querySelector("b")?.textContent);

describe("담은 물품의 수량 칸", () => {
  it("Esc는 치던 수를 버리고 담겨 있던 수로 되돌리며, 틀렸다는 글도 지운다", () => {
    render(<Cart />);
    const qty = screen.getByRole("textbox", { name: "봉지라면 수량" });
    fireEvent.change(qty, { target: { value: "50" } });
    fireEvent.keyDown(qty, { key: "Escape" });
    expect(qty).toHaveValue("1");
    fireEvent.change(qty, { target: { value: "0" } });
    fireEvent.keyDown(qty, { key: "Enter" });
    expect(screen.getByText("1~999개")).toBeInTheDocument();
    fireEvent.keyDown(qty, { key: "Escape" });
    expect(screen.queryByText("1~999개")).not.toBeInTheDocument();
    // 버릴 것이 없는 Esc는 등록 칸이나 확인 띠의 것이다.
    expect(fireEvent.keyDown(qty, { key: "Escape" })).toBe(true);
  });
});

describe("담은 물품의 움직임", () => {
  it("담을 때마다 그 줄의 바탕만 번쩍인다(같은 상품을 또 담아도)", () => {
    const { rerender } = render(<Cart />);
    expect(stub.played).toHaveLength(0);
    rerender(<Cart added={{ key: "p2" }} />);
    rerender(<Cart added={{ key: "p2" }} />);
    expect(names()).toEqual(["봉지라면", "봉지라면"]);
    for (const { frames } of stub.played) for (const f of frames as Keyframe[]) expect(Object.keys(f)).not.toContain("transform");
  });

  it("뺀 줄은 바로 없어져 옅어지는 그림만 남고, 아래 줄만 있던 자리에서 올라온다", () => {
    render(<Cart />);
    fireEvent.click(screen.getByRole("button", { name: "봉지라면 빼기" }));
    expect(screen.queryByRole("button", { name: "봉지라면 빼기" })).not.toBeInTheDocument();
    const [left, below] = stub.played;
    expect(left!.el).toHaveAttribute("inert");
    expect(left!.el).toHaveTextContent("봉지라면");
    left!.finish();
    expect(screen.queryByText("봉지라면")).not.toBeInTheDocument();
    expect(names()).toEqual(["봉지라면", "비빔면"]);
    expect((below!.frames as Keyframe[])[0]).toEqual({ transform: "translateY(50px)" });
    expect(below!.ms).toBe(DUR.move);
  });

  it("움직임 줄이기면 번쩍이지도 옮겨 가지도 않는다", () => {
    stubReducedMotion();
    const { rerender } = render(<Cart />);
    rerender(<Cart added={{ key: "p2" }} />);
    fireEvent.click(screen.getByRole("button", { name: "봉지라면 빼기" }));
    expect(stub.played).toHaveLength(0);
  });
});

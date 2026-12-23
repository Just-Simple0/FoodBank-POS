import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TOUCH, useKeyboardRoom } from "./touch";

/** 아이패드처럼 화면 높이(innerHeight)는 그대로이고 보이는 높이만 줄어드는 키보드. */
class View extends EventTarget {
  width = 1024;
  height = 768;
  scale = 1;
  to(height: number, width = this.width) {
    this.height = height;
    this.width = width;
    act(() => void this.dispatchEvent(new Event("resize")));
  }
}

function Page() {
  useKeyboardRoom();
  return (
    <>
      <input aria-label="고객" />
      <input aria-label="상품" />
      <button>기록</button>
    </>
  );
}
const varOf = (name: string) => document.documentElement.style.getPropertyValue(name);

describe("태블릿의 화면 키보드", () => {
  let view: View;
  const scrolled: string[] = [];
  let touch = true;
  beforeEach(() => {
    view = new View();
    touch = true;
    scrolled.length = 0;
    vi.stubGlobal("visualViewport", view);
    vi.stubGlobal("innerHeight", 768);
    vi.stubGlobal("requestAnimationFrame", (f: () => void) => (f(), 0));
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: touch && q === TOUCH }));
    Element.prototype.scrollIntoView = function () {
      scrolled.push(this.getAttribute("aria-label") ?? "");
    };
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it("올라오면 보이는 높이와 가려진 높이를 알리고 치던 칸을 올리며, 내려가면 되돌린다", () => {
    render(<Page />);
    act(() => screen.getByLabelText("고객").focus());
    expect(scrolled).toEqual([]);
    view.to(388);
    expect([varOf("--room"), varOf("--keyboard")]).toEqual(["388px", "380px"]);
    expect(scrolled).toEqual(["고객"]);
    // 키보드를 둔 채 다른 칸으로 옮기면 그 칸을, 단추로 옮기면 그대로.
    act(() => screen.getByLabelText("상품").focus());
    act(() => screen.getByRole("button").focus());
    expect(scrolled).toEqual(["고객", "상품"]);
    view.to(768);
    expect([varOf("--room"), varOf("--keyboard")]).toEqual(["", ""]);
  });

  it("주소 줄이 나타나 조금 줄거나 두 손가락으로 키운 것은 키보드로 보지 않는다", () => {
    render(<Page />);
    view.to(700);
    view.scale = 2;
    view.to(350);
    expect(varOf("--room")).toBe("");
  });

  it("기기를 돌려 낮아진 것은 키보드로 보지 않고, 돌린 뒤의 높이를 새 기준으로 쓴다", () => {
    render(<Page />);
    view.to(1024, 768);
    vi.stubGlobal("innerHeight", 700);
    view.to(700, 1024);
    expect(varOf("--room")).toBe("");
    view.to(330);
    expect(varOf("--room")).toBe("330px");
  });

  it("화면을 떠나면 적어 둔 값을 지우고, 마우스를 쓰는 PC에서는 아무 일도 하지 않는다", () => {
    const { unmount } = render(<Page />);
    view.to(388);
    unmount();
    expect(varOf("--room")).toBe("");
    touch = false;
    render(<Page />);
    view.to(768);
    view.to(388);
    expect(varOf("--room")).toBe("");
  });
});

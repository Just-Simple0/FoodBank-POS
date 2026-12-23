import { act, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TOUCH, startKeyboardRoom } from "./touch";

/** 보이는 화면. 아이패드는 키보드가 올라와도 innerHeight가 그대로이고, 안드로이드는 함께 준다. */
class View extends EventTarget {
  width = 1024;
  height = 768;
  scale = 1;
  offsetTop = 0;
  set(now: Partial<Pick<View, "width" | "height" | "scale" | "offsetTop">>, type = "resize") {
    Object.assign(this, now);
    act(() => void this.dispatchEvent(new Event(type)));
  }
}

function Page() {
  useEffect(() => startKeyboardRoom(), []);
  return (
    <>
      <input aria-label="고객" />
      <input aria-label="상품" />
      <button>기록</button>
    </>
  );
}
const NAMES = ["--room", "--below", "--keyboard", "--pan"];
const vars = () => NAMES.map((n) => document.documentElement.style.getPropertyValue(n));
const NONE = ["", "", "", ""];
const tap = (label: string) => act(() => screen.getByLabelText(label).focus());

describe("태블릿의 화면 키보드", () => {
  let view: View;
  const scrolled: string[] = [];
  const media = Object.assign(new EventTarget(), { matches: true });
  beforeEach(() => {
    view = new View();
    media.matches = true;
    scrolled.length = 0;
    vi.stubGlobal("visualViewport", view);
    vi.stubGlobal("innerHeight", 768);
    vi.stubGlobal("requestAnimationFrame", (f: () => void) => (f(), 0));
    vi.stubGlobal("matchMedia", (q: string) => (q === TOUCH ? media : { matches: false }));
    Element.prototype.scrollIntoView = function () {
      scrolled.push(this.getAttribute("aria-label") ?? "");
    };
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it("아이패드: 보이는 높이와 가려진 높이를 알리고 치던 칸을 올리며, 내려가면 되돌린다", () => {
    render(<Page />);
    tap("고객");
    expect(scrolled).toEqual([]);
    view.set({ height: 388 });
    expect(vars()).toEqual(["388px", "380px", "380px", "0px"]);
    expect(scrolled).toEqual(["고객"]);
    // 화면이 밀려 올라가면 고정된 것의 위아래를 그만큼 옮긴다.
    view.set({ offsetTop: 100 }, "scroll");
    expect(vars()).toEqual(["388px", "380px", "280px", "100px"]);
    expect(scrolled).toEqual(["고객"]);
    // 키보드를 둔 채 다른 칸으로 옮기면 그 칸을, 단추로 옮기면 그대로.
    tap("상품");
    act(() => screen.getByRole("button").focus());
    expect(scrolled).toEqual(["고객", "상품"]);
    view.set({ height: 768, offsetTop: 0 });
    expect(vars()).toEqual(NONE);
  });

  it("안드로이드: 화면 자체가 줄므로 고정된 것은 두고 본문 아래만 넓힌다", () => {
    render(<Page />);
    tap("고객");
    vi.stubGlobal("innerHeight", 388);
    view.set({ height: 388 });
    expect(vars()).toEqual(["388px", "380px", "0px", "0px"]);
  });

  it("주소 줄이 나타나 조금 줄거나, 두 손가락으로 키우거나, 글자 칸 밖에서 낮아진 것은 키보드로 보지 않는다", () => {
    render(<Page />);
    tap("고객");
    view.set({ height: 700 });
    view.set({ height: 350, width: 512, scale: 2 });
    expect(vars()).toEqual(NONE);
    act(() => screen.getByRole("button").focus());
    view.set({ height: 400, width: 1024, scale: 1 });
    expect(vars()).toEqual(NONE);
  });

  it("키보드가 올라온 채 기기를 돌리면 돌린 뒤의 높이로 다시 잰다", () => {
    render(<Page />);
    tap("고객");
    view.set({ height: 388 });
    vi.stubGlobal("innerHeight", 1024);
    view.set({ width: 768, height: 690 });
    expect(vars()).toEqual(["690px", "334px", "334px", "0px"]);
    view.set({ height: 1024 });
    expect(vars()).toEqual(NONE);
  });

  it("안드로이드에서 키보드가 올라온 채 돌리면 줄어든 화면 높이에 속지 않는다", () => {
    // 상태 줄과 주소 줄이 80px인 기기.
    vi.stubGlobal("innerHeight", 688);
    vi.stubGlobal("screen", { height: 768 });
    view.height = 688;
    render(<Page />);
    tap("고객");
    vi.stubGlobal("innerHeight", 308);
    view.set({ height: 308 });
    expect(vars()).toEqual(["308px", "380px", "0px", "0px"]);
    vi.stubGlobal("innerHeight", 610);
    vi.stubGlobal("screen", { height: 1024 });
    view.set({ width: 768, height: 610 });
    expect(vars()).toEqual(["610px", "334px", "0px", "0px"]);
    // 다음 칸으로 옮겨도 올리고, 키보드를 내리면 되돌린다.
    tap("상품");
    expect(scrolled).toEqual(["고객", "상품"]);
    vi.stubGlobal("innerHeight", 944);
    view.set({ height: 944 });
    expect(vars()).toEqual(NONE);
  });

  it("아이패드에서는 키보드가 이미 올라온 채 켜져도 알아본다", () => {
    view.height = 388;
    render(
      <>
        <input aria-label="앞 화면" />
      </>,
    );
    tap("앞 화면");
    render(<Page />);
    expect(vars()[0]).toBe("388px");
  });

  it("키보드가 내려가다 다음 화면의 칸에서 다시 올라와도 온 높이를 잊지 않는다", () => {
    render(<Page />);
    tap("고객");
    vi.stubGlobal("innerHeight", 388);
    view.set({ height: 388 });
    act(() => screen.getByLabelText<HTMLInputElement>("고객").blur());
    vi.stubGlobal("innerHeight", 450);
    view.set({ height: 450 });
    tap("상품");
    vi.stubGlobal("innerHeight", 388);
    view.set({ height: 388 });
    expect(vars()).toEqual(["388px", "380px", "0px", "0px"]);
    act(() => screen.getByLabelText<HTMLInputElement>("상품").blur());
    view.set({ height: 768 });
    expect(vars()).toEqual(NONE);
  });

  it("끄면 값을 지우고 더 듣지 않는다", () => {
    const { unmount } = render(<Page />);
    tap("고객");
    view.set({ height: 388 });
    unmount();
    expect(vars()).toEqual(NONE);
    const other = document.body.appendChild(document.createElement("input"));
    other.focus();
    view.set({ height: 380 });
    expect(vars()).toEqual(NONE);
    other.remove();
  });

  it("마우스를 쓰는 PC에서는 아무 일도 하지 않고, 손가락으로 쓰게 바뀌면 그때부터 한다", () => {
    media.matches = false;
    render(<Page />);
    tap("고객");
    view.set({ height: 388 });
    expect(vars()).toEqual(NONE);
    media.matches = true;
    act(() => void media.dispatchEvent(new Event("change")));
    expect(vars()[0]).toBe("388px");
    media.matches = false;
    act(() => void media.dispatchEvent(new Event("change")));
    expect(vars()).toEqual(NONE);
  });
});

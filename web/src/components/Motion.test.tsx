import { act, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubAnimate, stubReducedMotion } from "../test/motion";
import { Curtain } from "./Curtain";
import { MotionItem, MotionList, MotionProvider, useMoves } from "./Motion";
import { RollingNumber } from "./RollingNumber";
import { SidePanel, SplitView } from "./SidePanel";

let stub: ReturnType<typeof stubAnimate>;
beforeEach(() => {
  stub = stubAnimate();
  // jsdom은 크기를 재지 못한다. 0이면 보이지 않는 판으로 보고 내보내지 않으므로 크기를 준다.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
});
afterEach(() => {
  stub.restore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("목록 옆 판의 들고 남", () => {
  const view = (open: string | null) => (
    <SplitView
      panel={
        open && (
          <SidePanel key={open} title={open} onClose={() => {}}>
            <input id="panel-name" aria-label="이름" />
          </SidePanel>
        )
      }
    >
      <p>목록</p>
      <input type="radio" name="kind" aria-label="전체" defaultChecked />
    </SplitView>
  );
  const ghost = () => document.querySelector<HTMLElement>("[data-panel-slot][data-leaving]");
  const ghosts = () => document.querySelectorAll("[data-leaving]").length;
  const slides = () => stub.played.filter((p) => p.el.matches("[data-panel-slot]"));

  it("열 때 한 번 들어오고, 다른 줄을 열어 내용만 바뀔 때는 움직이지 않는다", () => {
    const { rerender } = render(view(null));
    rerender(view("김하나"));
    expect(slides()).toHaveLength(1);
    expect(screen.getByLabelText("이름")).toHaveFocus();
    const n = stub.played.length;
    rerender(view("이두리"));
    expect(stub.played).toHaveLength(n);
    expect(ghost()).toBeNull();
  });

  it("목록은 바로 바뀌고, 바뀌기 전 모습은 읽히지 않는 그림으로만 걷힌다", () => {
    const { rerender } = render(view(null));
    rerender(view("김하나"));
    const old = document.querySelector<HTMLElement>("[data-leaving]")!;
    expect(old).toHaveTextContent("목록");
    expect(old).toHaveAttribute("inert");
    // 고르기 칸의 이름이 남으면 진짜 칸의 고름을 빼앗는다.
    expect(old.querySelector("[name]")).toBeNull();
    expect(screen.getByRole("radio")).toBeChecked();
    stub.played.find((p) => p.el === old)!.finish();
    expect(ghosts()).toBe(0);
  });

  it("닫으면 누를 수도 읽을 수도 없는 그림만 더 짧게 나가고 지워진다", async () => {
    const { rerender } = render(view(null));
    rerender(view("김하나"));
    rerender(view(null));
    // 화면 쪽에서는 바로 닫혔다.
    await waitFor(() => expect(ghost()).not.toBeNull());
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(ghost()).toHaveAttribute("inert");
    expect(ghost()).toHaveStyle({ pointerEvents: "none" });
    expect(document.getElementById("panel-name")).toBeNull();
    expect(document.querySelector(".side-panel")).toBeNull();
    const [enter, leave] = slides();
    expect(leave!.ms).toBeLessThan(enter!.ms);
    leave!.finish();
    expect(ghost()).toBeNull();
  });

  it("나가는 사이 다시 열면 나가던 것은 바로 치우고, 새 판이 초점을 받는다", async () => {
    const { rerender } = render(view(null));
    rerender(view("김하나"));
    rerender(view(null));
    await waitFor(() => expect(ghost()).not.toBeNull());
    rerender(view("이두리"));
    expect(ghost()).toBeNull();
    expect(screen.getByLabelText("이름")).toHaveFocus();
  });

  it("처음부터 판이 열린 주소로 왔거나 화면을 떠날 때는 움직이지 않는다", async () => {
    const { unmount } = render(view("김하나"));
    unmount();
    await act(async () => {});
    expect(stub.played).toHaveLength(0);
    expect(ghosts()).toBe(0);
  });

  it("처음부터 열려 있던 판도 닫을 때는 밀려 나간다", async () => {
    const { rerender } = render(view("김하나"));
    rerender(view(null));
    await waitFor(() => expect(ghost()).not.toBeNull());
    expect(slides()).toHaveLength(1);
  });

  it("닫으며 새로 생긴 줄의 칸도 같은 열의 다른 칸과 함께 옮겨 온다", async () => {
    // 판이 열려 있으면 둘째 칸이 100에, 닫히면 300에서 시작하는 표.
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
      const wide = !document.querySelector("[data-panel-slot]");
      if (this instanceof HTMLTableCellElement) return new DOMRect(this.cellIndex * (wide ? 300 : 100), 0, 100, 20);
      return new DOMRect(0, 0, wide ? 900 : 300, 400);
    });
    const table = (open: boolean, names: string[]) => (
      <SplitView panel={open && <SidePanel title="추가" onClose={() => {}}>{null}</SidePanel>}>
        <table>
          <thead>
            <tr>
              <th>이름</th>
              <th>점수</th>
            </tr>
          </thead>
          <tbody>
            {names.map((n) => (
              <tr key={n}>
                <td>{n}</td>
                <td>{n} 점수</td>
              </tr>
            ))}
          </tbody>
        </table>
      </SplitView>
    );
    const { rerender } = render(table(true, ["쌀"]));
    rerender(table(false, ["새것", "쌀"]));
    const from = (name: string) => stub.played.filter((p) => p.el === screen.getByRole("cell", { name })).at(-1)?.frames;
    expect(from("쌀 점수")).toEqual([{ transform: "translateX(-200px)" }, { transform: "none" }]);
    expect(from("새것 점수")).toEqual(from("쌀 점수"));
    // 목록을 다시 받아 조금 뒤에 들어온 줄도
    rerender(table(false, ["나중 것", "새것", "쌀"]));
    await waitFor(() => expect(from("나중 것 점수")).toEqual(from("쌀 점수")));
  });

  describe("줄 높이가 달라지는 표(제공 내역)", () => {
    // 판이 열리면 찾기 칸이 넓어지고(630) 날짜 칸이 그 옆(642)으로, 닫히면 찾기 350·날짜 636. 줄 높이도 달라진다.
    const tall = (open: boolean) => (
      <SplitView panel={open && <SidePanel title="제공" onClose={() => {}}>{null}</SidePanel>}>
        <div>
          <span data-testid="search">찾기</span>
          <span data-testid="dates">날짜</span>
          {!open && <span>찾을 칸</span>}
        </div>
        <div data-testid="body">
          <table>
            <tbody>
              <tr key={String(open)}>
                <td>쌀</td>
              </tr>
            </tbody>
          </table>
        </div>
      </SplitView>
    );
    beforeEach(() => {
      vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
        const open = !!document.querySelector("[data-panel-slot]:not([data-leaving])");
        if ((this as HTMLElement).dataset.testid === "search") return new DOMRect(0, 0, open ? 630 : 350, 46);
        if ((this as HTMLElement).dataset.testid === "dates") return new DOMRect(open ? 642 : 636, 0, 380, 46);
        return new DOMRect(0, 0, open ? 1020 : 1640, open ? 400 : 600);
      });
    });
    const real = (id: string) => screen.getAllByTestId(id).find((el) => !el.closest("[data-leaving]"))!;
    const of = (el: Element) => stub.played.filter((p) => p.el === el).map((p) => p.frames);

    it("닫을 때 날짜 칸은 옛 자리에서 옮겨 오고, 걷히는 그림에는 도구가 남지 않는다", () => {
      const { rerender } = render(tall(true));
      rerender(tall(false));
      expect(of(real("dates"))).toEqual([[{ transform: "translateX(6px)" }, { transform: "none" }]]);
      const left = [...document.querySelectorAll<HTMLElement>("[data-leaving] [data-testid=dates]")];
      expect(left.length).toBeGreaterThan(0);
      for (const el of left) expect(el).toHaveStyle({ opacity: "0" });
    });

    it("닫으며 좁아지는 찾기 칸은 넓은 옛 모습을 새 폭까지 줄인다(더 좁게 잘리지 않는다)", () => {
      const { rerender } = render(tall(true));
      rerender(tall(false));
      expect(of(real("search"))).toEqual([]);
      const wide = document.querySelector("[data-leaving][data-testid=search]")!;
      expect(of(wide)[0]).toMatchObject([{ clipPath: expect.stringContaining("-8px -8px -8px") }, { clipPath: expect.stringContaining(" 280px ") }]);
    });

    it("열 때도 도구는 옮기고 표만 갈아 끼운다", () => {
      const { rerender } = render(tall(false));
      rerender(tall(true));
      expect(of(real("dates"))).toEqual([[{ transform: "translateX(-6px)" }, { transform: "none" }]]);
      // 넓어지는 찾기 칸은 새 모습이 드러난다
      expect(of(real("search"))[0]).toMatchObject([{ clipPath: expect.stringContaining(" 280px ") }, { clipPath: expect.stringContaining("-8px -8px -8px") }]);
      expect(of(real("body"))).toEqual([[{ opacity: 0 }, { opacity: 1 }]]);
    });
  });

  it("움직임 줄이기면 바로 열리고 바로 닫힌다", async () => {
    stubReducedMotion();
    const { rerender } = render(view(null));
    rerender(view("김하나"));
    rerender(view(null));
    await act(async () => {});
    expect(stub.played).toHaveLength(0);
    expect(ghost()).toBeNull();
  });
});

describe("들고 나는 줄", () => {
  let set: (names: string[]) => void;
  function List() {
    const [names, setNames] = useState(["가", "나"]);
    set = setNames;
    return (
      <>
        <output>{useMoves() ? "움직임" : "그대로"}</output>
        <ul>
          <MotionList>
            {names.map((n) => (
              <MotionItem key={n} place={names.join()}>
                <button type="button">{n}</button>
              </MotionItem>
            ))}
          </MotionList>
        </ul>
      </>
    );
  }
  const show = () =>
    render(
      <MotionProvider>
        <List />
      </MotionProvider>,
    );

  it("새 줄만 나타나는 움직임이 있고, 빠지는 줄은 움직임을 기다리지 않고 바로 없어져 그림만 옅어진다", async () => {
    show();
    await screen.findByText("움직임");
    expect(stub.played).toHaveLength(0);
    await act(async () => set(["나", "다"]));
    expect(screen.queryByRole("button", { name: "가" })).not.toBeInTheDocument();
    const left = document.querySelector("li[data-leaving]")!;
    expect(left).toHaveAttribute("inert");
    expect(left).toHaveStyle({ opacity: "0" });
    stub.played.find((p) => p.el === left)!.finish();
    expect(screen.queryByText("가")).not.toBeInTheDocument();
    const of = (name: string) => stub.played.filter((p) => p.el.textContent === name);
    expect(of("다")).toHaveLength(1);
    expect(of("다")[0]!.ms).toBeLessThanOrEqual(300);
    expect(of("나")).toHaveLength(0);
  });

  it("마지막 줄이 빠져 목록째 사라질 때도, 그러기로 한 목록이면 그림이 옅어진다", async () => {
    for (const fade of [true, false]) {
      const list = (on: boolean) => (
        <MotionProvider>
          <section>{on ? <ul {...(fade && { "data-fade-last": "" })}><MotionItem place="가">가</MotionItem></ul> : <p>아무도 없어요</p>}</section>
        </MotionProvider>
      );
      const parent = vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (this: HTMLElement) {
        return this.closest("section");
      });
      const { rerender, unmount } = render(list(true));
      await act(async () => rerender(list(false)));
      expect(document.querySelectorAll("section > li[data-leaving]")).toHaveLength(fade ? 1 : 0);
      parent.mockRestore();
      unmount();
    }
  });

  it("움직임 줄이기면 기능을 받지 않고 바로 빠진다", async () => {
    stubReducedMotion();
    show();
    await act(async () => {});
    expect(screen.getByRole("status")).toHaveTextContent("그대로");
    act(() => set(["나"]));
    expect(screen.queryByText("가")).not.toBeInTheDocument();
  });
});

describe("굴러가는 숫자", () => {
  it("읽는 글은 지금 값 하나다", () => {
    const { container } = render(<RollingNumber value={1234.5} />);
    // 굴러가는 그림은 화면 읽기 프로그램에서 빼고(빈 값이면 빠지지 않는다), 글자는 따로 둔다.
    expect(container.querySelector("number-flow-react")).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector(".sr-only")).toHaveTextContent("1,234.5");
  });

  it("화면을 열 때 0부터 올라가는 숫자도 읽는 글은 처음부터 제 값이고, 덮개가 걷혀야 올라간다", () => {
    const at = (tab: string) => <Curtain tab={tab}>{tab && <RollingNumber key={tab} value={48} enter />}</Curtain>;
    const { container, rerender } = render(at(""));
    rerender(at("records"));
    const flow = container.querySelector<HTMLElement & { data?: { valueAsString: string } }>("number-flow-react")!;
    // jsdom에는 굴러가는 그림이 없어 바뀌기 앞뒤에 부르는 것만 비워 둔다.
    Object.assign(flow, { willUpdate() {}, didUpdate() {} });
    const drawn = () => flow.data?.valueAsString;
    expect(container.querySelector(".sr-only")).toHaveTextContent("48");
    expect(drawn()).toBe("0");
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown")));
    expect(container.querySelector(".sr-only")).toHaveTextContent("48");
    expect(drawn()).toBe("48");
  });

  it("움직임 줄이기면 보통 글자다", () => {
    stubReducedMotion();
    const { container } = render(<RollingNumber value={12} />);
    expect(container.innerHTML).toBe("12");
  });
});

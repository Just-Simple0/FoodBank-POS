import { act, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubAnimate, stubReducedMotion } from "../test/motion";
import { Curtain } from "./Curtain";
import { MotionItem, MotionList, MotionProvider, useMoves } from "./Motion";
import { Note } from "./Note";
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

  it("판의 내용은 처음 채워질 때만 스며 나온다. 다른 줄로 옮겨 받는 동안에는 앞 내용의 그림을 두고, 오래 걸리면 걷는다", () => {
    vi.useFakeTimers();
    try {
      const panel = (shown: string | null, key = "", keyed = false) => (
        <SidePanel key={keyed ? key : "a"} title="정보" onClose={() => {}} shown={shown}>
          {shown === null ? <p>받는 중</p> : <input aria-label="이름" defaultValue={shown} key={shown} />}
        </SidePanel>
      );
      const kept = () => document.querySelector<HTMLElement>("[data-leaving]");
      const fades = () => stub.played.filter((p) => JSON.stringify(p.frames) === JSON.stringify([{ opacity: 0 }, { opacity: 1 }])).length;
      const { rerender } = render(panel(null));
      rerender(panel("김하나"));
      expect(fades()).toBe(1);
      rerender(panel(null));
      expect(kept()).toHaveAttribute("inert");
      expect(kept()).toHaveTextContent("김하나");
      rerender(panel("이두리"));
      act(() => vi.advanceTimersByTime(40));
      expect(kept()).toBeNull();
      rerender(panel("박세나"));
      expect(fades()).toBe(1);
      rerender(panel(null));
      act(() => vi.advanceTimersByTime(300));
      expect(kept()).toBeNull();
      rerender(panel("최넷"));
      expect(fades()).toBe(2);
      // 줄마다 판을 새로 그리는 화면(상품)도 같다.
      rerender(panel("최넷", "4", true));
      rerender(panel(null, "5", true));
      expect(kept()).toHaveTextContent("최넷");
      rerender(panel("오다섯", "5", true));
      act(() => vi.advanceTimersByTime(40));
      expect(kept()).toBeNull();
      expect(fades()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("좁은 창에서는 판이 덮을 때까지 옛 목록을 읽히지 않는 그림으로 뒤에 둔다", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("max-width"), media: q, addEventListener: () => {}, removeEventListener: () => {} }));
    // 판이 열리면 목록은 숨는다(display: none).
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
      return document.querySelector("[data-panel-slot]") && !this.closest("[data-panel-slot]") && this.querySelector("p, input") ? new DOMRect() : new DOMRect(0, 0, 600, 400);
    });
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

  describe("옆의 목록", () => {
    // 넓을 때 1640, 판이 열리면 1020. 이름 열은 늘 0, 최근 방문 열은 1480에서 600으로 옮긴다. 찾기 칸은 1300에서 700으로, 상태 고르기는 그 옆.
    const W = 1640;
    const N = 1020;
    interface Shown {
      open: boolean;
      names?: string[];
      /** 줄마다의 높이. */
      row?: number;
    }
    let row = 50;
    const list = ({ open, names = ["쌀", "콩"] }: Shown) => (
      <SplitView panel={open && <SidePanel title="정보" onClose={() => {}}>{null}</SidePanel>}>
        <div>
          <label data-testid="search" data-grow>
            <input aria-label="찾기" />
          </label>
          <span data-testid="status">상태</span>
          {!open && <button type="button">내보내기</button>}
        </div>
        <div>
          <div data-testid="card" className="rounded-panel">
            <div>
              <table>
                <thead>
                  <tr>
                    <th>이름</th>
                    {!open && <th key="phone">전화번호</th>}
                    <th key="last">최근 방문</th>
                  </tr>
                </thead>
                <tbody>
                  {names.map((n, i) => (
                    <tr key={n} data-row={n} className={open && i === 0 ? "bg-sprout" : "hover:bg-off"}>
                      <td>{n}</td>
                      {!open && <td key="phone">{n} 전화</td>}
                      <td key="last">{n} 방문</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <nav>
              <p>모두 2명</p>
            </nav>
          </div>
        </div>
      </SplitView>
    );
    beforeEach(() => {
      row = 50;
      vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
        const open = !!document.querySelector("[data-panel-slot]:not([data-leaving])");
        const w = open ? N : W;
        const top = (tr: Element) => 60 + [...tr.closest("table")!.querySelectorAll("tr")].indexOf(tr as HTMLTableRowElement) * row;
        if (this.matches("[data-testid=search]")) return new DOMRect(0, 0, open ? 700 : 1300, 46);
        if (this.matches("[data-testid=status]")) return new DOMRect(open ? 712 : 1312, 0, 300, 46);
        if (this.matches("button")) return new DOMRect(1500, 0, 140, 46);
        if (this.matches("[data-testid=card]")) return new DOMRect(0, 60, w, 600);
        if (this instanceof HTMLTableRowElement) return new DOMRect(0, top(this), w, row);
        if (this instanceof HTMLTableCellElement) {
          const last = this === this.parentElement!.lastElementChild;
          return new DOMRect(this.cellIndex === 0 ? 0 : last ? (open ? 600 : 1480) : 800, top(this.parentElement!), 100, row);
        }
        return new DOMRect(0, 0, w, 660);
      });
    });
    const of = (el: Element) => stub.played.filter((p) => p.el === el).map((p) => p.frames);
    const cell = (name: string) => screen.getByRole("cell", { name });
    const sheet = () => [...document.querySelectorAll<HTMLElement>("[data-leaving]")].find((el) => el.matches(".rounded-panel"));
    const FADE = [{ opacity: 0 }, { opacity: 1 }];
    const SOFT = [{ opacity: 0.45 }, { opacity: 1 }];

    it("열 때 겹쳐 두는 것은 글 없는 바탕뿐이고, 옛 폭에서 새 폭까지 판과 같은 시간으로 줄어든다", () => {
      const { rerender } = render(list({ open: false }));
      rerender(list({ open: true }));
      const back = sheet()!;
      expect(back).toHaveTextContent("");
      expect(back).toHaveStyle({ width: `${W}px`, height: "600px" });
      // 찾기 칸도 표도 화면에 하나씩이다.
      expect(document.querySelectorAll("input[aria-label=찾기], table")).toHaveLength(2);
      const move = stub.played.find((p) => p.el === back)!;
      expect(move.frames).toMatchObject([{ clipPath: expect.stringContaining("inset(-8px -8px -8px") }, { clipPath: expect.stringContaining(`inset(-8px ${W - N}px`) }]);
      expect(move.ms).toBe(slides()[0]!.ms);
      // 고른 줄의 띠는 진짜 줄과 같은 색이다.
      expect([...back.children].map((b) => b.className)).toContain("bg-sprout");
      move.finish();
      expect(sheet()).toBeUndefined();
    });

    it("제자리에 있는 글은 가만히 두고, 자리가 바뀐 글은 새 자리에서 반쯤 보이는 데서부터 또렷해진다. 한 장면도 비지 않는다", () => {
      const { rerender } = render(list({ open: false }));
      rerender(list({ open: true }));
      expect(of(cell("쌀"))).toEqual([]);
      expect(of(cell("쌀 방문"))).toEqual([SOFT]);
      expect(of(screen.getByRole("columnheader", { name: "이름" }))).toEqual([]);
      expect(of(screen.getByRole("columnheader", { name: "최근 방문" }))).toEqual([SOFT]);
    });

    it("닫을 때는 넓은 새 목록의 오른쪽을 드러낼 뿐, 옛 목록이나 바탕을 겹치지 않는다. 그사이 줄이 바뀌어도 어긋나지 않는다", async () => {
      const { rerender } = render(list({ open: true }));
      rerender(list({ open: false, names: ["새것", "쌀"] }));
      await waitFor(() => expect(ghost()).not.toBeNull());
      expect(ghosts()).toBe(1);
      const [reveal] = stub.played.filter((p) => p.el === screen.getByTestId("card"));
      expect(reveal!.frames).toMatchObject([{ clipPath: expect.stringContaining(`inset(-8px ${W - N}px`) }, { clipPath: expect.stringContaining("inset(-8px -8px") }]);
      expect(reveal!.ms).toBe(slides()[0]!.ms);
      expect(of(cell("쌀 전화"))).toEqual([FADE]);
      expect(of(cell("새것 방문"))).toEqual([FADE]);
      // 늦게 다시 받은 줄도 제 열 자리에 바로 있다.
      rerender(list({ open: false, names: ["늦은 것", "새것", "쌀"] }));
      expect(of(cell("늦은 것 방문"))).toEqual([]);
    });

    it("줄 높이가 달라지는 표(제공 내역)도 글이 비거나 미끄러져 겹치지 않는다", () => {
      const { rerender } = render(list({ open: true }));
      row = 80;
      // 재는 것은 바뀌기 앞뒤로 한 번씩이라, 앞에서는 50으로 재게 한다.
      const measure = vi.mocked(Element.prototype.getBoundingClientRect).getMockImplementation()!;
      vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
        row = document.querySelector("[data-panel-slot]:not([data-leaving])") ? 50 : 80;
        return measure.call(this);
      });
      rerender(list({ open: false }));
      expect(of(cell("쌀"))).toEqual([SOFT]);
    });

    it("도구 줄: 찾기 칸은 진짜 폭이 줄고 늘며, 옆 조각은 옛 자리에서 옮겨 오고, 없어지는 단추는 옅어진다", () => {
      const { rerender } = render(list({ open: false }));
      const gone = screen.getByRole("button", { name: "내보내기" });
      rerender(list({ open: true }));
      expect(of(screen.getByTestId("search"))).toEqual([[{ marginRight: "-600px" }, { marginRight: "0px" }]]);
      expect(of(screen.getByTestId("status"))).toEqual([[{ transform: "translate(600px, 0px)" }, { transform: "none" }]]);
      expect(gone).toHaveAttribute("inert");
      expect(of(gone)[0]).toMatchObject([{ opacity: 1 }, { opacity: 0 }]);
      rerender(list({ open: false }));
      expect(of(screen.getByTestId("search")).at(-1)).toEqual([{ marginRight: "600px" }, { marginRight: "0px" }]);
      expect(of(screen.getByTestId("status")).at(-1)).toEqual([{ transform: "translate(-600px, 0px)" }, { transform: "none" }]);
      expect(of(screen.getByRole("button", { name: "내보내기" }))).toEqual([FADE]);
    });

    describe("기록 탭의 도구 줄과 안내 띠", () => {
      // 1920 창에서 잰 자리. 판이 닫히면 찾기 칸이 줄고 날짜 칸이 오른쪽으로 물러난 사이에 고르개와 네모가 생긴다.
      const place: Record<string, (open: boolean) => [left: number, width: number]> = {
        search: (open) => [0, open ? 642 : 493],
        field: () => [505, 150],
        exact: () => [667, 94],
        dates: (open) => [open ? 654 : 773, 370],
        quick: () => [1155, 342],
      };
      const records = (open: boolean) => (
        <SplitView panel={open && <SidePanel title="제공 내역" onClose={() => {}}>{null}</SidePanel>}>
          <div>
            <i data-testid="search" data-grow />
            {!open && <i data-testid="field" />}
            {!open && <i data-testid="exact" />}
            <i data-testid="dates" />
            {!open && <i data-testid="quick" />}
          </div>
          <Note>지원 중인 고객만 보여요.</Note>
          <div data-testid="card" className="rounded-panel" />
        </SplitView>
      );
      beforeEach(() => {
        vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
          const open = !!document.querySelector("[data-panel-slot]:not([data-leaving])");
          const at = place[(this as HTMLElement).dataset?.testid ?? ""]?.(open);
          if (at) return new DOMRect(at[0], 0, at[1], 46);
          const top = this.matches("[data-testid=card]") ? 120 : this.closest("[data-band]") ? 60 : 0;
          return new DOMRect(0, top, open ? N : W, top === 120 ? 600 : 45);
        });
      });
      const played = (el: Element) => stub.played.filter((p) => p.el === el);
      const band = () => screen.getByText("지원 중인 고객만 보여요.").closest("[data-band]")!;

      it("닫을 때 새 조각은 그 자리를 지나는 찾기·날짜 칸이 비켜나는 동안 끝까지 옅게 나타난다. 비어 있던 자리면 바로", () => {
        const { rerender } = render(records(true));
        rerender(records(false));
        const ms = played(screen.getByTestId("card"))[0]!.ms;
        for (const id of ["field", "exact"]) {
          const [p] = played(screen.getByTestId(id));
          expect(p).toMatchObject({ frames: FADE, delay: ms / 3 });
          expect(p!.delay + p!.ms).toBeCloseTo(ms);
        }
        expect(played(screen.getByTestId("quick"))[0]).toMatchObject({ frames: FADE, delay: 0 });
      });

      it("열 때 찾기·날짜 칸이 덮을 조각은 다른 것보다 먼저 걷힌다", () => {
        const { rerender } = render(records(false));
        const [field, exact, quick] = ["field", "exact", "quick"].map((id) => screen.getByTestId(id));
        rerender(records(true));
        const ms = played(quick!)[0]!.ms;
        expect(played(field!)[0]!.ms).toBeLessThan(ms);
        expect(played(exact!)[0]!.ms).toBeLessThan(ms);
      });

      it("안내 띠의 오른쪽 끝도 목록과 같은 시간으로 줄고 는다", () => {
        const { rerender } = render(records(false));
        rerender(records(true));
        const back = document.querySelector("[data-leaving].rounded-note")!;
        expect(back).toHaveTextContent("");
        expect(back).toHaveStyle({ width: `${W}px`, height: "45px" });
        const shrink = played(back)[0]!;
        expect(shrink.frames).toMatchObject([{ clipPath: "inset(0px 0px 0px 0px round 12px)" }, { clipPath: `inset(0px ${W - N}px 0px 0px round 12px)` }]);
        expect(shrink.ms).toBe(slides()[0]!.ms);
        shrink.finish();
        rerender(records(false));
        const grow = played(band()).find((p) => JSON.stringify(p.frames).includes("clipPath"))!;
        expect(grow.frames).toEqual([{ clipPath: `inset(0px ${W - N}px 0px 0px round 12px)` }, { clipPath: "inset(0px 0px 0px 0px round 12px)" }]);
      });
    });

    it("닫히는 사이 다시 열면 그때까지 드러난 자리에서부터 되돌아가고, 앞의 움직임은 거둔다", () => {
      const { rerender } = render(list({ open: true }));
      rerender(list({ open: false }));
      const reveal = stub.played.find((p) => p.el === screen.getByTestId("card"))!;
      reveal.at(0.5);
      rerender(list({ open: true }));
      expect(reveal.cancelled()).toBe(true);
      expect(sheet()).toHaveStyle({ width: `${(W + N) / 2}px` });
      expect(stub.played.find((p) => p.el === sheet())!.frames).toMatchObject([{}, { clipPath: expect.stringContaining(`inset(-8px ${(W - N) / 2}px`) }]);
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

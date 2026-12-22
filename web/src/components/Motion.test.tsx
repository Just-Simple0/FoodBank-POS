import { act, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubAnimate, stubReducedMotion } from "../test/motion";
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
    </SplitView>
  );
  const ghost = () => document.querySelector<HTMLElement>("[data-leaving]");

  it("열 때 한 번 들어오고, 다른 줄을 열어 내용만 바뀔 때는 움직이지 않는다", () => {
    const { rerender } = render(view(null));
    rerender(view("김하나"));
    expect(stub.played).toHaveLength(1);
    expect(stub.played[0]!.ms).toBeLessThanOrEqual(200);
    expect(screen.getByLabelText("이름")).toHaveFocus();
    rerender(view("이두리"));
    expect(stub.played).toHaveLength(1);
    expect(ghost()).toBeNull();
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
    const [enter, leave] = stub.played;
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
    expect(ghost()).toBeNull();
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

  it("새 줄은 들어오고 있던 줄은 그대로다. 빠지는 줄은 바로 누를 수 없게 되고 더 짧게 사라진다", async () => {
    show();
    await screen.findByText("움직임");
    act(() => set(["나", "다"]));
    const li = screen.getByText("가").closest("li")!;
    expect(li).toHaveAttribute("inert");
    expect(screen.getByText("나").closest("li")).not.toHaveAttribute("inert");
    const of = (name: string) => stub.played.filter((p) => p.el.textContent === name);
    await waitFor(() => expect(of("가")).toHaveLength(1));
    expect(of("나")).toHaveLength(0);
    expect(of("다")[0]!.ms).toBeLessThanOrEqual(200);
    expect(of("가")[0]!.ms).toBeLessThan(of("다")[0]!.ms);
    of("가")[0]!.finish();
    await waitFor(() => expect(li).not.toBeInTheDocument());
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

  it("움직임 줄이기면 보통 글자다", () => {
    stubReducedMotion();
    const { container } = render(<RollingNumber value={12} />);
    expect(container.innerHTML).toBe("12");
  });
});

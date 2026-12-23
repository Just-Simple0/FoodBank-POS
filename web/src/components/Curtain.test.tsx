import { act, fireEvent, render, screen } from "@testing-library/react";
import { Tabs } from "radix-ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DUR } from "../lib/motion";
import { stubAnimate, stubReducedMotion } from "../test/motion";
import { Curtain, TabPanel, useEntrance, viewOf } from "./Curtain";

let stub: ReturnType<typeof stubAnimate>;
beforeEach(() => {
  vi.useFakeTimers();
  stub = stubAnimate();
});
afterEach(() => {
  stub.restore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const curtain = () => document.querySelector<HTMLElement>("[data-curtain]")?.dataset.curtain;
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

function Page({ onEnter }: { onEnter: () => void }) {
  useEntrance(onEnter);
  return <input aria-label="바코드" />;
}
const app = (tab: string, onEnter = () => {}) => (
  <Curtain tab={tab}>
    <Page key={tab} onEnter={onEnter} />
  </Curtain>
);

describe("탭을 바꿀 때의 스켈레톤", () => {
  it("처음 열 때는 덮지 않고, 탭을 바꾸면 0.5초 덮었다가 걷힌다. 화면의 첫 움직임은 걷힐 때 시작한다", () => {
    const first = vi.fn();
    const { rerender } = render(app("", first));
    expect(curtain()).toBeUndefined();
    expect(first).toHaveBeenCalledTimes(1);
    const second = vi.fn();
    rerender(app("provision", second));
    expect(curtain()).toBe("on");
    pass(DUR.skeleton - 1);
    expect(curtain()).toBe("on");
    expect(second).not.toHaveBeenCalled();
    pass(1);
    expect(curtain()).toBe("lifting");
    expect(second).toHaveBeenCalledTimes(1);
    pass(DUR.base);
    expect(curtain()).toBeUndefined();
  });

  it("덮인 동안에도 밑의 칸에 그대로 들어가고, 치거나 누르면 바로 걷힌다", () => {
    const { rerender } = render(app(""));
    rerender(app("provision"));
    const input = screen.getByRole("textbox", { name: "바코드" });
    fireEvent.keyDown(input, { key: "8" });
    fireEvent.change(input, { target: { value: "8801" } });
    expect(input).toHaveValue("8801");
    expect(curtain()).toBe("lifting");
    pass(DUR.base);
    rerender(app("customers"));
    expect(curtain()).toBe("on");
    fireEvent.pointerDown(document.body);
    expect(curtain()).toBe("lifting");
  });

  it("덮인 사이 탭을 또 바꾸면 새로 0.5초를 센다", () => {
    const { rerender } = render(app(""));
    rerender(app("provision"));
    pass(DUR.skeleton - 100);
    rerender(app("records"));
    pass(200);
    expect(curtain()).toBe("on");
    pass(DUR.skeleton - 200);
    expect(curtain()).toBe("lifting");
  });

  it("움직임 줄이기면 덮지 않는다", () => {
    stubReducedMotion();
    const { rerender } = render(app(""));
    rerender(app("provision"));
    expect(curtain()).toBeUndefined();
  });
});

describe("화면마다의 스켈레톤", () => {
  it("역할과 안쪽 탭에 따라 모양이 다른 화면을 가린다", () => {
    expect(viewOf("/customers", false)).toBe("customers/staff");
    expect(viewOf("/customers", true)).toBe("customers");
    expect(viewOf("/me", false)).toBe("me");
    expect(viewOf("/me/requests/3", false)).toBe("me/requests");
    expect(viewOf("/admin/alerts", true)).toBe("admin/alerts");
    expect(viewOf("/admin/users/3", true)).toBe("admin");
    expect(viewOf("/products/5", true)).toBe("products");
    expect(viewOf("/", true)).toBe("");
    expect(viewOf("/", true, 3)).toBe("/3");
    expect(viewOf("/customers", true, 3)).toBe("customers");
    expect(viewOf("/admin/audit", true)).toBe("admin/audit");
    expect(viewOf("/records", true)).toBe("records");
    expect(viewOf("/records/7", false)).toBe("records/staff");
    expect(viewOf("/records/visits", true)).toBe("records/visits");
    expect(viewOf("/records/life", false)).toBe("records/life/staff");
  });

  it("기록은 탭과 역할마다 열 수가 다르고, 담당자에게는 안내 띠 자리가 있다", () => {
    const shape = (view: string) => {
      const { rerender, unmount } = render(<Curtain tab="">{null}</Curtain>);
      rerender(
        <Curtain tab="records" view={view}>
          {null}
        </Curtain>,
      );
      const box = document.querySelector("[data-curtain]")!.firstElementChild!;
      const out = [box.children.length, box.querySelector(".rounded-panel:last-child .border-line2")!.children.length];
      unmount();
      return out;
    };
    // 숫자 카드, 도구 줄, (안내 띠), 표
    expect(shape("records")).toEqual([3, 9]);
    expect(shape("records/staff")).toEqual([4, 9]);
    expect(shape("records/visits/staff")).toEqual([4, 3]);
    expect(shape("records/life")).toEqual([3, 7]);
    expect(shape("records/life/staff")).toEqual([4, 5]);
  });
});

const boxOf = (view: string) => {
  const { rerender, unmount } = render(<Curtain tab="">{null}</Curtain>);
  rerender(
    <Curtain tab="x" view={view}>
      {null}
    </Curtain>,
  );
  const box = document.querySelector("[data-curtain]")!.firstElementChild!;
  return { box, unmount };
};

describe("스켈레톤의 자리", () => {
  it("오늘은 켜 둔 더 볼 카드만큼 아래 한 줄이 더 있다", () => {
    const rows = (view: string) => {
      const { box, unmount } = boxOf(view);
      const out = [...box.firstElementChild!.children].map((grid) => grid.children.length);
      unmount();
      return out;
    };
    expect(rows("")).toEqual([6]);
    expect(rows("/1")).toEqual([6, 1]);
    expect(rows("/3")).toEqual([6, 3]);
  });

  it("감사 기록은 안내 띠·찾기 줄(찾기 칸과 고르개 둘)·표, 내 요청은 한 줄 안내 띠와 다섯 열", () => {
    const audit = boxOf("admin/audit");
    expect([...audit.box.children].map((el) => el.children.length).slice(0, 2)).toEqual([0, 3]);
    expect(audit.box.children).toHaveLength(3);
    audit.unmount();
    const requests = boxOf("me/requests").box;
    expect(requests.firstElementChild).toHaveClass("h-[45px]");
    expect(requests.querySelector(".border-line2")!.children).toHaveLength(5);
  });
});

describe("화면 안의 밑줄 탭", () => {
  const inner = (value: string, onEnter = () => {}, tab = "admin") => (
    <Curtain tab={tab}>
      <Tabs.Root value={value}>
        <TabPanel value={value}>
          <Page key={value} onEnter={onEnter} />
        </TabPanel>
      </Tabs.Root>
    </Curtain>
  );
  const covers = () => document.querySelectorAll("[data-curtain]");

  it("바꾸면 그 내용만 0.5초 덮고, 덮인 칸에도 바로 칠 수 있다", () => {
    const { rerender } = render(inner("approvals"));
    expect(covers()).toHaveLength(0);
    const enter = vi.fn();
    rerender(inner("notices", enter));
    expect(covers()).toHaveLength(1);
    expect(screen.getByRole("tabpanel")).toContainElement(covers()[0] as HTMLElement);
    pass(DUR.skeleton - 1);
    expect(enter).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "바코드" }), { key: "8" });
    expect(curtain()).toBe("lifting");
    expect(enter).toHaveBeenCalledTimes(1);
  });

  it("옆 줄의 탭이 덮고 있으면 그것이 걷힐 때까지 첫 움직임을 기다린다", () => {
    const enter = vi.fn();
    const { rerender } = render(<Curtain tab="">{null}</Curtain>);
    rerender(inner("approvals", enter));
    expect(covers()).toHaveLength(1);
    expect(enter).not.toHaveBeenCalled();
    pass(DUR.skeleton);
    expect(enter).toHaveBeenCalledTimes(1);
  });
});

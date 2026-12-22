import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DUR } from "../lib/motion";
import { stubAnimate, stubReducedMotion } from "../test/motion";
import { Curtain, useEntrance } from "./Curtain";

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

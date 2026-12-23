import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubAnimate, stubReducedMotion } from "../test/motion";
import { canMove, cssEase, DUR, EASE, EASE_DRAWER, EASE_MOVE, leaveBehind, play } from "./motion";

let stub: ReturnType<typeof stubAnimate> | undefined;
afterEach(() => {
  stub?.restore();
  stub = undefined;
  vi.unstubAllGlobals();
});

describe("움직임의 시간과 곡선", () => {
  const css = readFileSync("src/styles.css", "utf8");

  it("styles.css와 같고, 멀리 가는 것일수록 길며 나갈 때는 들어올 때보다 짧다", () => {
    for (const k of ["fast", "base", "move", "panel"] as const) expect(css).toContain(`--dur-${k}: ${DUR[k]}ms;`);
    expect(css).toContain(`--dur-panel-out: ${DUR.panelOut}ms;`);
    for (const [name, ease] of [["out-quick", EASE], ["move", EASE_MOVE], ["drawer", EASE_DRAWER]] as const) expect(css).toContain(`--ease-${name}: ${cssEase(ease)};`);
    expect(DUR.fast).toBeLessThan(DUR.base);
    expect(DUR.base).toBeLessThan(DUR.move);
    expect(DUR.move).toBeLessThan(DUR.panelOut);
    expect(DUR.panelOut).toBeLessThan(DUR.panel);
    expect(DUR.panel).toBeLessThanOrEqual(500);
  });

  it("떠 있던 창이 나가는 그림은 열린 창으로 세지 않는다(바로 다시 누른 단축키를 삼키지 않게)", () => {
    stub = stubAnimate();
    const el = document.createElement("div");
    el.setAttribute("role", "dialog");
    leaveBehind(el, document.body, new DOMRect(0, 0, 100, 100), [{}, { opacity: 0 }], 100);
    expect(el.isConnected).toBe(true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    el.remove();
  });

  it("움직일 수 있을 때만 움직인다: 움직임 줄이기거나 할 수 없는 환경이면 아무 일도 하지 않는다", () => {
    const el = document.createElement("div");
    expect(canMove()).toBe(false);
    expect(play(el, [{ opacity: 0 }, { opacity: 1 }], DUR.base)).toBeNull();

    stub = stubAnimate();
    expect(canMove()).toBe(true);
    play(el, [{ opacity: 0 }, { opacity: 1 }], DUR.base);
    expect(stub.played).toHaveLength(1);

    stubReducedMotion();
    expect(canMove()).toBe(false);
    play(el, [{ opacity: 0 }, { opacity: 1 }], DUR.base);
    expect(stub.played).toHaveLength(1);
  });
});

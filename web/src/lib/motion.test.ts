import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubAnimate, stubReducedMotion } from "../test/motion";
import { canMove, DUR, EASE, play } from "./motion";

let stub: ReturnType<typeof stubAnimate> | undefined;
afterEach(() => {
  stub?.restore();
  stub = undefined;
  vi.unstubAllGlobals();
});

describe("움직임의 시간과 곡선", () => {
  const css = readFileSync("src/styles.css", "utf8");

  it("styles.css와 같고, 자리를 옮기는 것은 200ms 안쪽이며 나갈 때가 가장 짧다", () => {
    for (const k of ["fast", "base", "slow"] as const) expect(css).toContain(`--dur-${k}: ${DUR[k]}ms;`);
    expect(css).toContain(`--ease-out-quick: cubic-bezier(${EASE.join(", ")});`);
    expect(DUR.slow).toBeLessThanOrEqual(200);
    expect(DUR.fast).toBeLessThan(DUR.base);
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

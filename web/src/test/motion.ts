import { act } from "@testing-library/react";
import { vi } from "vitest";

/** 시험에서 본 움직임 하나. finish를 부르면 끝난다. */
export interface Played {
  el: Element;
  /** lib/motion.ts의 play는 장면 목록, Motion은 값 묶음을 준다. */
  frames: Keyframe[] | PropertyIndexedKeyframes;
  ms: number;
  finish: () => void;
}

/** jsdom에 없는 element.animate를 흉내 낸다. 이것을 부른 시험만 움직인다(부르지 않으면 모두 바로 바뀐다). 끝나면 restore로 되돌린다. */
export function stubAnimate() {
  const played: Played[] = [];
  const proto = Element.prototype as { animate?: unknown };
  proto.animate = function (this: Element, frames: Played["frames"], opts: KeyframeAnimationOptions) {
    const a = { onfinish: null as null | (() => void), oncancel: null as null | (() => void), cancel: () => a.oncancel?.(), finish: () => a.onfinish?.() };
    played.push({ el: this, frames, ms: Number(opts.duration), finish: () => act(() => a.onfinish?.()) });
    return a;
  };
  return { played, restore: () => void delete proto.animate };
}

/** 움직임 줄이기를 켠 PC처럼. */
export const stubReducedMotion = () =>
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("prefers-reduced-motion"), media: q, addEventListener: () => {}, removeEventListener: () => {} }));

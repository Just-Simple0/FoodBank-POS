import { act } from "@testing-library/react";
import { vi } from "vitest";

/** 시험에서 본 움직임 하나. finish를 부르면 끝난다. */
export interface Played {
  el: Element;
  /** lib/motion.ts의 play는 장면 목록, Motion은 값 묶음을 준다. */
  frames: Keyframe[] | PropertyIndexedKeyframes;
  ms: number;
  delay: number;
  finish: () => void;
  /** 움직이는 가운데(0~1)에 있는 것으로. */
  at: (progress: number) => void;
  cancelled: () => boolean;
}

/** jsdom에 없는 element.animate를 흉내 낸다. 이것을 부른 시험만 움직인다(부르지 않으면 모두 바로 바뀐다). 끝나면 restore로 되돌린다. */
export function stubAnimate() {
  const played: Played[] = [];
  const proto = Element.prototype as { animate?: unknown };
  proto.animate = function (this: Element, frames: Played["frames"], opts: KeyframeAnimationOptions) {
    let progress: number | null = null;
    let cancelled = false;
    const a = {
      onfinish: null as null | (() => void),
      oncancel: null as null | (() => void),
      cancel() {
        cancelled = true;
        a.oncancel?.();
      },
      finish: () => a.onfinish?.(),
      effect: { getComputedTiming: () => ({ progress }) },
    };
    played.push({ el: this, frames, ms: Number(opts.duration), delay: Number(opts.delay ?? 0), finish: () => act(() => a.onfinish?.()), at: (p) => (progress = p), cancelled: () => cancelled });
    return a;
  };
  // jsdom에는 굴러가는 숫자의 그림(NumberFlow)도 없어, 바뀌기 앞뒤에 부르는 것만 비워 둔다.
  const flow = HTMLElement.prototype as { willUpdate?: () => void; didUpdate?: () => void };
  flow.willUpdate = flow.didUpdate = () => {};
  return {
    played,
    restore: () => {
      delete proto.animate;
      delete flow.willUpdate;
      delete flow.didUpdate;
    },
  };
}

/**
 * jsdom은 styles.css를 읽지 않아 창이 닫히라는 말에 바로 사라진다. 진짜 브라우저에서는 dialog-out이 도는 동안 data-state="closed"인 채 남아 있고,
 * 그사이 창을 띄운 판이 없어지기도 한다. 그 때를 흉내 낸다. runs를 false로 하면 다 옅어진 뒤와 같다.
 */
export function stubDialogStyles() {
  const state = { runs: true };
  const moving = (el: Element) => el.matches(".dialog, .overlay") && !el.hasAttribute("data-leaving");
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
    const style = real(el, pseudo);
    if (!moving(el)) return style;
    return new Proxy(style, {
      get(t, k) {
        if (k === "animationName") return el.getAttribute("data-state") === "closed" ? "out" : "in";
        if (k === "opacity") return el.getAttribute("data-state") === "closed" ? "0.75" : "1";
        const v = Reflect.get(t, k, t) as unknown;
        return typeof v === "function" ? (v.bind(t) as unknown) : v;
      },
    });
  });
  const proto = Element.prototype as { getAnimations?: unknown };
  proto.getAnimations = function (this: Element) {
    return moving(this) && this.getAttribute("data-state") === "closed" ? [{ playState: state.runs ? "running" : "finished", currentTime: 40 }] : [];
  };
  return { state, restore: () => void delete proto.getAnimations };
}

/** 움직임 줄이기를 켠 PC처럼. */
export const stubReducedMotion = () =>
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("prefers-reduced-motion"), media: q, addEventListener: () => {}, removeEventListener: () => {} }));

/** 움직임은 끄고 저장한 줄의 초록만 본다. ids는 물든 줄, columns는 더 진하게 물든 칸의 열. */
export function stubGlow() {
  stubReducedMotion();
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(() => [new DOMRect(0, 0, 600, 40)] as unknown as DOMRectList);
  const { played, restore } = stubAnimate();
  const of = (tag: string, key: string) => played.filter((p) => p.el.matches(tag)).map((p) => (p.el as HTMLElement).dataset[key]);
  return { ids: () => of("tr", "row"), columns: () => of("td", "col"), restore };
}

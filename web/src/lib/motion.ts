import { useSyncExternalStore } from "react";

/**
 * 움직임의 시간과 곡선(이 한 곳에서만 정한다). 같은 값이 styles.css에 --dur-*와 --ease-out-quick으로 있다(시험이 둘을 견준다).
 * 자리를 옮기는 것은 모두 200ms 안쪽, 나갈 때는 더 짧게, transform·opacity만. 튕기지 않는다.
 */
export const DUR = {
  /** 나갈 때. */
  fast: 100,
  /** 들어올 때, 자리를 옮길 때. */
  base: 160,
  /** 가운데 창, 가끔 바뀌는 큰 숫자. */
  slow: 200,
  /** 담은 줄의 바탕색 번쩍. 움직이지 않는 색이라 눈에 띌 만큼만 더 길다. */
  tint: 400,
} as const;
export const EASE = [0.23, 1, 0.32, 1] as const;
const EASE_CSS = `cubic-bezier(${EASE.join(", ")})`;

const REDUCE = "(prefers-reduced-motion: reduce)";
const query = () => (typeof window.matchMedia === "function" ? window.matchMedia(REDUCE) : null);

/** 지금 움직여도 되는지. 움직임 줄이기를 켰거나 움직일 수 없는 환경(시험의 jsdom)이면 false이고, 모두 바로 바뀐다. */
export const canMove = () => typeof Element.prototype.animate === "function" && !query()?.matches;

function subscribe(cb: () => void) {
  const mq = query();
  mq?.addEventListener("change", cb);
  return () => mq?.removeEventListener("change", cb);
}
export const useCanMove = () => useSyncExternalStore(subscribe, canMove, () => false);

/** 요소 하나를 한 번 움직인다. 화면 상태는 이미 끝 모습이고 그 위에 덧입히는 것뿐이라, 움직이는 중에도 누르고 칠 수 있다. */
export function play(el: Element | null | undefined, frames: Keyframe[], ms: number): Animation | null {
  if (!el || !canMove()) return null;
  return el.animate(frames, { duration: ms, easing: EASE_CSS });
}

/** 오른쪽 판이 오가는 거리. 본문의 오른쪽 여백(22px)보다 작아 가로 스크롤이 생기지 않는다. */
const ASIDE = { opacity: 0, transform: "translateX(16px)" };

export const slideIn = (el: Element | null) => play(el, [ASIDE, { opacity: 1, transform: "none" }], DUR.base);

/**
 * 곧 지워질 요소를 짧게 내보낸다. React가 지운 뒤 그 요소를 누를 수도 읽을 수도 없는 그림으로만 잠깐 되돌려 놓는다.
 * 화면 쪽에서는 이미 닫힌 것이라 단축키·저장·초점이 이 움직임을 기다리지 않는다.
 * 지워지기 직전(useLayoutEffect의 정리)에 부른다. 정말 지워지지 않았으면(StrictMode의 되감기) 아무 일도 하지 않는다.
 */
export function slideOutRemoved(el: HTMLElement, box: HTMLElement) {
  if (!canMove()) return;
  const at = el.getBoundingClientRect();
  const from = box.getBoundingClientRect();
  if (at.width === 0) return;
  const scrolled = [...el.querySelectorAll("*")].filter((n) => n.scrollTop > 0).map((n) => [n, n.scrollTop] as const);
  queueMicrotask(() => {
    if (el.isConnected || !box.isConnected) return;
    el.setAttribute("inert", "");
    el.setAttribute("aria-hidden", "true");
    el.dataset.leaving = "";
    // 이미 닫힌 판이다. id나 판 이름으로 찾는 코드(초점 옮기기 등)에 잡히지 않게.
    for (const n of el.querySelectorAll("[id]")) n.removeAttribute("id");
    for (const n of el.querySelectorAll(".side-panel")) n.classList.remove("side-panel");
    Object.assign(el.style, {
      position: "absolute",
      left: `${at.left - from.left}px`,
      top: `${at.top - from.top}px`,
      width: `${at.width}px`,
      height: `${at.height}px`,
      pointerEvents: "none",
      // 붙어 있는 표 머리 줄보다 위로.
      zIndex: "20",
      // 움직임이 끝나고 지우기까지 한 장면이 비어도 다시 보이지 않게.
      opacity: "0",
    });
    box.append(el);
    for (const [n, top] of scrolled) n.scrollTop = top;
    const a = play(el, [{ opacity: 1, transform: "none" }, ASIDE], DUR.fast);
    if (!a) return el.remove();
    a.onfinish = a.oncancel = () => el.remove();
  });
}

/** 나가던 것을 바로 치운다(그 자리에 새 판이 열릴 때 둘이 겹쳐 보이지 않게). */
export const clearLeaving = (box: HTMLElement | null) => box?.querySelectorAll(":scope > [data-leaving]").forEach((el) => el.remove());

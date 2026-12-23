import { useSyncExternalStore } from "react";

/**
 * 움직임의 시간과 곡선(이 한 곳에서만 정한다). CSS에서도 쓰는 값은 styles.css에 --dur-*와 --ease-*로 있다(시험이 둘을 견준다).
 * 멀리 가는 것일수록 길게, 나갈 때는 들어올 때보다 짧게, transform·opacity만. 튕기지 않는다.
 */
export const DUR = {
  /** 작은 것이 사라질 때. */
  fast: 160,
  /** 작은 것이 나타날 때. */
  base: 220,
  /** 화면 안에서 자리를 옮길 때, 가운데 창. */
  move: 320,
  /** 오른쪽 판이 들어올 때와 나갈 때. */
  panel: 480,
  panelOut: 340,
  /** 가끔 바뀌는 큰 숫자. 창구 합계처럼 쉴 새 없이 바뀌는 것은 move. */
  count: 500,
  /** 담은 줄의 바탕색. 움직이지 않는 색이라 천천히 빠진다. */
  tint: 1300,
  /** 저장하고 판이 닫힌 뒤 그 줄의 바탕색. 판이 나가는 동안(panelOut)에도 이미 물들어 있다. */
  saved: 2000,
  /** 오늘 화면의 그래프가 그려질 때. */
  draw: 1000,
  /** 탭을 바꿀 때 스켈레톤이 덮는 시간. 이 뒤에 base만큼 옅어지며 걷힌다. */
  skeleton: 300,
} as const;
/** 나타나고 사라질 때 / 화면 안에서 자리를 옮길 때 / 오른쪽 판. */
export const EASE = [0.23, 1, 0.32, 1] as const;
export const EASE_MOVE = [0.77, 0, 0.175, 1] as const;
export const EASE_DRAWER = [0.32, 0.72, 0, 1] as const;
/** 그래프가 그려질 때: 처음부터 끝까지 고르게 보이도록 완만하게. */
export const EASE_DRAW = [0.45, 0, 0.55, 1] as const;
export type Ease = readonly [number, number, number, number];
export const cssEase = (e: Ease) => `cubic-bezier(${e.join(", ")})`;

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
export function play(el: Element | null | undefined, frames: Keyframe[], ms: number, ease: Ease = EASE, delay = 0): Animation | null {
  if (!el || !canMove()) return null;
  // 기다리는 동안에는 첫 장면으로 있는다.
  return el.animate(frames, { duration: ms, easing: cssEase(ease), delay, fill: "backwards" });
}

/** 방금 담은 줄의 바탕: 초록이었다가 제 바탕으로. 끝 장면은 줄의 제 바탕(고른 줄, 한도를 넘은 줄)이라 적지 않는다. */
export const TINT: Keyframe[] = [{ backgroundColor: "var(--mint)" }, { backgroundColor: "var(--mint)", offset: 0.35 }];

/**
 * 저장한 줄과 고친 칸의 바탕을 절반쯤 물들여 두었다가 제 바탕으로 뺀다. 자리가 움직이지 않는 색이라 움직임 줄이기여도 보인다.
 * 칸(inner)은 줄의 초점 테두리를 가리지 않게 조금 안쪽만 물들인다.
 */
export function glow(el: Element, color: string, ms: number, inner = false) {
  if (typeof el.animate !== "function") return;
  const clipPath = inner ? "inset(5px 3px round 8px)" : "none";
  el.animate([{ backgroundColor: color, clipPath }, { backgroundColor: color, clipPath, offset: 0.5 }, { clipPath }], { duration: ms, easing: "ease" });
}

/** 틀렸을 때 좌우로 짧게 흔든다(PIN). */
export const shake = (el: Element | null | undefined) =>
  play(el, [0, -9, 8, -6, 4, 0].map((x) => ({ transform: `translateX(${x}px)` })), DUR.count, [0.36, 0.07, 0.19, 0.97]);

/** 수가 늘었을 때 한 번 커졌다 돌아온다. */
export const bump = (el: Element | null | undefined) => play(el, [{ transform: "none" }, { transform: "scale(1.4)", offset: 0.35 }, { transform: "none" }], DUR.count);

const clipped = new WeakMap<HTMLElement, number>();
/** 화면 밖으로 걸친 것 때문에 스크롤 막대가 생기지 않게 넘친 쪽을 자른다. 돌려준 함수로 푼다. 겹쳐 부르면 모두 푼 뒤에 풀린다. */
export function clipOverflow(el: HTMLElement): () => void {
  clipped.set(el, (clipped.get(el) ?? 0) + 1);
  el.style.overflow = "clip";
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const left = clipped.get(el)! - 1;
    clipped.set(el, left);
    if (left === 0) el.style.removeProperty("overflow");
  };
}

const LEAVING = ":scope > [data-leaving]";
/** 남겨 둔 그림을 바로 치운다(그 자리가 다시 바뀔 때 둘이 겹쳐 보이지 않게). */
export const clearLeaving = (box: Element | null) => box?.querySelectorAll(LEAVING).forEach((el) => el.remove());

/**
 * 화면에서 없어졌거나 모양이 바뀐 것을 누를 수도 읽을 수도 없는 그림으로만 잠깐 남겨, 앞뒤 장면을 잇는다.
 * 화면 쪽에서는 이미 바뀐 것이라 단축키·저장·초점이 이것을 기다리지 않는다. at은 원래 있던 자리(화면 좌표).
 * 움직임이 끝나면 지운다. 바쁜 PC에서 지우는 일이 늦어져도 끝 모습(보이지 않음)으로 남는다.
 */
export function leaveBehind(el: HTMLElement, box: HTMLElement, at: DOMRect, frames: Keyframe[], ms: number, ease: Ease = EASE, zIndex = 20): Animation | null {
  if (!canMove() || at.width === 0) return null;
  const from = box.getBoundingClientRect();
  asPicture(el);
  // 화면 전체에 띄운 것은 밖으로 밀려나도 스크롤 막대가 생기지 않게 화면에 붙인다.
  const pinned = box === document.body;
  Object.assign(el.style, {
    position: pinned ? "fixed" : "absolute",
    margin: "0",
    left: `${pinned ? at.left : at.left - from.left - box.clientLeft + box.scrollLeft}px`,
    top: `${pinned ? at.top : at.top - from.top - box.clientTop + box.scrollTop}px`,
    width: `${at.width}px`,
    height: `${at.height}px`,
    transform: "none",
    pointerEvents: "none",
    zIndex: String(zIndex),
    // 목록(ul) 밖에 두면 줄 앞에 점이 찍힌다.
    listStyle: "none",
    // 움직임이 끝나고 지우기까지 한 장면이 비어도 다시 보이지 않게.
    opacity: "0",
  });
  box.append(el);
  const a = play(el, [{ opacity: 1, ...frames[0] }, { opacity: 1, ...frames[1] }], ms, ease);
  if (!a) {
    el.remove();
    return null;
  }
  a.onfinish = a.oncancel = () => el.remove();
  return a;
}

/** 누를 수도 읽을 수도, 코드가 찾을 수도 없는 그림으로 만든다. */
export function asPicture(el: HTMLElement) {
  el.setAttribute("inert", "");
  el.setAttribute("aria-hidden", "true");
  el.dataset.leaving = "";
  // 떠 있는 창이 있는지 보는 코드(단축키를 넘길지 등)가 나가는 그림을 창으로 세지 않게.
  if (el.matches('[role="dialog"], [role="alertdialog"]')) el.removeAttribute("role");
  // id나 판 이름으로 찾는 코드(초점 옮기기 등)에 잡히지 않게. 고르기 칸(radio)은 이름이 같으면 진짜 칸의 고름을 빼앗는다.
  for (const n of [el, ...el.querySelectorAll("[id], [name], [data-row], .side-panel")]) {
    for (const a of ["id", "name", "data-row"]) n.removeAttribute(a);
    n.classList.remove("side-panel");
  }
}

const sideHeld = new WeakMap<HTMLElement, Animation>();
/** 옆으로 넘기지 못하게 막아 두었다가 이 움직임이 끝나면 푼다. 잇달아 여닫으면 마지막 것이 끝날 때 푼다. */
export function holdSide(box: HTMLElement, until: Animation) {
  sideHeld.set(box, until);
  box.style.overflowX = "hidden";
  until.onfinish = until.oncancel = () => {
    if (sideHeld.get(box) !== until) return;
    sideHeld.delete(box);
    box.style.removeProperty("overflow-x");
  };
}

// 그림자까지 보이게 세 쪽은 넉넉히 두고, 아래만 자란 만큼 자른다.
const cut = (below: number) => `inset(-40px -40px ${below}px -40px)`;
/** 방금 같은 자리에서 닫힌 칸의 높이. 곧바로 다른 칸이 열리면 그 높이에서 이어진다. */
const closed = new WeakMap<Element, number>();
/**
 * 줄 사이에 끼는 칸이 높이를 늘리며 열린다. 아래에 있는 것이 툭 밀리지 않고 따라 내려간다. 초점과 입력은 기다리지 않는다.
 * 돌려준 함수는 칸이 지워질 때 부른다: 그림으로만 남아 높이를 줄이며 닫힌다. 한 화면에 하나만 열리는 작은 칸에만 쓴다(높이를 움직이면 옆 칸을 장면마다 다시 짠다).
 */
export function growIn(el: HTMLElement): () => void {
  const box = el.parentElement!;
  const h = el.getBoundingClientRect().height;
  const from = closed.get(box) ?? 0;
  closed.delete(box);
  clearLeaving(box);
  if (Math.abs(from - h) > 0.5) play(el, [{ height: `${from}px`, opacity: from ? 1 : 0, clipPath: cut(0) }, { height: `${h}px`, opacity: 1, clipPath: cut(-40) }], DUR.move);
  return () => {
    const now = el.getBoundingClientRect().height;
    if (!canMove() || now === 0) return;
    closed.set(box, now);
    queueMicrotask(() => {
      if (!closed.delete(box) || el.isConnected || !box.isConnected) return;
      asPicture(el);
      Object.assign(el.style, { height: "0px", opacity: "0" });
      box.append(el);
      const a = play(el, [{ height: `${now}px`, opacity: 1, clipPath: cut(-40) }, { height: "0px", opacity: 0, clipPath: cut(0) }], DUR.base);
      if (a) a.onfinish = a.oncancel = () => el.remove();
      else el.remove();
    });
  };
}

/** 넘겨 둔 자리(scrollTop)는 문서에서 떼면 사라진다. 다시 붙인 뒤 되돌리는 함수를 준다. */
export function keepScroll(from: Element, to: Element = from): () => void {
  const all = from.querySelectorAll("*");
  const scrolled = [...all].flatMap((n, i) => (n.scrollTop > 0 || n.scrollLeft > 0 ? [[i, n.scrollTop, n.scrollLeft] as const] : []));
  return () => {
    const same = to.querySelectorAll("*");
    for (const [i, top, left] of scrolled) same[i]?.scrollTo?.(left, top);
  };
}

/** 표에서 빠질 줄이 옅어지는 그림을 남긴다. 줄이 아직 표에 있을 때 부른다. 칸 폭이 그대로이게 표째 떠서 그 줄만 남긴다. */
export function leaveRow(row: HTMLElement | null | undefined, ms: number = DUR.fast) {
  const table = row?.closest("table");
  if (!row || !table?.parentElement || !canMove()) return;
  const copy = table.cloneNode(false) as HTMLElement;
  const body = document.createElement("tbody");
  const one = row.cloneNode(true) as HTMLElement;
  // 첫 줄의 폭을 그대로 쓰게 한다. 남는 폭을 다 먹는 칸(max-w-0)도 재어 둔 폭이 이긴다.
  copy.style.tableLayout = "fixed";
  [...one.children].forEach((td, i) => Object.assign((td as HTMLElement).style, { width: `${row.children[i]!.getBoundingClientRect().width}px`, minWidth: "0", maxWidth: "none" }));
  body.append(one);
  copy.append(body);
  leaveBehind(copy, table.parentElement, row.getBoundingClientRect(), [{}, { opacity: 0 }], ms, undefined, 5);
}

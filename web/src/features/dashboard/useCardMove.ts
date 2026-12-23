import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { canMove, clipOverflow, cssEase, DUR, EASE, play } from "../../lib/motion";

/** 이만큼 움직여야 집어 든 것으로 본다(손잡이를 그냥 누른 것과 가르려고). */
const START_PX = 4;
/** 집어 든 모습. 자리(translate)는 손을 바로 따라오고 이 둘만 서서히 바뀐다. */
const LIFT = { scale: "0.86", rotate: "-1.5deg", transition: `scale ${DUR.fast}ms ${cssEase(EASE)}, rotate ${DUR.fast}ms ${cssEase(EASE)}` };

export interface Drag {
  from: string;
  to: string | null;
}

/** 화살표가 가리키는 이웃 자리. 줄을 넘어가지 않고, 없으면 null. */
export function neighbor(index: number, count: number, cols: number, key: string): number | null {
  const col = index % cols;
  const next =
    key === "ArrowLeft" ? (col > 0 ? index - 1 : -1) : key === "ArrowRight" ? (col < cols - 1 ? index + 1 : -1) : key === "ArrowUp" ? index - cols : key === "ArrowDown" ? index + cols : -1;
  return next >= 0 && next < count ? next : null;
}

export function swapped<T>(list: readonly T[], a: T, b: T): T[] {
  return list.map((x) => (x === a ? b : x === b ? a : x));
}

/** 지금 화면에 그려진 칸 수(창 너비에 따라 바뀐다). 알 수 없으면(시험 환경) FHD의 세 칸. */
function columnsOf(grid: HTMLElement | null | undefined): number {
  const v = grid ? getComputedStyle(grid).gridTemplateColumns : "";
  return /px/.test(v) ? v.trim().split(/\s+/).length : 3;
}

/**
 * 한 줄(묶음) 안에서 카드 자리 바꾸기(#49): 손잡이를 끌거나 카드를 고른 채 Alt+화살표.
 * 끄는 동안 카드는 그리기를 거치지 않고 자리만 바꿔 손을 바로 따라온다. 다른 묶음의 카드 위에는 놓을 자리가 생기지 않는다.
 */
export function useCardMove<K extends string>(order: readonly K[], onSwap: (next: K[]) => void) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const latest = useRef({ order, onSwap });
  useEffect(() => {
    latest.current = { order, onSwap };
  });
  // 끄는 사이 화면이 바뀌면(잠금 등) 손을 놓은 것처럼 정리한다.
  useEffect(() => () => stopRef.current?.(), []);

  const slotOf = (k: string) => gridRef.current?.querySelector<HTMLElement>(`:scope > [data-slot="${k}"]`) ?? null;

  const onGrip = useCallback((from: K, e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || !e.isPrimary || stopRef.current) return;
    const grip = e.currentTarget;
    const card = slotOf(from)?.querySelector<HTMLElement>("section");
    if (!card) return;
    const { clientX: x0, clientY: y0, pointerId } = e;
    // 카드가 화면 끝을 넘어가도 끄는 동안 스크롤 막대가 생기지 않게 본문 밖은 자른다.
    const main = card.closest<HTMLElement>("main");
    let unclip: (() => void) | undefined;
    let lifted = false;
    let to: K | null = null;

    const over = (x: number, y: number): K | null =>
      latest.current.order.find((k) => {
        const r = k === from ? null : slotOf(k)?.getBoundingClientRect();
        return !!r && x >= r.left && x < r.right && y >= r.top && y < r.bottom;
      }) ?? null;

    const move = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const dx = ev.clientX - x0;
      const dy = ev.clientY - y0;
      if (!lifted) {
        if (Math.hypot(dx, dy) < START_PX) return;
        lifted = true;
        const box = card.getBoundingClientRect();
        // 잡은 곳을 가운데로 줄여서 손 밑의 손잡이가 제자리에 있게 한다.
        card.style.transformOrigin = `${x0 - box.left}px ${y0 - box.top}px`;
        if (main) unclip = clipOverflow(main);
        Object.assign(card.style, LIFT);
        if (!canMove()) card.style.transition = "none";
        setDrag({ from, to: null });
      }
      card.style.translate = `${dx}px ${dy}px`;
      const next = over(ev.clientX, ev.clientY);
      if (next !== to) {
        to = next;
        setDrag({ from, to });
      }
    };

    const stop = (target: K | null) => {
      stopRef.current = null;
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      grip.removeEventListener("pointercancel", cancel);
      grip.removeEventListener("lostpointercapture", cancel);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", cancel);
      if (grip.hasPointerCapture?.(pointerId)) grip.releasePointerCapture(pointerId);
      // 놓은 곳에서 제자리(바뀐 자리면 그 자리)로 들어간다. 자리 사이의 거리는 같은 시간·곡선으로 Slot이 옮긴다.
      if (lifted) {
        const { translate, scale, rotate } = getComputedStyle(card);
        const { transformOrigin } = card.style;
        const back = play(card, [{ translate, scale, rotate, transformOrigin }, { translate: "0px 0px", scale: "1", rotate: "0deg", transformOrigin }], DUR.move);
        // 화면 밖에 걸친 채 놓았으면 들어올 때까지 자른다. 먼저 풀면 스크롤 막대가 생겼다 없어지며 다른 카드가 옆으로 움찔한다.
        if (back && unclip) back.onfinish = back.oncancel = unclip;
        else unclip?.();
        play(slotOf(from), [{ zIndex: 20 }, { zIndex: 20 }], DUR.move);
      }
      for (const p of ["translate", "scale", "rotate", "transition", "transform-origin"]) card.style.removeProperty(p);
      if (lifted) setDrag(null);
      const { order: now, onSwap: swap } = latest.current;
      if (lifted && target !== null && now.includes(from) && now.includes(target)) swap(swapped(now, from, target));
    };
    const up = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      // 놓는 순간의 자리로 정한다(빠르게 끌면 마지막 움직임이 오지 않았을 수 있다).
      move(ev);
      stop(lifted ? over(ev.clientX, ev.clientY) : null);
    };
    const cancel = () => stop(null);
    const onKey = (ev: globalThis.KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      cancel();
    };

    grip.setPointerCapture?.(pointerId);
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
    grip.addEventListener("pointercancel", cancel);
    grip.addEventListener("lostpointercapture", cancel);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", cancel);
    stopRef.current = cancel;
  }, []);

  const focusAfter = useRef<HTMLElement | null>(null);
  const onKeyDown = useCallback((k: K, e: KeyboardEvent<HTMLElement>) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !e.key.startsWith("Arrow") || e.nativeEvent.isComposing) return;
    // 옮길 자리가 없어도 막는다: 크롬의 Alt+←는 뒤로 가기다.
    e.preventDefault();
    if (e.repeat || stopRef.current) return;
    const { order: now, onSwap: swap } = latest.current;
    const i = now.indexOf(k);
    const j = i < 0 ? null : neighbor(i, now.length, columnsOf(gridRef.current), e.key);
    if (j === null) return;
    focusAfter.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    swap(swapped(now, k, now[j]!));
  }, []);
  // 카드를 옮기면 요소가 문서 안에서 자리를 바꾸며 초점을 잃을 수 있어, 옮긴 카드에 되돌린다.
  useEffect(() => {
    const el = focusAfter.current;
    focusAfter.current = null;
    if (el?.isConnected && document.activeElement !== el) el.focus();
  }, [order]);

  return { gridRef, drag, onGrip, onKeyDown };
}

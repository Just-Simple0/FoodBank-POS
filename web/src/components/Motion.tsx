import { LazyMotion } from "motion/react";
import * as m from "motion/react-m";
import { createContext, startTransition, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import { canMove, clearLeaving, DUR, EASE, EASE_MOVE, keepScroll, leaveBehind, play, useCanMove, type Ease } from "../lib/motion";

type Features = typeof import("../lib/motionFeatures").domLayout;

const MovesContext = createContext(false);
/** Motion으로 움직여도 되는지(기능을 받았고, 움직임 줄이기가 아님). false면 m.*은 보통 요소와 같다. */
export const useMoves = () => useContext(MovesContext);

/**
 * Motion은 요소가 자리를 바꾸는 곳에만 쓴다. 기능 묶음은 첫 화면을 그린 뒤 따로 받고,
 * 받기 전이거나 받지 못했으면 움직임 없이 그대로 쓴다. 움직임 줄이기면 아예 받지 않는다.
 */
export function MotionProvider({ children }: { children: ReactNode }) {
  const canMove = useCanMove();
  const [features, setFeatures] = useState<Features | null>(null);
  useEffect(() => {
    if (!canMove || features) return;
    let on = true;
    import("../lib/motionFeatures").then(
      (m) => on && startTransition(() => setFeatures(m.domLayout)),
      () => {},
    );
    return () => {
      on = false;
    };
  }, [canMove, features]);
  return (
    <LazyMotion features={features ?? ({} as Features)} strict>
      <MovesContext value={canMove && features !== null}>{children}</MovesContext>
    </LazyMotion>
  );
}

const timing = (ease: Ease, ms: number = DUR.move) => ({ duration: ms / 1000, ease: [...ease] as [number, number, number, number] });
/** 자리를 옮길 때. */
const MOVE = timing(EASE_MOVE);
/** 손에서 놓은 것이 자리를 찾아갈 때: 손의 빠르기를 이어받아 바로 움직이기 시작한다. */
export const SETTLE = timing(EASE);

/** 자리만 옮긴다(크기는 바로 바뀐다). place가 바뀐 때만 자리를 잰다. */
export const placeMotion = (moves: boolean, place: string, transition = MOVE) => (moves ? { layout: "position" as const, layoutDependency: place, transition } : {});

const ShownContext = createContext<RefObject<boolean> | null>(null);

/** 늘고 주는 줄(MotionItem)의 묶음. 묶음과 함께 처음 그려진 줄은 initial일 때만 움직인다. */
export function MotionList({ initial = false, children }: { initial?: boolean; children: ReactNode }) {
  const shown = useRef(initial);
  useEffect(() => {
    shown.current = true;
  }, []);
  return <ShownContext value={shown}>{children}</ShownContext>;
}

/**
 * 목록의 한 줄(li): 새 줄은 서서히 나타나고, 남은 줄은 자리를 채운다. place는 줄들의 차례.
 * 빠지는 줄은 바로 없어지고 그 자리에 옅어지는 그림만 남는다(누를 수 없고, 바쁜 PC에서도 보이지 않는 채로 끝난다).
 */
export function MotionItem({ place, ...rest }: Omit<ComponentProps<typeof m.li>, "ref"> & { place: string }) {
  const moves = useMoves();
  const shown = useContext(ShownContext);
  const el = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    // 자리를 재는 데 끼어들지 않게 투명도만.
    const li = el.current;
    const ul = li?.parentElement;
    // 마지막 줄이 빠지면 목록째 사라지는 곳(data-fade-last)에서는 그 바깥에 그림을 남긴다. 아래가 바로 올라오는 곳에서는 겹치므로 남기지 않는다.
    const outside = ul && "fadeLast" in ul.dataset ? ul.offsetParent : null;
    if (shown?.current) play(li, [{ opacity: 0 }, { opacity: 1 }], DUR.base);
    return () => {
      if (!li || !ul) return;
      const at = li.getBoundingClientRect();
      queueMicrotask(() => {
        if (li.isConnected) return;
        if (ul.isConnected) {
          clearLeaving(ul);
          leaveBehind(li, ul, at, [{}, { opacity: 0 }], DUR.fast);
        } else if (outside instanceof HTMLElement && outside.isConnected && outside !== document.body) {
          leaveBehind(li, outside, at, [{}, { opacity: 0 }], DUR.fast);
        }
      });
    };
    // 처음 그려질 때만.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <m.li ref={el} {...placeMotion(moves, place)} {...rest} />;
}

/** 바로 옆으로 조금 옮길 때(고르기 조각의 흰 바탕). 320ms면 글이 바뀐 뒤 늦게 따라오는 것처럼 보인다. */
export const NEAR = timing(EASE_MOVE, DUR.base);
/** 고른 것의 표시(탭 밑줄, 조각 바탕)가 앞 자리에서 옮겨 온다. */
export const markMotion = (moves: boolean, id: string, place: string, transition = MOVE) => (moves ? { layoutId: id, layoutDependency: place, transition } : {});

/** 닫히는 움직임(styles.css)이 아직 돌고 있으면 남은 시간. 다 돌았거나 없으면 null. */
function leftOf(el: Element): number | null {
  const a = el.getAnimations?.().find((x) => x.playState === "running");
  if (!a) return null;
  const all = a.effect?.getComputedTiming().endTime;
  return Math.max(1, Number(all ?? DUR.fast) - Number(a.currentTime ?? 0));
}

/** 줄어드는 중이어도 줄기 전의 자리와, 지금 얼마나 줄었는지. 줄어든 폭으로 다시 짜면 글이 다음 줄로 넘어갈 수 있다. */
function unscaled(el: HTMLElement): { rect: DOMRect; scale: number } {
  const r = el.getBoundingClientRect();
  const w = el.offsetWidth;
  if (!w || Math.abs(w - r.width) < 1) return { rect: r, scale: 1 };
  const h = el.offsetHeight;
  return { rect: new DOMRect(r.left - (w - r.width) / 2, r.top - (h - r.height) / 2, w, h), scale: r.width / w };
}

/**
 * 떠 있는 판이나 창을 부르는 쪽이 통째로 지웠을 때(지우고 나면 그 창을 띄운 판까지 없어진다) 나가는 모습만 그림으로 남긴다. 가림막도 함께 옅어진다.
 * 가림막 안에 둔다. 가림막이 창보다 먼저 문서에서 떨어지므로, 창 안에서 재면 가림막이 얼마나 옅어졌는지 알 수 없어 한 번에 사라진다. 스스로 닫히다가 다 옅어져 없어지는 것이면 아무 일도 하지 않고, 닫히는 도중에 판과 함께 지워지면(주소가 한 박자 늦게 바뀐다) 그때 모습에서 이어서 나간다.
 */
export function LeaveImage({
  box,
  scrim,
  out,
  ms,
  scrimMs,
  ease,
}: {
  box: RefObject<HTMLElement | null>;
  scrim: RefObject<HTMLElement | null>;
  /** 다 나간 모습. at은 있던 자리. */
  out: (at: DOMRect) => Keyframe;
  ms: number;
  scrimMs: number;
  ease?: Ease;
}) {
  // 지워질 때는 바깥의 ref가 먼저 비므로 떠 있는 동안 적어 둔다.
  const shown = useRef<[HTMLElement, HTMLElement] | null>(null);
  useEffect(() => {
    if (box.current && scrim.current) shown.current = [box.current, scrim.current];
  });
  useLayoutEffect(
    () => () => {
      if (!shown.current || !canMove()) return;
      const [el, back] = shown.current;
      // 닫힌 것이 아니라 화면이 잠겨 이미 문서에서 떨어진 것이다. 돌아오면 이 창을 그대로 쓰므로 건드리지 않는다.
      if (!back.isConnected) return;
      const closing = el.dataset.state === "closed";
      if (closing && !leftOf(el)) return;
      const at = unscaled(el);
      const from = closing ? { opacity: getComputedStyle(el).opacity, transform: `scale(${at.scale})` } : { transform: "none" };
      const scrimFrom = closing ? { opacity: getComputedStyle(back).opacity } : {};
      const time = closing ? (leftOf(el) ?? ms) : ms;
      const scrimTime = closing ? (leftOf(back) ?? scrimMs) : scrimMs;
      const restore = keepScroll(el);
      queueMicrotask(() => {
        if (el.isConnected) return;
        const { body } = document;
        leaveBehind(back, body, new DOMRect(0, 0, window.innerWidth, window.innerHeight), [scrimFrom, { opacity: 0 }], scrimTime, undefined, 40);
        leaveBehind(el, body, at.rect, [from, out(at.rect)], time, ease, 50);
        restore();
      });
    },
    // 지워질 때 한 번. 나가는 모습은 바뀌지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  return null;
}

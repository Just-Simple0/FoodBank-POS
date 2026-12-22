import { LazyMotion } from "motion/react";
import * as m from "motion/react-m";
import { createContext, startTransition, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import { DUR, EASE, play, useCanMove } from "../lib/motion";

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

const ease = [...EASE] as [number, number, number, number];
/** 자리를 옮길 때. */
export const MOVE = { duration: DUR.base / 1000, ease };

/** 자리만 옮긴다(크기는 바로 바뀐다). place가 바뀐 때만 자리를 잰다. */
export const placeMotion = (moves: boolean, place: string) => (moves ? { layout: "position" as const, layoutDependency: place, transition: MOVE } : {});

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
 * 목록의 한 줄(li): 새 줄은 짧게 나타나고, 남은 줄은 자리를 채운다. place는 줄들의 차례.
 * 빠지는 줄은 바로 없어진다. 사라지는 모습을 남기면 바쁜 PC에서 늦게 지워져, 이미 뺀 고객이 아직 고른 것처럼 보일 수 있다.
 */
export function MotionItem({ place, ...rest }: Omit<ComponentProps<typeof m.li>, "ref"> & { place: string }) {
  const moves = useMoves();
  const shown = useContext(ShownContext);
  const el = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    // 자리를 재는 데 끼어들지 않게 투명도만.
    if (shown?.current) play(el.current, [{ opacity: 0 }, { opacity: 1 }], DUR.base);
    // 처음 그려질 때만.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <m.li ref={el} {...placeMotion(moves, place)} {...rest} />;
}

/** 고른 것의 표시(탭 밑줄, 조각 바탕)가 앞 자리에서 옮겨 온다. */
export const markMotion = (moves: boolean, id: string, place: string) => (moves ? { layoutId: id, layoutDependency: place, transition: MOVE } : {});

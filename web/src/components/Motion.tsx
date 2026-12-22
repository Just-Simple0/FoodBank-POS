import { AnimatePresence, LazyMotion, useIsPresent } from "motion/react";
import * as m from "motion/react-m";
import { createContext, startTransition, useContext, useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { DUR, EASE, useCanMove } from "../lib/motion";

type Features = typeof import("../lib/motionFeatures").domLayout;

const MovesContext = createContext(false);
/** Motion으로 움직여도 되는지(기능을 받았고, 움직임 줄이기가 아님). false면 m.*은 보통 요소와 같다. */
export const useMoves = () => useContext(MovesContext);

/**
 * Motion은 요소가 자리를 바꾸거나 목록에서 빠지는 곳에만 쓴다. 기능 묶음은 첫 화면을 그린 뒤 따로 받고,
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
/** 자리를 옮기고 들어올 때. */
export const MOVE = { duration: DUR.base / 1000, ease };
const LEAVE = { duration: DUR.fast / 1000, ease };

/** 자리만 옮긴다(크기는 바로 바뀐다). place가 바뀐 때만 자리를 잰다. */
export const placeMotion = (moves: boolean, place: string) => (moves ? { layout: "position" as const, layoutDependency: place, transition: MOVE } : {});

/** 들고 나는 줄(MotionItem)의 묶음. ul은 자리를 잡는 기준이 되게 relative로 둔다. 묶음과 함께 처음 그려진 줄은 initial일 때만 움직인다. */
export const MotionList = ({ initial = false, children }: { initial?: boolean; children: ReactNode }) => (
  <AnimatePresence mode="popLayout" initial={initial}>
    {children}
  </AnimatePresence>
);

/**
 * 목록의 한 줄(li): 들어올 때 살짝 올라오며 나타나고, 빠질 때 더 짧게 사라지고, 남은 줄은 자리를 채운다.
 * place는 줄들의 차례. 빠지는 잠깐 동안은 누를 수도 초점이 갈 수도 없다.
 */
export function MotionItem({ place, ...rest }: ComponentProps<typeof m.li> & { place: string }) {
  const moves = useMoves();
  const present = useIsPresent();
  return (
    <m.li
      inert={!present}
      {...(moves && { ...placeMotion(moves, place), initial: { opacity: 0, y: 6 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, transition: LEAVE } })}
      {...rest}
    />
  );
}

/** 고른 것의 표시(탭 밑줄, 조각 바탕)가 앞 자리에서 옮겨 온다. */
export const markMotion = (moves: boolean, id: string, place: string) => (moves ? { layoutId: id, layoutDependency: place, transition: MOVE } : {});

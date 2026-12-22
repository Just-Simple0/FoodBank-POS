import NumberFlow from "@number-flow/react";
import { useState } from "react";
import { formatPoints } from "../lib/points";
import { cssEase, DUR, EASE, useCanMove } from "../lib/motion";
import { useEntrance } from "./Curtain";

const easing = cssEase(EASE);
const timing = (duration: number) => ({ transformTiming: { duration, easing }, opacityTiming: { duration: duration * 0.6, easing } });
const QUICK = timing(DUR.move);
const CALM = timing(DUR.count);
const ENTER = timing(DUR.draw);
const FORMAT = { maximumFractionDigits: 1 };

/**
 * 바뀔 때 숫자가 굴러가는 큰 숫자(카드, 점수 합계). 처음에는 바로 보인다.
 * 표 안 숫자와 입력 칸에는 쓰지 않는다. quick은 창구처럼 쉴 새 없이 바뀌는 곳, enter는 화면을 열 때 0부터 올라가는 곳(오늘·기록 카드).
 */
export function RollingNumber({ value, quick = false, enter = false }: { value: number; quick?: boolean; enter?: boolean }) {
  const text = formatPoints(value);
  const moves = useCanMove();
  // 보일 때까지 0으로 있다가 올라간다. 화면 읽기 프로그램에는 처음부터 제 값이다.
  const [entered, setEntered] = useState(!enter);
  useEntrance(() => setEntered(true));
  if (!moves) return text;
  return (
    <>
      <NumberFlow aria-hidden="true" value={entered ? value : 0} locales="ko-KR" format={FORMAT} {...(quick ? QUICK : enter ? ENTER : CALM)} />
      <span className="sr-only">{text}</span>
    </>
  );
}

import NumberFlow from "@number-flow/react";
import { formatPoints } from "../lib/points";
import { DUR, EASE, useCanMove } from "../lib/motion";

const easing = `cubic-bezier(${EASE.join(", ")})`;
const timing = (duration: number) => ({ transformTiming: { duration, easing }, opacityTiming: { duration: DUR.fast, easing } });
const QUICK = timing(DUR.base);
const CALM = timing(DUR.slow);
const FORMAT = { maximumFractionDigits: 1 };

/**
 * 바뀔 때 숫자가 굴러가는 큰 숫자(카드, 점수 합계). 처음에는 0부터 올라가지 않고 바로 보인다.
 * 표 안 숫자와 입력 칸에는 쓰지 않는다. quick은 창구처럼 쉴 새 없이 바뀌는 곳.
 */
export function RollingNumber({ value, quick = false }: { value: number; quick?: boolean }) {
  const text = formatPoints(value);
  if (!useCanMove()) return text;
  return (
    <>
      <NumberFlow aria-hidden="true" value={value} locales="ko-KR" format={FORMAT} {...(quick ? QUICK : CALM)} />
      <span className="sr-only">{text}</span>
    </>
  );
}

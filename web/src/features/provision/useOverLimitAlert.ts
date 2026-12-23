import { useEffect, useRef } from "react";
import { alertBlocked } from "../../lib/alertSound";
import { POINT_LIMIT, type Violation } from "../../lib/points";
import type { CartLine } from "./cart";

/**
 * 담다가 30점이나 분류 한도를 처음 넘는 순간 한 번 울린다(#40의 3).
 * 넘은 채로 더 담아도 다시 울리지 않고, 한도 안으로 돌아왔다가 또 넘으면 다시 울린다.
 * 담은 것이 그대로인데 넘게 된 것(이미 넘은 고객으로 바꿈, 분류 정책이 늦게 옴·바뀜)은 '담다가'가 아니라 울리지 않는다.
 */
export function useOverLimitAlert(lines: readonly CartLine[], total: number, violations: readonly Violation[]) {
  const over = total > POINT_LIMIT || violations.length > 0;
  const last = useRef({ over, lines });
  useEffect(() => {
    const was = last.current;
    last.current = { over, lines };
    if (over && !was.over && lines !== was.lines) alertBlocked();
  }, [over, lines]);
}

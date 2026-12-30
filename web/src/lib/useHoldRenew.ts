import { useEffect } from "react";

let holds = 0;
/** 떠 있는 화면에 새로 고치면 닫히거나 처음으로 돌아가는 것이 있는지. */
export const renewHeld = () => holds > 0;

/**
 * 적다 만 것은 아니지만 새로 고치면 처음으로 돌아가는 것(열린 판, 묻는 띠, 미리 본 엑셀)이 있는 동안,
 * 업데이트 뒤에 화면이 스스로 새로 고치지 않게 한다(app/autoRenew.ts). 적다 만 것은 useUnloadAsk가 맡는다.
 */
export function useHoldRenew(when: boolean) {
  useEffect(() => {
    if (!when) return;
    holds++;
    return () => void holds--;
  }, [when]);
}

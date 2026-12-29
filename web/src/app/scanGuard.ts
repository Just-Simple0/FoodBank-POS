import { useEffect, useRef } from "react";
import { BURST_MS } from "../features/provision/scanBurst";

/** 짧은 바코드도 8자리다. PIN(6자리)을 한두 자 더 친 것은 걸리지 않는다. */
const SCAN_DIGITS = 8;
/** 찍은 글자 바로 뒤에 스캐너가 붙이는 Enter. 사람은 글자를 치고 이렇게 빨리 누르지 못한다. */
const TAIL_MS = 100;

/**
 * 직원 고르기와 PIN 화면에서, 잠긴 줄 모르고 찍은 바코드를 버린다. 그대로 두면 숫자가 PIN으로 들어가고 뒤의 Enter가 보내서,
 * 이어 찍는 사이 첫 직원의 PIN이 잠긴다. 몰아 들어온 숫자가 바코드만큼 길면 바코드로 본다. 빨리 친 PIN과 붙여 넣은 PIN은 여기에 걸리지 않는다.
 * 글자 칸 밖(직원 고르기의 단추)에서는 글자를 칠 일이 없으니, 글자 뒤에 곧장 온 Enter를 모두 버린다.
 */
export function useScanGuard(onScan: () => void) {
  const latest = useRef(onScan);
  useEffect(() => {
    latest.current = onScan;
  });
  useEffect(() => {
    let last = -Infinity;
    let run = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      // 화면이 바빠 늦게 처리해도 사람이 친 글자가 몰려 온 것으로 보이지 않게, 눌린 때로 센다.
      const gap = e.timeStamp - last;
      if (e.key.length === 1) {
        if (gap > BURST_MS) run = 0;
        if (/\d/.test(e.key)) run++;
        last = e.timeStamp;
        if (run < SCAN_DIGITS) return;
        if (run === SCAN_DIGITS) latest.current();
      } else if (e.key !== "Enter" || gap > TAIL_MS || (run < SCAN_DIGITS && e.target instanceof HTMLInputElement)) {
        if (e.key === "Enter") run = 0;
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    // 단추를 누르거나 Enter로 보낸 뒤에 치는 것은 새로 센다. 스캐너는 숫자 중간에 끊지 않는다.
    const onPointer = () => {
      run = 0;
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer, true);
    };
  }, []);
}

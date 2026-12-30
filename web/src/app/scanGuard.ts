import { useEffect, useRef } from "react";
import { BURST_MS } from "../features/provision/scanBurst";

/** 짧은 바코드도 8자리다. PIN(6자리)을 한두 자 더 친 것은 걸리지 않는다. */
const SCAN_DIGITS = 8;
/** 찍은 글자 바로 뒤에 스캐너가 붙이는 Enter. 사람은 글자를 치고 이렇게 빨리 누르지 못한다. */
const TAIL_MS = 100;
/** PIN의 마지막 숫자 뒤에 이만큼 조용해야 저절로 보낸다. 바코드면 그사이(글자 사이 BURST_MS) 다음 숫자가 온다. */
export const SETTLE_MS = 100;
/** 마지막 두 숫자가 스캐너만큼 빨리(BURST_MS) 왔으면 더 기다린다. PC가 잠깐 버벅여 바코드의 다음 숫자가 늦어도 앞 6자리를 PIN으로 보내지 않게. */
export const SETTLE_FAST_MS = 500;
/** 저절로 보낸 뒤와 그래서 들어간 뒤 이만큼은 손에 익어 누른 Enter를 받지 않는다. */
const HABIT_MS = 1000;

/**
 * PIN을 저절로 보낸 뒤에도 하던 대로 Enter를 누르는 사람이 많다. 그사이 화면이 열렸으면 잠그기 전에 초점이 있던 단추(「이대로 기록」 등)가 눌리고,
 * 틀렸으면 빈 칸을 보내 남은 횟수 안내가 가려진다. 그 Enter를 잠깐 버린다. 다른 글쇠를 누르면 새로 하는 일이니 바로 그친다.
 */
export function dropHabitEnter() {
  const stop = () => {
    clearTimeout(timer);
    window.removeEventListener("keydown", onKey, true);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.ctrlKey || e.metaKey || e.altKey) return stop();
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const timer = setTimeout(stop, HABIT_MS);
  window.addEventListener("keydown", onKey, true);
}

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

import { useRef } from "react";

/** 바코드 스캐너는 글자를 몇 ms 간격으로 쏟아 낸다. 사람 손은 이보다 느리다. */
export const BURST_MS = 40;

/**
 * 숫자 칸(수량)에 스캐너가 찍은 글자만 골라낸다. 칸에 원래 있던 수(사람이 친 수량)는 남긴다.
 * onChange마다 track을 부르고, 바코드인지 볼 때 split으로 몰아 들어온 글자(burst)와 그 앞의 값(base)을 나눈다.
 */
export function useScanBurst() {
  const last = useRef(0);
  const base = useRef("");
  return {
    /** 칸 값이 바뀔 때마다 바뀌기 전과 뒤 값을 준다. */
    track(before: string, after: string) {
      const now = performance.now();
      // 몰아치기가 시작될 때, 글자가 뒤에 붙었으면 그 앞이 원래 값이고, 칸을 덮어썼으면(전체 선택 뒤) 원래 값이 없다.
      if (now - last.current > BURST_MS) base.current = after.length > before.length && after.startsWith(before) ? before : "";
      last.current = now;
    },
    /** 지금 값에서 몰아 들어온 부분과 그 앞의 값. */
    split(value: string): { base: string; burst: string } {
      const b = base.current;
      return value.startsWith(b) ? { base: b, burst: value.slice(b.length) } : { base: "", burst: value };
    },
    reset() {
      last.current = 0;
      base.current = "";
    },
  };
}

import { useLayoutEffect } from "react";

/** 창이나 판이 뜬 뒤 이만큼은 Enter·Space를 받지 않는다. 연 누르기에 이어진 누르기가 읽기도 전에 실행하거나 닫지 않게. */
export const GUARD_MS = 400;

let byKey = false;
if (typeof window !== "undefined") {
  window.addEventListener("keydown", (e) => (byKey = !["Control", "Shift", "Alt", "Meta"].includes(e.key) || byKey), true);
  window.addEventListener("pointerdown", () => (byKey = false), true);
}
/** 마지막 손놀림이 글쇠였는지(창을 글쇠로 열었는지). */
export const openedByKey = () => byKey;

/** on인 동안 뜬 직후의 Enter·Space를 버린다. key가 바뀌면(다시 묻는 창) 처음부터 센다. 누르고 있어 되풀이된 것은 늘 버린다. */
export function usePressGuard(on: boolean, key: unknown) {
  useLayoutEffect(() => {
    if (!on) return;
    const since = performance.now();
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "Enter" && e.key !== " ") || (!e.repeat && performance.now() - since >= GUARD_MS)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [on, key]);
}

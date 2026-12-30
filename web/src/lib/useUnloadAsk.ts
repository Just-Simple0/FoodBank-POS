import { useEffect } from "react";

let asking = 0;
/** 지금 떠 있는 화면에 저장하지 않은 것이 있는지. 화면을 치울 때 책상이 적어 둔다(app/desk.ts). */
export const hasUnsaved = () => asking > 0;

/** 떠 있는 화면과 잠겨서 치워 둔 화면의 것까지 센다. */
let held = 0;
const listeners = new Set<() => void>();
const count = (by: 1 | -1) => {
  const was = held > 0;
  held += by;
  if (was !== held > 0) for (const fn of listeners) fn();
};
/** 이 창 어디든(치워 둔 화면까지) 저장하지 않은 것이 있는지. */
export const holdsUnsaved = () => held > 0;
/** 있다가 없어지거나 없다가 생길 때 부른다. 돌려준 함수로 거둔다. */
export function onUnsavedChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** 새로 고치거나 창을 닫으면 브라우저가 묻게 한다. 돌려준 함수로 거둔다. */
export function askOnUnload(): () => void {
  const warn = (e: BeforeUnloadEvent) => e.preventDefault();
  window.addEventListener("beforeunload", warn);
  count(1);
  let on = true;
  return () => {
    window.removeEventListener("beforeunload", warn);
    if (on) count(-1);
    on = false;
  };
}

/** 저장하지 않은 것이 있는 동안(when) 새로 고치거나 창을 닫으려 하면 브라우저가 묻게 한다. */
export function useUnloadAsk(when: boolean) {
  useEffect(() => {
    if (!when) return;
    asking++;
    const stop = askOnUnload();
    return () => {
      asking--;
      stop();
    };
  }, [when]);
}

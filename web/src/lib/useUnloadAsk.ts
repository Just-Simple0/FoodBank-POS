import { useEffect } from "react";

let asking = 0;
/** 지금 떠 있는 화면에 저장하지 않은 것이 있는지. 화면을 치울 때 책상이 적어 둔다(app/desk.ts). */
export const hasUnsaved = () => asking > 0;

/** 새로 고치거나 창을 닫으면 브라우저가 묻게 한다. 돌려준 함수로 거둔다. */
export function askOnUnload(): () => void {
  const warn = (e: BeforeUnloadEvent) => e.preventDefault();
  window.addEventListener("beforeunload", warn);
  return () => window.removeEventListener("beforeunload", warn);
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

import { useEffect } from "react";

/** 눌러 둔 Enter·Space가 다시 누르면 안 되는 것(단추·링크·표의 줄). 글자 칸은 그대로 되풀이된다. */
const PRESSABLE = "button, a[href], summary, tr, [role='button']";

/**
 * Enter·Space를 누르고 있으면 브라우저가 계속 다시 누르는데, 그사이 창이 닫히거나 줄이 빠지면 새로 초점을 받은 단추가 잇달아 눌린다
 * (승인 하나를 누르려다 다음 요청까지 승인되는 일). 되풀이된 누름은 단추·링크·줄에 닿기 전에 버린다. 누를 때마다 한 번이다.
 */
export function useNoHeldPress() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.repeat || (e.key !== "Enter" && e.key !== " ")) return;
      if (!(e.target instanceof Element) || !e.target.matches(PRESSABLE)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}

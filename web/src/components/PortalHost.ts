import { createContext, useContext, useRef } from "react";

/** 떠 있는 창·판·달력을 붙일 곳. 책상(app/desk.ts)의 상자라서, 잠그면 떠 있던 것도 함께 문서에서 떨어진다. 없으면 body. */
export const PortalHostContext = createContext<HTMLElement | null>(null);

export const usePortalHost = () => useContext(PortalHostContext) ?? undefined;

/**
 * 창이 닫힌 것이 아니라 화면이 잠겨 치워 둔 것인지. 잠글 때도 Radix는 창이 닫힌 것으로 알고 초점을 돌려주라고 부르는데,
 * 창은 그대로 열려 있으니(돌아오면 다시 보인다) 닫힌 뒤에 할 일을 하지 않는다.
 */
export function usePutAway() {
  const host = useRef<HTMLElement | null>(null);
  host.current = useContext(PortalHostContext);
  return () => host.current !== null && !host.current.isConnected;
}

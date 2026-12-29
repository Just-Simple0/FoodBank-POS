import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { IDLE_BLOCKER, UNSAFE_DataRouterContext as RouterContext, UNSAFE_DataRouterStateContext as StateContext, type Blocker, type BlockerFunction } from "react-router";
import { usePutAway } from "../components/PortalHost";

let seq = 0;

/**
 * React Router의 useBlocker와 같다(고친 채로 떠나려 하면 멈춘다). 다만 화면이 잠겨 치워진 것은 떠난 것으로 보지 않는다.
 * useBlocker는 효과가 풀리면 막아 둔 이동을 잊어서, 「버리고 이동」을 물어보는 채로 잠갔다 돌아오면 그 단추를 눌러도 가지 않는다.
 */
export function useLeaveBlocker(shouldBlock: BlockerFunction): Blocker {
  const { router } = useContext(RouterContext)!;
  const { blockers } = useContext(StateContext)!;
  const [key] = useState(() => `leave-${++seq}`);
  const putAway = usePutAway();
  useLayoutEffect(() => {
    router.getBlocker(key, shouldBlock);
  });
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      if (putAway()) return;
      // 정말 떠난 것인지 한 박자 뒤에 본다. StrictMode(개발)는 효과를 한 번 풀었다 바로 다시 건다.
      queueMicrotask(() => {
        if (!here.current) router.deleteBlocker(key);
      });
    };
    // putAway는 ref만 본다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, key]);
  return blockers.get(key) ?? IDLE_BLOCKER;
}

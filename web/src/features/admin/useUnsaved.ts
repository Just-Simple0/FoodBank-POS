import { useEffect, useRef } from "react";
import { useLeaveBlocker } from "../../lib/useLeaveBlocker";
import { useUnloadAsk } from "../../lib/useUnloadAsk";

/**
 * 판에서 고친 것을 저장하지 않고 닫거나 다른 줄·화면으로 가려 하면 먼저 묻는다. 저장하는 동안(busy)은 옮기지 않는다.
 * discarding이면 단추 줄 대신 PanelBar를 띄운다. start는 묻기 전에 초점이 있던 곳이 사라졌을 때 돌아갈 곳.
 */
export function useUnsaved({ dirty, busy, onClose, start }: { dirty: boolean; busy: boolean; onClose: () => void; start: () => HTMLElement | null }) {
  const blocker = useLeaveBlocker(({ currentLocation: a, nextLocation: b }) => dirty && a.pathname !== b.pathname);
  const discarding = blocker.state === "blocked" && dirty && !busy;
  const before = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (blocker.state === "blocked" && (busy || !dirty)) blocker.reset();
  }, [blocker, busy, dirty]);
  useUnloadAsk(dirty);
  const keep = () => {
    blocker.reset?.();
    requestAnimationFrame(() => (before.current?.isConnected ? before.current : start())?.focus());
  };
  return {
    discarding,
    /** 어디로 가려던 것인지(다시 물을 때 띠를 새로 띄우는 데 쓴다). */
    to: blocker.location,
    keep,
    discard: () => blocker.proceed?.(),
    close: () => {
      if (discarding) return keep();
      before.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
      onClose();
    },
  };
}

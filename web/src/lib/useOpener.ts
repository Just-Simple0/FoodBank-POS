import { useRef } from "react";

/**
 * 창을 연 칸을 기억했다가 닫힐 때 돌려준다. Radix는 Dialog.Trigger로 연 창만 돌려주는데, 우리 창은 모두 상태로 연다.
 * see는 onOpenAutoFocus에서(아직 초점이 옮겨 가기 전), back은 onCloseAutoFocus에서 부른다.
 */
export function useOpener() {
  const opener = useRef<HTMLElement | null>(null);
  return {
    see() {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    },
    back(e: Event) {
      const at = document.activeElement;
      // 그사이 다른 곳(새 판, 다음 창)이 초점을 가져갔으면 빼앗지 않는다.
      if (!opener.current?.isConnected || (at && at !== document.body)) return;
      e.preventDefault();
      opener.current.focus();
    },
  };
}

import { useEffect, useRef } from "react";

function isTyping(t: EventTarget | null) {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

/**
 * Ctrl+Z 되돌리기, Ctrl+Y·Ctrl+Shift+Z 다시 하기(글자 칸 밖에서만), Ctrl+Enter 저장(어디서나).
 * 창(모달)이 열려 있으면 듣지 않는다.
 */
export function useCartShortcuts(h: { undo: () => void; redo: () => void; submit: () => void }) {
  const ref = useRef(h);
  ref.current = h;
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.isComposing) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const k = e.key.toLowerCase();
      if (k === "enter") {
        e.preventDefault();
        ref.current.submit();
        return;
      }
      if (isTyping(e.target)) return;
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        ref.current.undo();
      } else if (k === "y" || (k === "z" && e.shiftKey)) {
        e.preventDefault();
        ref.current.redo();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

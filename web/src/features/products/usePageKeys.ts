import { useEffect, useRef } from "react";

interface PageKeys {
  /** Esc. */
  onEscape?: () => void;
  /** Ctrl+Enter. */
  onSubmit?: () => void;
  /** Ctrl+P. 브라우저의 인쇄는 막는다. */
  onPrint?: () => void;
}

/** 판이 아닌 화면(엑셀 올리기, 바코드 인쇄, 분류 정책)의 단축키. 창이 떠 있으면 그 창에 맡긴다. */
export function usePageKeys(keys: PageKeys) {
  const latest = useRef(keys);
  useEffect(() => {
    latest.current = keys;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat) return;
      const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
      const { onEscape, onSubmit, onPrint } = latest.current;
      const run = e.key === "Escape" ? onEscape : ctrl && e.key === "Enter" ? onSubmit : ctrl && (e.key.toLowerCase() === "p" || e.code === "KeyP") ? onPrint : undefined;
      if (!run || document.querySelector('[role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"])')) return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

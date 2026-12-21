import { useEffect, type RefObject } from "react";

/** 어디서든 / 를 누르면 찾기 칸으로(4판). 글자를 적는 칸에 있거나 창이 떠 있으면 그대로 둔다. */
export function useSlashFocus(ref: RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 한글 자판에서도 듣게 글자 대신 자리(code)도 본다.
      if ((e.key !== "/" && e.code !== "Slash") || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.defaultPrevented) return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || t.matches("textarea, select, input:not([type=radio]):not([type=checkbox])"))) return;
      if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return;
      e.preventDefault();
      ref.current?.focus();
      ref.current?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ref]);
}

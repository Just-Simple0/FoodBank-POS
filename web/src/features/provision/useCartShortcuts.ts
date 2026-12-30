import { useEffect, useRef } from "react";

const NOT_TEXT = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"]);

/** 글자를 치는 칸인지. 체크 상자 같은 것은 아니다(생명사랑을 누른 뒤 찍은 바코드도 상품 칸으로 가야 한다). */
function isTyping(t: EventTarget | null) {
  if (!(t instanceof HTMLElement)) return false;
  if (t instanceof HTMLInputElement) return !NOT_TEXT.has(t.type);
  return t.isContentEditable || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

/** 비어 있는 상품 칸에서는 Ctrl+Z가 글자 되돌리기가 아니라 장바구니 되돌리기다(초점이 거의 늘 거기 있다). */
function isEmptyEntry(t: EventTarget | null) {
  return t instanceof HTMLInputElement && t.dataset.productEntry !== undefined && t.value === "";
}

/** 스캐너는 숫자를 몇 ms 간격으로 쏟아 내고 곧바로 Enter를 붙인다. 사람은 숫자 뒤에 이렇게 빨리 다른 것을 누르지 못한다. */
const SCAN_TAIL_MS = 100;
let lastDigit = -Infinity;
/** 숫자가 막 들어왔고 Enter는 아직인지. 바코드가 찍히는 중일 수 있어 초점을 옮기지 않는다. */
export const digitJustTyped = () => performance.now() - lastDigit < SCAN_TAIL_MS;

const dialogOpen = () => !!document.querySelector('[role="dialog"], [role="alertdialog"]');

/** 고른 고객이 없을 때: 글자 칸 밖에서 숫자가 들어오면(바코드 스캐너) focus로 초점을 옮겨 그 칸에 찍히게 한다. */
export function useStrayDigits(focus: () => void) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey || dialogOpen()) return;
      if (/^[0-9]$/.test(e.key) && !isTyping(e.target)) focus();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [focus]);
}

/**
 * Ctrl+Z 되돌리기, Ctrl+Y·Ctrl+Shift+Z 다시 하기(글자 칸 밖이나 빈 상품 칸에서), Ctrl+Enter 저장(어디서나, 누를 때마다 한 번).
 * 글자 칸 밖에서 숫자가 들어오면(바코드 스캐너) 상품 칸으로 초점을 옮겨 그 칸에 찍히게 한다.
 * 창(모달)이 열려 있으면 듣지 않는다.
 */
export function useCartShortcuts(h: { undo: () => void; redo: () => void; submit: () => void; focusEntry?: () => void }) {
  const ref = useRef(h);
  ref.current = h;
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (/^[0-9]$/.test(e.key)) lastDigit = performance.now();
      else if (e.key === "Enter") lastDigit = -Infinity;
      if (e.isComposing || dialogOpen()) return;
      if (!(e.ctrlKey || e.metaKey || e.altKey)) {
        // 초점이 버튼이나 빈 곳에 있을 때 찍힌 바코드를 놓치지 않게. 키를 누르는 순간 초점을 옮기면 글자는 새 칸에 들어간다.
        if (/^[0-9]$/.test(e.key) && !isTyping(e.target)) ref.current.focusEntry?.();
        return;
      }
      if (e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "enter") {
        // 처음 보는 바코드 등록 칸에서는 그 칸의 등록이다.
        if (e.target instanceof Element && e.target.closest("[data-new-product]")) return;
        e.preventDefault();
        // 누르고 있는 동안 다음 고객까지 잇달아 기록하지 않게.
        if (e.repeat) return;
        // 수량 칸처럼 칸을 떠날 때 반영되는 칸에서 눌렀으면 먼저 반영하고, 화면이 바뀐 뒤 저장한다.
        const t = e.target;
        if (t instanceof HTMLInputElement && isTyping(t) && t.dataset.productEntry === undefined) {
          t.blur();
          setTimeout(() => {
            ref.current.focusEntry?.();
            ref.current.submit();
          }, 0);
          return;
        }
        ref.current.submit();
        return;
      }
      if (isTyping(e.target) && !isEmptyEntry(e.target)) return;
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        ref.current.undo();
      } else if (k === "y" || (k === "z" && e.shiftKey)) {
        e.preventDefault();
        ref.current.redo();
      }
    }
    // 바깥(capture)에서 먼저 받아야 숫자가 버튼 등에 닿기 전에 초점을 옮길 수 있다.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}

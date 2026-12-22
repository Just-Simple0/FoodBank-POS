import { useCallback, useSyncExternalStore } from "react";
import { LARGE, LARGE_SCALE, ROOT_PX, TEXT_SIZE_ATTR } from "./textSizeScale";

/**
 * 글자 크기(#41): 보통 · 크게. PC(브라우저)마다 기억하고 서버에 보내지 않는다.
 * 뿌리 글자 크기 하나만 바꾸면 앱 전체가 함께 커진다: 화면 코드의 px는 빌드할 때 rem이 된다(vite-plugins/textSizeCss.ts).
 * CSS를 거치지 않는 크기(그림의 width, 인라인 style, 그래프)는 rem()이나 useTextScale()로 적는다.
 */
export type TextSize = "normal" | "large";

const KEY = "fbpos.textSize";
const listeners = new Set<() => void>();
/** 저장이 막힌 브라우저에서 이번 화면 동안만 쓰는 값. */
let unsaved: TextSize | null = null;

function read(): TextSize {
  if (unsaved !== null) return unsaved;
  try {
    return localStorage.getItem(KEY) === LARGE ? "large" : "normal";
  } catch {
    return "normal";
  }
}

/** 기억한 크기를 뿌리에 적용한다. 앱을 열 때 화면을 그리기 전에 부른다(첫 화면부터 고른 크기로). */
export function applyTextSize() {
  const root = document.documentElement;
  if (read() === "large") {
    root.style.fontSize = `${LARGE_SCALE * 100}%`;
    root.setAttribute(TEXT_SIZE_ATTR, LARGE);
  } else {
    root.style.removeProperty("font-size");
    root.removeAttribute(TEXT_SIZE_ATTR);
  }
}

function changed() {
  applyTextSize();
  for (const l of listeners) l();
}

function write(size: TextSize) {
  unsaved = null;
  try {
    if (size === "large") localStorage.setItem(KEY, LARGE);
    else localStorage.removeItem(KEY);
  } catch {
    unsaved = size;
  }
  changed();
}

/** 앱을 열 때 한 번: 기억한 크기를 적용하고, 다른 탭에서 바꾼 것도 따라간다. 돌려주는 함수를 부르면 그만 듣는다. */
export function startTextSize(): () => void {
  applyTextSize();
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY && e.key !== null) return;
    // 다른 탭에서 저장에 성공한 것이니, 여기서 저장하지 못해 들고 있던 값은 버린다.
    unsaved = null;
    changed();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

/** 글자 크기가 바뀔 때 알림을 받는다. */
export function onTextSizeChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

export function useTextSize(): [TextSize, (size: TextSize) => void] {
  const size = useSyncExternalStore(onTextSizeChange, read, () => "normal" as const);
  return [size, useCallback((next: TextSize) => write(next), [])];
}

const scaleOf = (size: TextSize) => (size === "large" ? LARGE_SCALE : 1);

/** 숫자로만 받는 곳(그래프, 팝오버 간격)에 곱할 배율. */
export function useTextScale(): number {
  return scaleOf(useTextSize()[0]);
}

/** 시안의 px를 뿌리 글자 크기를 따르는 길이로. */
export const rem = (px: number) => `${px / ROOT_PX}rem`;

/**
 * 코드에서 창 폭을 볼 때 쓰는 기준. 크게일 때는 칸이 커진 만큼 기준도 넓혀, CSS의 창 폭 기준과 같은 때에 바뀌게 한다.
 * 미디어 쿼리의 rem은 브라우저의 기본 글꼴 크기를 따르므로, 브라우저 글꼴을 키운 PC에서도 커진 칸에 맞춰 바뀐다.
 */
export const maxWidthQuery = (px: number) => `(max-width: ${+((px / ROOT_PX) * scaleOf(read())).toFixed(6)}rem)`;

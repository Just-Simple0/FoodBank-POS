import { useCallback, useSyncExternalStore } from "react";
import { maxWidthQuery, onTextSizeChange } from "../lib/textSize";

/**
 * 옆 줄을 접었는지. PC(브라우저)마다 기억한다: 서버·DB를 건드리지 않고,
 * 사무실 PC에서 PIN으로 직원이 바뀌어도 옆 줄 모양이 그대로다.
 */
const KEY = "fbpos.sidebar";
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === "collapsed";
  } catch {
    return false;
  }
}

function write(collapsed: boolean) {
  try {
    if (collapsed) localStorage.setItem(KEY, "collapsed");
    else localStorage.removeItem(KEY);
  } catch {
    // 저장이 막힌 브라우저에서도 이번 화면에서는 바뀌게 둔다.
  }
  memo = collapsed;
  for (const l of listeners) l();
}

let memo: boolean | null = null;
const snapshot = () => (memo ??= read());

function subscribe(cb: () => void) {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY) return;
    memo = read();
    cb();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}

/** 시험에서 저장값을 지운 뒤 다시 읽게. */
export function resetSidebarMemo() {
  memo = null;
}

export function useSidebarCollapsed(): [boolean, (next: boolean) => void] {
  const collapsed = useSyncExternalStore(subscribe, snapshot, () => false);
  const set = useCallback((next: boolean) => write(next), []);
  return [collapsed, set];
}

/**
 * 창이 이보다 좁으면 옆 줄을 저절로 접는다(본문이 너무 좁아지지 않게).
 * 기억해 둔 선택은 그대로 두어, 창을 다시 넓히면 원래대로 열린다.
 */
const NARROW_MAX = 1199.98;

function subscribeNarrow(cb: () => void) {
  if (typeof window.matchMedia !== "function") return () => {};
  let mq = window.matchMedia(maxWidthQuery(NARROW_MAX));
  mq.addEventListener("change", cb);
  // 글자 크기를 바꾸면 기준 폭도 바뀐다.
  const stop = onTextSizeChange(() => {
    mq.removeEventListener("change", cb);
    mq = window.matchMedia(maxWidthQuery(NARROW_MAX));
    mq.addEventListener("change", cb);
    cb();
  });
  return () => {
    stop();
    mq.removeEventListener("change", cb);
  };
}
const narrowNow = () => typeof window.matchMedia === "function" && window.matchMedia(maxWidthQuery(NARROW_MAX)).matches;

export function useNarrowWindow(): boolean {
  return useSyncExternalStore(subscribeNarrow, narrowNow, () => false);
}

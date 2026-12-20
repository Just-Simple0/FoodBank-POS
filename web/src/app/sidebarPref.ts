import { useCallback, useSyncExternalStore } from "react";

/**
 * 옆 줄을 접었는지. PC(브라우저)마다 기억한다: 서버·DB를 건드리지 않고,
 * 메인 PC에서 PIN으로 직원이 바뀌어도 옆 줄 모양이 그대로다.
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

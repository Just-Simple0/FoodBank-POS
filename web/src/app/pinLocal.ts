import { useSyncExternalStore } from "react";

/**
 * 메인 PC에서 고른 직원의 세션을 이 브라우저 안에서 나누는 곳.
 * 같은 브라우저의 탭들은 세션 쿠키를 함께 쓰므로, 잠금과 마지막 입력 시각도 탭끼리 함께 본다.
 * - 잠금: 누르는 즉시 이 세션을 가린다. 서버에 닿지 못해 세션이 남아 있어도, 새로 고쳐도, 다른 탭에서도 가린 채로 둔다.
 *   새로 들어가면 세션 번호가 바뀌므로 저절로 풀린다.
 * - 마지막 입력: 한 탭에서 쓰는 동안 다른 탭이 혼자 잠그지 않게 한다.
 * 브라우저 저장소를 쓸 수 없으면 이 탭 안에서만 기억한다.
 */
const LOCK_KEY = "pos.pin.locked";
const ACTIVITY_KEY = "pos.pin.activity";

let memoryLocked: string | null = null;
let memoryActivity: string | null = null;
const listeners = new Set<() => void>();

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 저장소를 못 쓰면 메모리 값만 쓴다.
  }
}

function lockedSession(): string | null {
  return read(LOCK_KEY) ?? memoryLocked;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key === LOCK_KEY || e.key === null) fn();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", onStorage);
  };
}

/** 이 세션을 잠갔다고 적는다. 이 탭과 다른 탭 모두 바로 가린다. */
export function markPinLocked(sessionId: number): void {
  memoryLocked = String(sessionId);
  write(LOCK_KEY, memoryLocked);
  for (const fn of listeners) fn();
}

/** 이 세션이 잠긴 것으로 적혀 있으면 true. */
export function usePinLocked(sessionId: number | undefined): boolean {
  const locked = useSyncExternalStore(subscribe, lockedSession);
  return sessionId !== undefined && locked === String(sessionId);
}

/** 이 세션에서 손댄 시각을 적는다. */
export function sharePinActivity(sessionId: number, at: number): void {
  memoryActivity = `${sessionId}:${at}`;
  write(ACTIVITY_KEY, memoryActivity);
}

/** 이 세션에서 어느 탭이든 마지막으로 손댄 시각. 없으면 0. */
export function sharedPinActivity(sessionId: number): number {
  const raw = read(ACTIVITY_KEY) ?? memoryActivity;
  if (!raw) return 0;
  const [sid, at] = raw.split(":");
  return sid === String(sessionId) ? Number(at) || 0 : 0;
}

/** 테스트용: 기억한 값을 비운다. */
export function resetPinLocal(): void {
  memoryLocked = null;
  memoryActivity = null;
  try {
    window.localStorage.removeItem(LOCK_KEY);
    window.localStorage.removeItem(ACTIVITY_KEY);
  } catch {
    // 없음
  }
  for (const fn of listeners) fn();
}

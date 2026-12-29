import { useSyncExternalStore } from "react";

/**
 * 고른 직원의 세션을 이 브라우저 안에서 나누는 곳.
 * 같은 브라우저의 탭들은 세션 쿠키를 함께 쓰므로, 잠금과 마지막 입력 시각도 탭끼리 함께 본다.
 * - 잠금: 누르는 즉시 이 세션을 가린다. 서버에 닿지 못해 세션이 남아 있어도, 새로 고쳐도, 다른 탭에서도 가린 채로 둔다.
 *   잠근 세션은 하나씩 따로 적어 두어, 다른 직원이 잠가도 앞 잠금이 지워지지 않는다. 새로 들어가면 세션 번호가 바뀌므로 저절로 풀린다.
 * - 잠그는 중: 이 탭에서 보낸 잠금 요청이 끝난 뒤에 다음 로그인을 보낸다(순서를 지키려고. 서버의 잠금은 쿠키를 지우지 않아 다른 탭의 늦은 응답도 새 세션에 닿지 않는다).
 * - 모르는 세션: 로그인을 보내기 바로 전에 적고, 서버가 알려 준 사람과 세션이 방금 연 것과 같거나 열린 세션이 없다고 확인한 뒤에만 지운다.
 *   적혀 있는 동안에는 새로 고쳐도, 다른 탭에서도 안쪽 화면을 새로 열지 않는다(이미 쓰고 있던 화면은 그대로다).
 * - 차례: 로그인부터 그 확인이나 뒷정리까지는 이 브라우저에서 한 번에 하나만 한다. 다른 탭이 하는 중인 것을 확인된 것으로 지우지 않게.
 * - 마지막 입력: 한 탭에서 쓰는 동안 다른 탭이 혼자 잠그지 않게 한다.
 * 저장소에 적지 못하면 잠금과 마지막 입력은 이 탭 안에서만 기억하고, 모르는 세션은 적지 못하면 로그인을 보내지 않는다.
 */
const LOCK_KEY = "pos.pin.locked";
const ACTIVITY_KEY = "pos.pin.activity";
const UNSURE_KEY = "pos.pin.unsure";

/** 적어 두는 잠근 세션 수. 세션 번호는 늘기만 하므로 오래된 것부터 버린다. */
const KEEP_LOCKED = 50;

/**
 * 이 탭이 한 번이라도 잠긴 것으로 본 세션(이 탭에서 잠갔거나 저장소에서 읽음).
 * 저장소에 쓰지 못하거나 저장소의 기록이 정리돼도, 이 탭에서는 새 세션이 생길 때까지 가린 채로 둔다.
 */
const memoryLocked = new Set<string>();
let memoryActivity: string | null = null;
let lockingCount = 0;
let lockingDone: Promise<void> = Promise.resolve();
let lastTurn: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();
const notify = () => {
  for (const fn of listeners) fn();
};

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

function storedLocked(): string[] {
  const raw = read(LOCK_KEY);
  if (!raw) return [];
  try {
    const list: unknown = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/** 잠근 세션 모두(저장소에서 본 것을 이 탭에 더해 둠). 바뀌었는지 비교할 수 있게 문자열 하나로 돌려준다. */
function lockedSnapshot(): string {
  for (const id of storedLocked()) memoryLocked.add(id);
  return [...memoryLocked].sort().join(",");
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key === LOCK_KEY || e.key === UNSURE_KEY || e.key === null) fn();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", onStorage);
  };
}

/** 이 세션을 잠갔다고 적는다. 이 탭과 다른 탭 모두 바로 가린다. */
export function markPinLocked(sessionId: number): void {
  const id = String(sessionId);
  memoryLocked.add(id);
  const list = storedLocked().filter((v) => v !== id);
  list.push(id);
  write(LOCK_KEY, JSON.stringify(list.slice(-KEEP_LOCKED)));
  notify();
}

/** 이 세션이 잠긴 것으로 적혀 있으면 true. */
export function usePinLocked(sessionId: number | undefined): boolean {
  const locked = useSyncExternalStore(subscribe, lockedSnapshot);
  return sessionId !== undefined && locked.split(",").includes(String(sessionId));
}

/** 잠금 요청을 보내는 동안 부른다. 끝날 때까지 다음 직원은 들어가지 못한다. */
export function trackPinLocking(request: Promise<unknown>): Promise<void> {
  lockingCount += 1;
  notify();
  const done = request.then(
    () => undefined,
    () => undefined,
  );
  const settled = done.finally(() => {
    lockingCount -= 1;
    notify();
  });
  lockingDone = Promise.all([lockingDone, settled]).then(() => undefined);
  return settled;
}

/** 이 탭에서 보낸 잠금 요청이 모두 끝날 때까지 기다린다. */
export function pinLockingSettled(): Promise<void> {
  return lockingDone;
}

/** 이 탭에서 보낸 잠금 요청이 아직 끝나지 않았으면 true. */
export function usePinLocking(): boolean {
  return useSyncExternalStore(subscribe, () => lockingCount > 0);
}

const TURN = "pos.pin.turn";

/**
 * 이 브라우저에서 직원이 들어오거나, 이미 열린 세션으로 안쪽 화면을 열어도 되는지. 탭끼리 차례를 세우고(Web Locks) 확인하지 못한 세션을 나눠 적을(저장소) 수 있어야 한다.
 * 앱을 여는 주소(메인 PC의 127.0.0.1, 다른 PC의 HTTPS)에서는 크롬·엣지 69, 사파리 15.4부터 된다.
 */
export function canPinLogin(): boolean {
  if (!(navigator as { locks?: LockManager }).locks) return false;
  const probe = "pos.pin.probe";
  try {
    window.localStorage.setItem(probe, "1");
    window.localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

/**
 * 로그인이나 뒷정리를 앞의 것이 모두 끝난 뒤에 한다. 탭끼리도 차례를 선다(하던 탭이 닫히면 브라우저가 차례를 넘긴다).
 * canPinLogin이 아닌 브라우저에서는 하지 않는다.
 */
export function inPinTurn(run: () => Promise<void>): Promise<void> {
  const mine = lastTurn.then(async () => {
    await navigator.locks.request(TURN, run);
  });
  lastTurn = mine.catch(() => undefined);
  return mine;
}

/** 누구의 것인지 확인하지 못한 세션이 있을 수 있으면 true. 저장소를 읽지 못하면 알 수 없으므로 있을 수 있는 것으로 본다. */
export function pinUnsure(): boolean {
  try {
    return window.localStorage.getItem(UNSURE_KEY) !== null;
  } catch {
    return true;
  }
}

/** 모르는 세션이 생길 수 있다고 적는다. 다른 탭도 볼 수 있게 적혔을 때만 true이고, 아니면 로그인을 보내지 않아야 한다. */
export function markPinUnsure(): boolean {
  try {
    window.localStorage.setItem(UNSURE_KEY, "1");
    return true;
  } catch {
    return false;
  } finally {
    notify();
  }
}

/** 확인이 끝나 지운다. 지우지 못하면 적힌 채로 남아 안쪽 화면을 열지 않는다. */
export function clearPinUnsure(): void {
  try {
    window.localStorage.removeItem(UNSURE_KEY);
  } catch {
    // 그대로 둔다.
  }
  notify();
}

export const usePinUnsure = (): boolean => useSyncExternalStore(subscribe, pinUnsure);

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

/** 다른 탭에서 손댔을 때 부른다. */
export function onPinActivity(fn: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === ACTIVITY_KEY) fn();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

/** 테스트용: 기억한 값을 비운다. */
export function resetPinLocal(): void {
  memoryLocked.clear();
  memoryActivity = null;
  lockingCount = 0;
  lockingDone = Promise.resolve();
  lastTurn = Promise.resolve();
  try {
    window.localStorage.removeItem(UNSURE_KEY);
    window.localStorage.removeItem(LOCK_KEY);
    window.localStorage.removeItem(ACTIVITY_KEY);
  } catch {
    // 없음
  }
  notify();
}

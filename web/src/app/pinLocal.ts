import { useSyncExternalStore } from "react";

/**
 * 고른 직원의 세션을 이 브라우저 안에서 나누는 곳.
 * 같은 브라우저의 탭들은 세션 쿠키를 함께 쓰므로, 잠금과 마지막 입력 시각도 탭끼리 함께 본다.
 * - 잠금: 누르는 즉시 이 세션을 가린다. 서버에 닿지 못해 세션이 남아 있어도, 새로 고쳐도, 다른 탭에서도 가린 채로 둔다.
 *   잠근 세션은 하나씩 따로 적어 두어, 다른 직원이 잠가도 앞 잠금이 지워지지 않는다. 새로 들어가면 세션 번호가 바뀌므로 저절로 풀린다.
 * - 잠그는 중: 이 탭에서 보낸 잠금 요청이 끝난 뒤에 다음 로그인을 보낸다(순서를 지키려고. 서버의 잠금은 쿠키를 지우지 않아 다른 탭의 늦은 응답도 새 세션에 닿지 않는다).
 * - 문 잡아 두기: 로그인을 보낸 뒤 화면에 보이는 사람의 세션인 것이 확실해질 때까지 안쪽 화면을 열지 않는다.
 *   답을 받지 못해 세션이 열렸는지 모르면, 그 세션을 닫았거나 새로 들어갈 때까지(새로 고쳐도) 잡아 둔다.
 * - 마지막 입력: 한 탭에서 쓰는 동안 다른 탭이 혼자 잠그지 않게 한다.
 * 브라우저 저장소를 쓸 수 없으면 이 탭 안에서만 기억한다.
 */
const LOCK_KEY = "pos.pin.locked";
const ACTIVITY_KEY = "pos.pin.activity";
/** 이 탭의 것(sessionStorage). */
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
let entering = 0;
let unsure: boolean | null = null;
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

/** 열렸는지 모르는 세션이 남아 있으면 true. */
export function pinUnsure(): boolean {
  if (unsure === null) {
    try {
      unsure = window.sessionStorage.getItem(UNSURE_KEY) !== null;
    } catch {
      unsure = false;
    }
  }
  return unsure;
}

export function setPinUnsure(value: boolean): void {
  unsure = value;
  try {
    if (value) window.sessionStorage.setItem(UNSURE_KEY, "1");
    else window.sessionStorage.removeItem(UNSURE_KEY);
  } catch {
    // 저장소를 못 쓰면 메모리 값만 쓴다.
  }
  notify();
}

/** 로그인을 보내기 전에 부른다. 돌려준 함수를 부를 때까지 안쪽 화면을 열지 않는다. */
export function holdPinDoor(): () => void {
  entering += 1;
  notify();
  return () => {
    entering -= 1;
    notify();
  };
}

/** 지금은 서버가 세션이 있다고 해도 안쪽 화면을 열면 안 되면 true. */
export function usePinDoorHeld(): boolean {
  return useSyncExternalStore(subscribe, () => entering > 0 || pinUnsure());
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
  entering = 0;
  unsure = null;
  try {
    window.sessionStorage.removeItem(UNSURE_KEY);
    window.localStorage.removeItem(LOCK_KEY);
    window.localStorage.removeItem(ACTIVITY_KEY);
  } catch {
    // 없음
  }
  notify();
}

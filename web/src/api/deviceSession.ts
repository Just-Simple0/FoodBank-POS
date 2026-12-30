import { useSyncExternalStore } from "react";
import { createDeviceKey, deleteDeviceKey, readDeviceKey, signChallenge, type DeviceKey } from "./deviceKey";
import { ApiError, jsonInit, readBody, sendOnce } from "./http";
import type { ThisPc } from "./me";

/**
 * 등록된 PC의 기기 세션(1시간 쿠키) 새로 받기와 PC 등록. 메인 PC에서는 쓰이지 않는다(기기 세션을 묻지 않음).
 * 중계를 거치면 요청 하나에 0.2~0.5초라, 차례로 기다리는 요청을 줄이는 데 신경 쓴다.
 */

// ── 이 PC를 쓸 수 있는지 ──

/** unregistered: 등록 안 됐거나 삭제됨. suspended: 책임자가 중지함. null: 모르거나 쓸 수 있음. */
export type Block = "unregistered" | "suspended" | null;
let block: Block = null;
const listeners = new Set<() => void>();
export function setBlock(next: Block): void {
  if (block === next) return;
  block = next;
  for (const fn of listeners) fn();
}
export const useBlock = (): Block =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => block,
  );

// ── 마지막으로 세션을 받은 때 ──

/** 쿠키는 화면이 읽을 수 없어 받은 때를 적어 둔다. 탭끼리 함께 본다. */
const STAMP = "pos.device.session";
/** 서버의 기기 세션 길이(1시간)보다 조금 짧게. */
const SESSION_MS = 59 * 60_000;

function readStamp(): number | null {
  try {
    return Number(localStorage.getItem(STAMP)) || null;
  } catch {
    return null;
  }
}
function writeStamp(at: number | null): void {
  try {
    if (at === null) localStorage.removeItem(STAMP);
    else localStorage.setItem(STAMP, String(at));
  } catch {
    // 적지 못하면 서버의 답(401)을 받고 나서 새로 받는다.
  }
}

/** 받은 지 오래돼 끝났을 것인지. 적어 둔 것이 없으면(메인 PC, 처음) 모르므로 false. */
export function sessionExpired(): boolean {
  const at = readStamp();
  return at !== null && Math.abs(Date.now() - at) >= SESSION_MS;
}

// 다른 탭이 막힌 것을 알았으면(기록이 지워짐) 이 탭도 바로 확인하고, 다른 탭이 세션을 받았으면 막힌 화면을 푼다.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== STAMP) return;
    if (e.newValue) setBlock(null);
    else if (block === null) renewSession().catch(() => undefined);
  });
}

// ── 서버에 묻기 ──

/** 답이 오지 않는 요청이 잠금을 쥔 채 다른 탭까지 세우지 않게. */
const TIMEOUT_MS = 20_000;
const post = async <T>(path: string, body?: unknown): Promise<T> => {
  const signal = AbortSignal.timeout?.(TIMEOUT_MS);
  return readBody<T>(await sendOnce(path, { ...jsonInit("POST", body), ...(signal && { signal }) }));
};

/** 모든 PC를 새로 고치기로 한 업데이트 뒤면 새 화면의 빌드 파일들이 문제와 함께 온다. 내 상태(/api/me)를 물을 수 없는 등록·중지 화면이 이것으로 안다. */
let newWeb: string[] | null = null;
export const useNewWeb = (): readonly string[] | null =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => newWeb,
  );

async function askChallenge(): Promise<string> {
  const { challenge, web = null } = await post<{ challenge: string; web?: string[] }>("/api/device/challenge");
  if (web?.join() !== newWeb?.join()) {
    newWeb = web;
    for (const fn of listeners) fn();
  }
  return challenge;
}

/** 번호 화면이 미리 받아 둔 문제. 번호를 넣으면 바로 등록을 보낼 수 있다. */
let ready: { at: number; challenge: string } | null = null;
const READY_MS = 100_000;

/** 등록할 문제를 미리 받는다. */
export async function prepareRegister(): Promise<void> {
  const at = Date.now();
  ready = { at, challenge: await askChallenge() };
}
async function takeChallenge(): Promise<string> {
  const r = ready;
  ready = null;
  return r && Math.abs(Date.now() - r.at) < READY_MS ? r.challenge : askChallenge();
}

const codeOf = (err: unknown) => (err instanceof ApiError ? err.code : null);

/** 문제를 받아 서명해 보낸다. 문제가 끝났으면(409 BAD_CHALLENGE) 한 번만 다시. */
async function prove<T>(key: DeviceKey, purpose: "session" | "register", path: string, body: object): Promise<T> {
  for (let again = false; ; again = true) {
    const challenge = purpose === "register" ? await takeChallenge() : await askChallenge();
    try {
      return await post<T>(path, { ...body, challenge, signature: await signChallenge(key, purpose, challenge) });
    } catch (err) {
      if (again || codeOf(err) !== "BAD_CHALLENGE") throw err;
    }
  }
}

/** 탭끼리 한 번에 하나만. Web Locks가 없는 브라우저면 이 탭 안에서만 지킨다. */
const locked = <T>(fn: () => Promise<T>): Promise<T> =>
  typeof navigator !== "undefined" && navigator.locks ? (navigator.locks.request("pos-device-session", fn) as Promise<T>) : fn();

const notRegistered = () => new ApiError(401, "NOT_REGISTERED", "등록 안 된 PC예요.");

async function openSession(key: DeviceKey): Promise<void> {
  try {
    await prove(key, "session", "/api/device/session", { keyId: key.keyId });
  } catch (err) {
    // 삭제한 PC의 키는 더 쓸 데가 없다. 중지한 PC의 키는 재연결하면 다시 쓰므로 둔다.
    if (codeOf(err) === "NOT_REGISTERED") await deleteDeviceKey();
    throw err;
  }
  writeStamp(Date.now());
}

let renewing: Promise<void> | null = null;

/**
 * 기기 세션을 새로 받는다. 등록 안 됐거나 중지됐으면 그 화면으로 바꾸고(setBlock) 오류를 던진다.
 * failedAt: 막힌 요청을 보낸 때. 그 뒤에 이 탭이나 다른 탭이 이미 받았으면 또 받지 않는다.
 */
export function renewSession(failedAt?: number): Promise<void> {
  renewing ??= locked(async () => {
    const last = readStamp();
    if (failedAt !== undefined && last !== null && last > failedAt && last <= Date.now()) return;
    try {
      const key = await readDeviceKey();
      if (!key) throw notRegistered();
      await openSession(key);
    } catch (err) {
      const code = codeOf(err);
      if (code === "NOT_REGISTERED" || code === "DEVICE_SUSPENDED") {
        writeStamp(null);
        setBlock(code === "NOT_REGISTERED" ? "unregistered" : "suspended");
      }
      throw err;
    }
    setBlock(null);
  }).finally(() => {
    renewing = null;
  });
  return renewing;
}

// ── PC 등록 ──

/** already면 이미 등록된 PC라 링크나 번호를 쓰지 않았다. 중지된 PC면 이름을 모른다(pc: null). */
export interface RegisterResult {
  already: boolean;
  pc: ThisPc | null;
}

/** 등록을 보냈는데 답을 받지 못한 키. 다시 했을 때 이미 등록돼 있으면 그 등록이 된 것이다. */
let unanswered: string | null = null;

const thisPc = async (): Promise<ThisPc | null> => {
  try {
    return (await readBody<{ device: ThisPc }>(await sendOnce("/api/me", { method: "GET", headers: { Accept: "application/json" } }))).device;
  } catch {
    return null;
  }
};

/** 등록 링크의 토큰이나 번호로 이 PC를 등록한다. 화면(막힘)은 부르는 쪽이 바꾼다. */
export function registerPc(by: { token: string } | { code: string }): Promise<RegisterResult> {
  return locked(async () => {
    const old = await readDeviceKey();
    if (old) {
      try {
        await openSession(old);
        return { already: old.keyId !== unanswered, pc: await thisPc() };
      } catch (err) {
        if (codeOf(err) === "DEVICE_SUSPENDED") return { already: true, pc: null };
        if (codeOf(err) !== "NOT_REGISTERED") throw err;
      }
    }
    // 답을 받지 못해도 다음에 이어지게, 보내기 전에 저장한다.
    const key = await createDeviceKey();
    try {
      const { device } = await prove<{ device: ThisPc }>(key, "register", "/api/register", { ...by, publicKey: key.publicKey });
      unanswered = null;
      writeStamp(Date.now());
      // 디스크가 모자랄 때 브라우저가 키를 지우지 않게 부탁한다. 거절돼도 쓰는 데는 지장이 없다.
      void navigator.storage?.persist?.().catch(() => undefined);
      return { already: false, pc: device };
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        await deleteDeviceKey();
        if (err.code === "ALREADY_REGISTERED") return { already: true, pc: await thisPc() };
      } else unanswered = key.keyId;
      throw err;
    }
  });
}

/** 시험용: 탭을 새로 연 것과 같게. */
export function resetDeviceSessionForTest(): void {
  block = null;
  newWeb = null;
  ready = null;
  renewing = null;
  unanswered = null;
}

import { renewSession, sessionExpired } from "./deviceSession";
import { ApiError, counted, errorOf, jsonInit, NETWORK_ERROR, readBody, sendOnce } from "./http";
import { currentTurn, type Turn } from "./turn";

export { ApiError, limited, NETWORK_ERROR, NETWORK_TEXT } from "./http";

const lost = new Set<() => void>();
/** 요청이 서버에 닿지 못했거나 도중에 끊겼을 때 알린다. 중지·삭제한 PC의 처리 중이던 요청도 이렇게 끊긴다. */
export function onConnectionLost(fn: () => void): () => void {
  lost.add(fn);
  return () => void lost.delete(fn);
}
export function connectionLost(): void {
  for (const fn of lost) fn();
}

const needsSession = async (res: Response) => res.status === 401 && (await errorOf(res.clone())).code === "DEVICE_SESSION";

/** 닿지 못한 요청이면 알린다. 내 상태를 묻는 것은 그 알림으로 다시 부르는 요청이라 뺀다. */
async function noticing<T>(path: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ApiError && err.code === NETWORK_ERROR && path !== "/api/me") connectionLost();
    throw err;
  }
}

/**
 * 잠겨 있을 때도 답을 바로 받는 요청. 문(직원 고르기, 잠금, 내 상태)이 보내는 것과,
 * 창구가 뒤에서 보내는 것(변경, 제공 기록). 창구는 스스로 멈추고(counterSync.ts), 누가 한 일인지(by) 함께 보내 다른 직원의 이름으로 되지 않는다.
 */
const NOT_HELD = /^\/api\/(me$|pin\/|counter(\/|\?|$)|provisions$)/;
const turnFor = (path: string): Turn | null => (NOT_HELD.test(path) ? null : currentTurn());

/**
 * 모든 요청의 길(파일 내려받기도). 기기 세션이 끝났으면 새로 받고 원래 요청을 한 번 다시 보낸다.
 * 이 답은 서버가 요청을 처리하기 전에 막은 것이라, 읽기 외의 요청도 다시 보내도 된다.
 * 세션을 받는 사이 화면이 잠겼으면 그 직원이 돌아온 뒤에 보낸다(다음 직원의 이름으로 가지 않게).
 */
export function send(path: string, init: RequestInit): Promise<Response> {
  const turn = turnFor(path);
  return noticing(path, async () => {
    // 끝난 줄 알면 헛걸음하지 않고 먼저 받는다(아침에 처음 열 때).
    if (sessionExpired()) {
      await renewSession();
      await turn?.mine();
    }
    const at = Date.now();
    const res = await sendOnce(path, init);
    if (!(await needsSession(res))) return res;
    await renewSession(at);
    await turn?.mine();
    return sendOnce(path, init);
  });
}

/**
 * 잠그기 전에 보낸 요청의 답은 그 직원이 돌아온 뒤에 전한다(turn.ts).
 * 읽기는 그사이 낡았으니 답을 버리고 다시 받는다. 바꾸는 요청은 다시 보내지 않고 받아 둔 결과를 그대로 전한다.
 */
const call = <T>(path: string, init: RequestInit): Promise<T> => (init.method === "GET" ? ask<T>(path, init) : counted("writes", () => ask<T>(path, init)));

async function ask<T>(path: string, init: RequestInit): Promise<T> {
  const turn = turnFor(path);
  const result = await counted("reads", () => send(path, init).then((res) => noticing(path, () => readBody<T>(res))))
    .then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
  if (turn?.paused) {
    await turn.mine();
    if (init.method === "GET") return ask<T>(path, init);
  }
  if ("error" in result) throw result.error;
  return result.value;
}

export const api = {
  get: <T>(path: string, signal?: AbortSignal, headers?: Record<string, string>) => call<T>(path, { method: "GET", headers: { Accept: "application/json", ...headers }, ...(signal && { signal }) }),
  post: <T>(path: string, body?: unknown, signal?: AbortSignal) => call<T>(path, { ...jsonInit("POST", body), ...(signal && { signal }) }),
  patch: <T>(path: string, body?: unknown) => call<T>(path, jsonInit("PATCH", body)),
  put: <T>(path: string, body?: unknown) => call<T>(path, jsonInit("PUT", body)),
};

/** 다시 해도 같은 결과일 오류(권한·입력)는 재시도하지 않는다. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return failureCount < 2;
}

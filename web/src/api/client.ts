import { renewSession, sessionExpired } from "./deviceSession";
import { ApiError, errorOf, jsonInit, NETWORK_ERROR, readBody, sendOnce } from "./http";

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
 * 모든 요청의 길(파일 내려받기도). 기기 세션이 끝났으면 새로 받고 원래 요청을 한 번 다시 보낸다.
 * 이 답은 서버가 요청을 처리하기 전에 막은 것이라, 읽기 외의 요청도 다시 보내도 된다.
 */
export const send = (path: string, init: RequestInit): Promise<Response> =>
  noticing(path, async () => {
    // 끝난 줄 알면 헛걸음하지 않고 먼저 받는다(아침에 처음 열 때).
    if (sessionExpired()) await renewSession();
    const at = Date.now();
    const res = await sendOnce(path, init);
    if (!(await needsSession(res))) return res;
    await renewSession(at);
    return sendOnce(path, init);
  });

const call = <T>(path: string, init: RequestInit): Promise<T> => send(path, init).then((res) => noticing(path, () => readBody<T>(res)));

export const api = {
  get: <T>(path: string, signal?: AbortSignal) => call<T>(path, { method: "GET", headers: { Accept: "application/json" }, ...(signal && { signal }) }),
  post: <T>(path: string, body?: unknown, signal?: AbortSignal) => call<T>(path, { ...jsonInit("POST", body), ...(signal && { signal }) }),
  patch: <T>(path: string, body?: unknown) => call<T>(path, jsonInit("PATCH", body)),
  put: <T>(path: string, body?: unknown) => call<T>(path, jsonInit("PUT", body)),
};

/** 다시 해도 같은 결과일 오류(권한·입력)는 재시도하지 않는다. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return failureCount < 2;
}

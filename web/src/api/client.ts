/** API가 돌려준 오류. code는 서버의 error 값(예: PENDING_USER, MANAGER_ONLY). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** 서버가 덧붙인 자세한 내용(예: 확인이 필요한 분류 한도 목록). */
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export const NETWORK_ERROR = "NETWORK";

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = {
    method,
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  };
  if (method !== "GET") {
    // 서버는 읽기 외의 요청에 JSON 본문만 받는다(다른 사이트에서 보낸 폼 막기). 본문이 없어도 {}를 보낸다.
    init.headers = { ...init.headers, "Content-Type": "application/json" };
    init.body = JSON.stringify(body ?? {});
  }

  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError(0, NETWORK_ERROR, "서버에 연결하지 못했어요. 서버 PC와 Tailscale이 켜져 있는지 확인하세요.");
  }

  const text = await res.text();
  let data: unknown = undefined;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = undefined;
    }
  }

  if (!res.ok) {
    const e = (data ?? {}) as { error?: unknown; message?: unknown; details?: unknown };
    throw new ApiError(
      res.status,
      typeof e.error === "string" ? e.error : `HTTP_${res.status}`,
      typeof e.message === "string" ? e.message : "요청을 처리하지 못했어요. 잠시 뒤 다시 시도하세요.",
      e.details && typeof e.details === "object" ? (e.details as Record<string, unknown>) : undefined,
    );
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, body),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, body),
};

/** 다시 해도 같은 결과일 오류(권한·입력)는 재시도하지 않는다. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return failureCount < 2;
}

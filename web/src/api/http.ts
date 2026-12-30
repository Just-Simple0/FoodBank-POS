/** API가 돌려준 오류. code는 서버의 error 값(예: PIN_REQUIRED, MANAGER_ONLY). */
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

/** 화면에서 두 줄로 나눠 쓰기도 해 둘로 둔다. */
export const NETWORK_TEXT = ["서버에 연결하지 못했어요.", "메인 PC가 켜져 있는지, 인터넷이 되는지 확인하세요."] as const;

const networkError = () => new ApiError(0, NETWORK_ERROR, NETWORK_TEXT.join(" "));

const going = { reads: 0, writes: 0 };
/** 지금 답을 기다리는 요청 수. 업데이트 뒤 스스로 새로 고칠 때 보내는 중인 것이 끊기지 않게 본다(app/autoRenew.ts). */
export const requestsGoing = (): Readonly<typeof going> => going;
export async function counted<T>(kind: keyof typeof going, run: () => Promise<T>): Promise<T> {
  going[kind]++;
  try {
    return await run();
  } finally {
    going[kind]--;
  }
}

/** 있는 그대로 한 번 보낸다. 닿지 못하면 NETWORK 오류. */
export async function sendOnce(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(path, { credentials: "same-origin", ...init });
  } catch {
    throw networkError();
  }
}

/**
 * 답이 오지 않는 연결을 끝없이 기다리지 않는다. ms가 지나면 요청을 끊고 NETWORK 오류를 던진다.
 * 서버가 이미 받았을 수 있으니, 바꾸는 요청은 다시 보내도 되는 것(같은 번호, 잠금)에만 쓴다.
 */
export function limited<T>(run: (signal: AbortSignal) => Promise<T>, ms = 10_000): Promise<T> {
  const cut = new AbortController();
  let t: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, no) => {
    t = setTimeout(() => {
      no(networkError());
      cut.abort();
    }, ms);
  });
  return Promise.race([run(cut.signal), late]).finally(() => clearTimeout(t));
}

/** 읽기 외의 요청. 서버는 JSON 본문만 받는다(다른 사이트에서 보낸 폼 막기). 본문이 없어도 {}를 보낸다. */
export const jsonInit = (method: string, body?: unknown, accept = "application/json"): RequestInit => ({
  method,
  headers: { Accept: accept, "Content-Type": "application/json" },
  body: JSON.stringify(body ?? {}),
});

/** 본문. JSON이 아니면 undefined. 받다가 끊기면 NETWORK 오류(빈 답으로 여기지 않는다). */
async function readJson(res: Response): Promise<unknown> {
  let text: string;
  try {
    text = await res.text();
  } catch {
    throw networkError();
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** 실패한 답을 ApiError로. 서버의 안내 문구가 없으면 fallback. */
export async function errorOf(res: Response, fallback = "요청을 처리하지 못했어요. 잠시 뒤 다시 시도하세요."): Promise<ApiError> {
  const e = ((await readJson(res)) ?? {}) as { error?: unknown; message?: unknown; details?: unknown };
  return new ApiError(
    res.status,
    typeof e.error === "string" ? e.error : `HTTP_${res.status}`,
    typeof e.message === "string" ? e.message : fallback,
    e.details && typeof e.details === "object" ? (e.details as Record<string, unknown>) : undefined,
  );
}

export async function readBody<T>(res: Response): Promise<T> {
  if (!res.ok) throw await errorOf(res);
  return (await readJson(res)) as T;
}

import { vi } from "vitest";
import { resetDeviceSessionForTest } from "../api/deviceSession";

/** jsdom에 없는 IndexedDB를 이 앱이 쓰는 만큼만 흉내 낸다(표 하나, 값 몇 개). broken이면 시크릿 창처럼 열리지 않는다. */
export function stubIndexedDb({ broken = false } = {}) {
  const values = new Map<string, unknown>();
  const later = (fn: () => void) => void queueMicrotask(fn);
  const db = {
    createObjectStore: () => undefined,
    close: () => undefined,
    transaction: () => {
      const tx: Record<string, unknown> = { error: null };
      const run = (result: unknown) => {
        later(() => (tx.oncomplete as () => void)());
        return { result };
      };
      tx.objectStore = () => ({
        get: (k: string) => run(values.get(k)),
        put: (v: unknown, k: string) => run(void values.set(k, v)),
        delete: (k: string) => run(void values.delete(k)),
      });
      return tx;
    },
  };
  vi.stubGlobal("indexedDB", {
    open: () => {
      const r: Record<string, unknown> = { result: db, error: new Error("blocked") };
      later(() => (r[broken ? "onerror" : "onsuccess"] as () => void)());
      return r;
    },
  });
  return values;
}

type Answer = { status?: number; body?: unknown };
const refuse = (status: number, error: string, details?: object): Answer => ({ status, body: { error, message: `${error} 안내`, details } });

/**
 * 바깥 포트의 서버를 흉내 낸다: 기기 세션이 없으면 무엇을 물어도 401이고, 등록된 키로 맞게 서명해야 세션을 준다.
 * 상태(device)를 바꾸면 책임자가 중지·재연결·삭제한 것과 같다.
 */
export function stubPublicServer(routes: Record<string, (body: unknown) => Answer | Promise<Answer>> = {}) {
  resetDeviceSessionForTest();
  const store = stubIndexedDb();
  const s = {
    device: "none" as "none" | "active" | "suspended",
    /** 이 브라우저가 가진 쿠키가 아직 통하는지. */
    session: false,
    keyId: null as string | null,
    /** 쓸 수 있는 링크 토큰과 번호. */
    token: "TOKEN",
    code: "48271593",
    /** 다음 등록의 답을 잃어버린다(서버에서는 됐다). */
    loseAnswer: false,
    /** 모든 PC를 새로 고치기로 한 업데이트 뒤에 문제와 함께 주는 새 화면의 빌드 파일들. */
    web: undefined as string[] | undefined,
    calls: [] as string[],
    store,
  };
  let seq = 0;
  let live: string | null = null;
  const pc = { id: 4, kind: "shared", name: "창구 2번 PC" };
  const verify = async (key: string, purpose: string, b: { challenge: string; signature: string }) => {
    if (b.challenge !== live) return false;
    live = null;
    const bytes = (t: string) => Uint8Array.from(atob(t.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
    const k = await crypto.subtle.importKey("spki", bytes(key), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, k, bytes(b.signature), new TextEncoder().encode(`foodbank-pos:${purpose}:${b.challenge}`));
  };
  let publicKey = "";
  const answer = async (key: string, body: never): Promise<Answer> => {
    if (key === "POST /api/device/challenge") {
      live = `문제${++seq}`;
      return { body: { challenge: live, expiresInSec: 120, web: s.web } };
    }
    if (key === "POST /api/device/session") {
      const b = body as { keyId: string; challenge: string; signature: string };
      if (b.challenge !== live) return refuse(409, "BAD_CHALLENGE");
      if (s.device === "none" || b.keyId !== s.keyId || !(await verify(publicKey, "session", b))) return refuse(401, "NOT_REGISTERED");
      if (s.device === "suspended") return refuse(403, "DEVICE_SUSPENDED");
      s.session = true;
      return { body: { ok: true } };
    }
    if (key === "POST /api/register") {
      const b = body as { token?: string; code?: string; publicKey: string; challenge: string; signature: string };
      if (b.token !== s.token && b.code !== s.code) return refuse(400, "INVITE_INVALID");
      if (!(await verify(b.publicKey, "register", b))) return refuse(409, "BAD_CHALLENGE");
      publicKey = b.publicKey;
      s.keyId = (store.get("key") as { keyId: string } | undefined)?.keyId ?? null;
      s.device = "active";
      s.token = s.code = "";
      if (s.loseAnswer) {
        s.loseAnswer = false;
        throw new TypeError("network");
      }
      s.session = true;
      return { status: 201, body: { device: pc } };
    }
    if (!s.session || s.device !== "active") return refuse(401, "DEVICE_SESSION");
    if (key in routes) return routes[key]!(body);
    if (key === "GET /api/me") return { body: { state: "pin_required", user: null, device: pc, pin: null } };
    if (key === "GET /api/pin/staff") return { body: { staff: [{ id: 2, name: "이사무", role: "staff", locked: false }] } };
    return refuse(404, "NOT_FOUND");
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${String(input)}`;
      s.calls.push(key);
      const r = await answer(key, (init?.body ? JSON.parse(String(init.body)) : undefined) as never);
      return new Response(r.body === undefined ? "" : JSON.stringify(r.body), { status: r.status ?? 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  return s;
}

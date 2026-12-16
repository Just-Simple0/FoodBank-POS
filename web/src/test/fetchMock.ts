import { vi } from "vitest";

type Handler = (init: RequestInit | undefined) => { status?: number; body?: unknown } | Promise<{ status?: number; body?: unknown }>;

/** 주소별 가짜 응답. 부른 요청은 calls에 남는다. */
export function mockFetch(routes: Record<string, Handler>) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const key = `${init?.method ?? "GET"} ${url}`;
    const h = routes[key];
    if (!h) return new Response(JSON.stringify({ error: "NOT_FOUND", message: "없는 주소예요." }), { status: 404 });
    const r = await h(init);
    return new Response(r.body === undefined ? "" : JSON.stringify(r.body), {
      status: r.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fn);
  return { fn, calls };
}

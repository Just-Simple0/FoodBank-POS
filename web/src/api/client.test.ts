import { afterEach, describe, expect, it, vi } from "vitest";
import { mockFetch } from "../test/fetchMock";
import { api, ApiError, shouldRetry } from "./client";

afterEach(() => vi.unstubAllGlobals());

describe("api", () => {
  it("POST는 본문이 없어도 JSON {}을 보낸다", async () => {
    const { calls } = mockFetch({ "POST /api/x": () => ({ body: { ok: true } }) });
    await api.post("/api/x");
    const init = calls[0]!.init!;
    expect(init.body).toBe("{}");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });

  it("GET에는 본문을 붙이지 않는다", async () => {
    const { calls } = mockFetch({ "GET /api/x": () => ({ body: { a: 1 } }) });
    await expect(api.get("/api/x")).resolves.toEqual({ a: 1 });
    expect(calls[0]!.init!.body).toBeUndefined();
  });

  it("서버 오류는 code와 안내 문구를 담은 ApiError", async () => {
    mockFetch({ "GET /api/x": () => ({ status: 403, body: { error: "MANAGER_ONLY", message: "관리직만 할 수 있어요." } }) });
    const err = await api.get("/api/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 403, code: "MANAGER_ONLY", message: "관리직만 할 수 있어요." });
  });

  it("JSON이 아닌 오류 응답도 처리한다", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>bad gateway</html>", { status: 502 })));
    await expect(api.get("/api/x")).rejects.toMatchObject({ status: 502, code: "HTTP_502" });
  });

  it("연결 실패는 NETWORK", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("failed"))));
    await expect(api.get("/api/x")).rejects.toMatchObject({ status: 0, code: "NETWORK" });
  });

  it("4xx는 다시 시도하지 않는다", () => {
    expect(shouldRetry(0, new ApiError(403, "X", ""))).toBe(false);
    expect(shouldRetry(0, new ApiError(503, "X", ""))).toBe(true);
    expect(shouldRetry(2, new ApiError(503, "X", ""))).toBe(false);
  });
});

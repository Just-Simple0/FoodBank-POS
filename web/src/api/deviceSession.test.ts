import { afterEach, describe, expect, it, vi } from "vitest";
import { stubIndexedDb, stubPublicServer } from "../test/fakeDevice";
import { api, onConnectionLost, send } from "./client";
import { registerPc, renewSession, resetDeviceSessionForTest } from "./deviceSession";
import { jsonInit } from "./http";

afterEach(() => {
  resetDeviceSessionForTest();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const STAMP = "pos.device.session";
/** 등록까지 마친 PC. 부른 기록은 비운다. */
async function registered(routes?: Parameters<typeof stubPublicServer>[0]) {
  const s = stubPublicServer(routes);
  await registerPc({ token: "TOKEN" });
  s.calls.length = 0;
  return s;
}
/** 서버가 다시 켜졌을 때처럼, 받은 지 얼마 안 됐는데 쿠키가 통하지 않는다. */
const drop = (s: Awaited<ReturnType<typeof registered>>) => {
  s.session = false;
  localStorage.setItem(STAMP, String(Date.now() - 60_000));
};

describe("기기 세션", () => {
  it("개인 키는 꺼낼 수 없고, 키와 공개 키만 저장한다", async () => {
    const s = await registered();
    const key = s.store.get("key") as { keys: CryptoKeyPair; keyId: string };
    expect(key.keys.privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("pkcs8", key.keys.privateKey)).rejects.toThrow();
    expect(key.keyId).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("세션이 끝나 막힌 요청은 한 번 새로 받고 그대로 다시 보낸다. 나란히 막혀도 한 번만 받는다", async () => {
    const bodies: unknown[] = [];
    const s = await registered({ "POST /api/x": (b) => (bodies.push(b), { body: { ok: true } }), "GET /api/a": () => ({ body: 1 }), "GET /api/b": () => ({ body: 2 }) });
    drop(s);
    await expect(Promise.all([api.post("/api/x", { n: 1 }), api.get("/api/a"), api.get("/api/b")])).resolves.toEqual([{ ok: true }, 1, 2]);
    expect(bodies).toEqual([{ n: 1 }]);
    expect(s.calls.filter((c) => c.includes("/device/"))).toEqual(["POST /api/device/challenge", "POST /api/device/session"]);
  });

  it("끝난 줄 알면 헛걸음하지 않고 먼저 받는다", async () => {
    const s = await registered({ "GET /api/a": () => ({ body: 1 }) });
    s.session = false;
    localStorage.setItem(STAMP, String(Date.now() - 61 * 60_000));
    await expect(Promise.all([api.get("/api/a"), api.get("/api/me")])).resolves.toMatchObject([1, { state: "pin_required" }]);
    expect(s.calls.slice(0, 2)).toEqual(["POST /api/device/challenge", "POST /api/device/session"]);
    expect(s.calls.slice(2).sort()).toEqual(["GET /api/a", "GET /api/me"]);
  });

  it("탭끼리는 잠금으로 한 줄로 서고, 다른 탭이 먼저 받았으면 또 받지 않는다", async () => {
    const s = await registered({ "GET /api/a": () => ({ body: 1 }) });
    drop(s);
    const names: string[] = [];
    vi.stubGlobal("navigator", {
      ...navigator,
      locks: {
        request: async (name: string, fn: () => Promise<unknown>) => {
          names.push(name);
          // 잠금을 기다리는 사이 다른 탭이 세션을 받았다.
          await new Promise((r) => setTimeout(r, 5));
          s.session = true;
          localStorage.setItem(STAMP, String(Date.now()));
          return fn();
        },
      },
    });
    await expect(api.get("/api/a")).resolves.toBe(1);
    expect(names).toEqual(["pos-device-session"]);
    expect(s.calls).toEqual(["GET /api/a", "GET /api/a"]);
  });

  it("다른 사람이 문제를 먼저 썼거나 끝났으면(409) 한 번만 다시 받는다", async () => {
    const s = await registered();
    drop(s);
    const real = globalThis.fetch;
    let bad = 1;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
      url === "/api/device/session" && bad-- > 0 ? Promise.resolve(new Response(JSON.stringify({ error: "BAD_CHALLENGE", message: "x" }), { status: 409 })) : real(url, init),
    );
    await expect(renewSession()).resolves.toBeUndefined();
    bad = 5;
    await expect(renewSession()).rejects.toMatchObject({ code: "BAD_CHALLENGE" });
  });

  it("새로 받아도 계속 막히면(쿠키를 막은 브라우저) 끝없이 돌지 않는다", async () => {
    const s = await registered();
    drop(s);
    const real = globalThis.fetch;
    let asked = 0;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
      url === "/api/a" ? (asked++, Promise.resolve(new Response(JSON.stringify({ error: "DEVICE_SESSION", message: "x" }), { status: 401 }))) : real(url, init),
    );
    await expect(api.get("/api/a")).rejects.toMatchObject({ status: 401, code: "DEVICE_SESSION" });
    expect(asked).toBe(2);
  });

  it("삭제됐으면 키를 지우고, 중지됐으면 키를 남긴다", async () => {
    const s = await registered();
    s.device = "suspended";
    await expect(api.get("/api/a")).rejects.toMatchObject({ code: "DEVICE_SUSPENDED" });
    expect(s.store.has("key")).toBe(true);
    s.device = "none";
    await expect(renewSession()).rejects.toMatchObject({ code: "NOT_REGISTERED" });
    expect(s.store.has("key")).toBe(false);
  });

  it("파일로 받는 요청도 같은 길로 간다", async () => {
    const s = await registered({ "POST /api/admin/backup/export": () => ({ body: { file: true } }) });
    drop(s);
    const res = await send("/api/admin/backup/export", jsonInit("POST", { password: "x" }, "application/octet-stream"));
    expect(res.ok).toBe(true);
    expect(s.calls.filter((c) => c === "POST /api/admin/backup/export")).toHaveLength(2);
  });

  it("닿지 못하거나 받다가 끊기면 알린다. 내 상태를 묻는 요청은 빼고", async () => {
    const lost = vi.fn();
    const off = onConnectionLost(lost);
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("x")));
    await expect(api.get("/api/me")).rejects.toMatchObject({ code: "NETWORK" });
    expect(lost).toHaveBeenCalledTimes(0);
    await expect(api.get("/api/a")).rejects.toMatchObject({ code: "NETWORK" });
    expect(lost).toHaveBeenCalledTimes(1);
    const cut = new ReadableStream({ start: (c) => c.error(new TypeError("cut")) });
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(cut)));
    await expect(api.get("/api/a")).rejects.toMatchObject({ code: "NETWORK" });
    expect(lost).toHaveBeenCalledTimes(2);
    off();
  });
});

describe("PC 등록", () => {
  it("보내기 전에 키를 저장하고, 등록하면 바로 세션까지 있다", async () => {
    const s = stubPublicServer();
    await expect(registerPc({ code: "48271593" })).resolves.toEqual({ already: false, pc: { id: 4, kind: "shared", name: "창구 2번 PC" } });
    expect(s.calls).toEqual(["POST /api/device/challenge", "POST /api/register"]);
    await expect(api.get("/api/me")).resolves.toMatchObject({ state: "pin_required" });
  });

  it("거절되면 저장한 키를 지운다", async () => {
    const s = stubPublicServer();
    await expect(registerPc({ token: "틀림" })).rejects.toMatchObject({ code: "INVITE_INVALID" });
    expect(s.store.has("key")).toBe(false);
  });

  it("이미 등록된 PC면 링크를 쓰지 않는다. 중지된 PC도", async () => {
    const s = await registered();
    s.token = "새 링크";
    await expect(registerPc({ token: "새 링크" })).resolves.toMatchObject({ already: true, pc: { name: "창구 2번 PC" } });
    s.device = "suspended";
    await expect(registerPc({ token: "새 링크" })).resolves.toEqual({ already: true, pc: null });
    expect(s.calls).not.toContain("POST /api/register");
    // 삭제된 PC면 옛 키를 버리고 새로 등록한다
    s.device = "none";
    await expect(registerPc({ token: "새 링크" })).resolves.toMatchObject({ already: false });
  });

  it("등록은 됐는데 답을 잃어버렸으면, 다시 했을 때 그 등록으로 이어진다", async () => {
    const s = stubPublicServer();
    s.loseAnswer = true;
    await expect(registerPc({ token: "TOKEN" })).rejects.toMatchObject({ code: "NETWORK" });
    expect(s.store.has("key")).toBe(true);
    await expect(registerPc({ token: "TOKEN" })).resolves.toMatchObject({ already: false, pc: { name: "창구 2번 PC" } });
    expect(s.calls.filter((c) => c === "POST /api/register")).toHaveLength(1);
  });

  it("키를 저장할 수 없는 브라우저면 링크를 쓰지 않고 알린다", async () => {
    const s = stubPublicServer();
    stubIndexedDb({ broken: true });
    await expect(registerPc({ token: "TOKEN" })).rejects.toMatchObject({ code: "KEY_STORE" });
    expect(s.calls).toEqual([]);
  });
});

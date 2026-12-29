import { afterEach, describe, expect, it, vi } from "vitest";
import { mockFetch } from "../test/fetchMock";
import { api } from "./client";
import { myTurn, setCurrentTurn, Turn } from "./turn";

afterEach(() => {
  setCurrentTurn(null);
  vi.unstubAllGlobals();
});

const soon = () => new Promise((r) => setTimeout(r, 10));

describe("잠그기 전에 보낸 요청", () => {
  it("바꾸는 요청은 다시 보내지 않고, 돌아온 뒤에 결과나 오류를 전한다", async () => {
    const { calls } = mockFetch({
      "POST /api/a": () => ({ body: { ok: true } }),
      "POST /api/b": () => ({ status: 409, body: { error: "STALE", message: "먼저 고쳤어요." } }),
    });
    const turn = new Turn();
    setCurrentTurn(turn);
    const got: string[] = [];
    void api.post("/api/a").then(() => got.push("a"));
    void api.post("/api/b").catch((e: Error) => got.push(e.message));
    turn.pause();
    setCurrentTurn(null);
    await soon();
    expect(got).toEqual([]);
    turn.resume();
    await soon();
    expect(got).toEqual(["a", "먼저 고쳤어요."]);
    expect(calls).toHaveLength(2);
  });

  it("읽기는 그사이 낡았으니 다시 받는다", async () => {
    let n = 0;
    mockFetch({ "GET /api/a": () => ({ body: { n: ++n } }) });
    const turn = new Turn();
    setCurrentTurn(turn);
    const got = api.get<{ n: number }>("/api/a");
    turn.pause();
    await soon();
    turn.resume();
    expect(await got).toEqual({ n: 2 });
  });

  it("직원 고르기와 내 상태는 잠겨 있어도 바로 답을 받는다. 내 PIN 바꾸기와 내 기기는 책상의 요청이다", async () => {
    const paths = ["/api/me", "/api/pin/staff", "/api/me/devices"];
    mockFetch(Object.fromEntries(paths.map((p) => [`GET ${p}`, () => ({ body: {} })])));
    const turn = new Turn();
    setCurrentTurn(turn);
    turn.pause();
    const got: string[] = [];
    for (const p of paths) void api.get(p).then(() => got.push(p));
    await soon();
    expect(got).toEqual(["/api/me", "/api/pin/staff"]);
  });

  it("다음 직원이 쓰는 동안에도 앞 직원의 답은 앞 직원이 돌아올 때까지 기다린다", async () => {
    mockFetch({ "POST /api/a": () => ({ body: {} }) });
    const first = new Turn();
    setCurrentTurn(first);
    const back = myTurn();
    const got: string[] = [];
    void api.post("/api/a").then(() => got.push("앞"));
    void back().then(() => got.push("안 잠김"));
    await Promise.resolve();
    first.pause();
    const read = back().then(() => got.push("파일"));
    const second = new Turn();
    setCurrentTurn(second);
    await api.post("/api/a").then(() => got.push("다음"));
    await soon();
    expect(got).toEqual(["안 잠김", "다음"]);
    first.resume();
    await read;
    await soon();
    expect(got.slice(2).sort()).toEqual(["앞", "파일"]);
  });
});

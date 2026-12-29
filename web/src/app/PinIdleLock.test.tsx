import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveMe } from "../api/me";
import { stubAnimate } from "../test/motion";
import { office } from "../test/office";
import { renderApp } from "../test/render";
import { resetPinLocal } from "./pinLocal";

// 잠기기 30초 전 예고와, 서버가 화면보다 먼저 끝내지 않게 하는 알림. 책임자(5분)로 본다. 모두 가짜 데이터.
const MIN = 60_000;
const SEC = 1_000;
const IDLE = 5 * MIN;
const ACTIVITY = "POST /api/pin/activity";
const LOCK = "POST /api/pin/lock";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
});
afterEach(() => {
  resetPinLocal();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const note = () => document.querySelector("[data-lock-note]");
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const key = (k = "a") => fireEvent.keyDown(document.body, { key: k });
const mouse = (x: number, y: number) => act(() => void window.dispatchEvent(new MouseEvent("pointermove", { screenX: x, screenY: y })));
const otherTab = (session: number) =>
  act(() => {
    window.localStorage.setItem("pos.pin.activity", `${session}:${Date.now()}`);
    window.dispatchEvent(new StorageEvent("storage", { key: "pos.pin.activity" }));
  });

async function open(path = "/", routes: Parameters<typeof office>[0] = {}) {
  const o = office(routes, 3);
  const app = renderApp(path);
  await screen.findByRole("navigation", { name: "메뉴" });
  return { ...o, ...app };
}

describe("잠기기 30초 전 예고", () => {
  it("마지막 30초에만 떠서 1초마다 줄고, 0이 되면 잠긴다", async () => {
    const { count } = await open();
    expect(note()).toBeNull();
    await pass(IDLE - 31 * SEC);
    expect(note()).toBeNull();
    await pass(SEC);
    expect(note()).toHaveTextContent("30초 뒤 잠겨요");
    const seen: string[] = [];
    for (let i = 0; i < 29; i++) {
      await pass(SEC);
      seen.push(note()!.textContent!.replace(/\D/g, ""));
    }
    expect(seen).toEqual(Array.from({ length: 29 }, (_, i) => String(29 - i)));
    expect(count(LOCK)).toBe(0);
    await pass(SEC);
    expect(note()).toBeNull();
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    expect(count(LOCK)).toBe(1);
  });

  it.each([
    ["아무 키", () => key("Shift")],
    ["마우스 움직임", () => (mouse(10, 10), mouse(11, 10))],
    ["누르기", () => fireEvent.pointerDown(document.body)],
    ["손대기", () => fireEvent.touchStart(document.body)],
    ["휠", () => fireEvent.wheel(document.body)],
  ])("%s이면 바로 사라지고 처음부터 다시 센다", async (_, touch) => {
    const { count } = await open();
    await pass(IDLE - 10 * SEC);
    expect(note()).not.toBeNull();
    touch();
    expect(note()).toBeNull();
    await pass(IDLE - 31 * SEC);
    expect(note()).toBeNull();
    await pass(SEC);
    expect(note()).not.toBeNull();
    expect(count(LOCK)).toBe(0);
  });

  it("손대지 않은 움직임(넘어가는 화면 때문에 온 마우스 알림, 스크롤)으로는 사라지지 않는다", async () => {
    await open();
    mouse(400, 300);
    mouse(401, 300);
    await pass(IDLE - 10 * SEC);
    expect(note()).not.toBeNull();
    mouse(401, 300);
    fireEvent.scroll(document.body);
    expect(note()).not.toBeNull();
  });

  it("초점을 가져가지 않고, 사라지게 한 키는 치던 칸에 그대로 들어간다", async () => {
    await open("/customers", { "GET /api/customers?status=%EC%A7%80%EC%9B%90": () => ({ body: { customers: [], total: 0, page: 1, pageSize: 50 } }) });
    const search = await screen.findByRole("searchbox", { name: "고객 찾기" });
    await waitFor(() => expect(search).toHaveFocus());
    await pass(IDLE - 10 * SEC);
    expect(note()).not.toBeNull();
    expect(search).toHaveFocus();
    // 처리한 곳이 없으면(막지 않으면) fireEvent는 true를 돌려준다.
    expect(fireEvent.keyDown(search, { key: "8" })).toBe(true);
    expect(note()).toBeNull();
    expect(search).toHaveFocus();
  });

  it("누를 수 없고, 화면 읽기에는 시작할 때 한 번만 알린다", async () => {
    await open();
    await pass(IDLE - 30 * SEC);
    expect(note()).toHaveAttribute("aria-hidden", "true");
    expect(note()!.className).toContain("pointer-events-none");
    expect(note()!.querySelector("button, a, input, [tabindex]")).toBeNull();
    const spoken = screen.getByText(/^30초 뒤 잠겨요\. 아무 키나/);
    expect(spoken).toHaveAttribute("aria-live", "polite");
    let changes = 0;
    const watch = new MutationObserver((m) => (changes += m.length));
    watch.observe(spoken, { childList: true, characterData: true, subtree: true });
    await pass(10 * SEC);
    expect(note()).toHaveTextContent("20초 뒤 잠겨요");
    expect(changes).toBe(0);
    watch.disconnect();
    key();
    expect(spoken).toBeEmptyDOMElement();
  });

  it("짧은 알림은 예고 아래로 비켜서고, 사라지면 제자리로 온다", async () => {
    await open();
    const room = () => document.documentElement.style.getPropertyValue("--lock-note");
    expect(room()).toBe("");
    await pass(IDLE - 5 * SEC);
    expect(room()).not.toBe("");
    key();
    expect(room()).toBe("");
  });

  it("예고가 사라진 자리에는 읽을 수 없는 그림만 잠깐 남고, 잠김 화면에 앞사람의 것은 남지 않는다", async () => {
    const { restore } = stubAnimate();
    await open();
    await pass(IDLE - 5 * SEC);
    key();
    await act(async () => {});
    expect(document.querySelectorAll("[data-lock-note]:not([data-leaving])")).toHaveLength(0);
    restore();
  });

  it("임시 PIN을 바꾸는 화면에서도 같다", async () => {
    const { pc, count } = office({}, 3);
    pc.me = { ...pc.me, pin: { ...pc.me.pin!, mustChange: true } } as ActiveMe;
    renderApp();
    const field = await screen.findByLabelText("받은 임시 PIN");
    await pass(IDLE - 20 * SEC);
    expect(note()).toHaveTextContent("20초 뒤 잠겨요");
    expect(field).toHaveFocus();
    fireEvent.keyDown(field, { key: "3" });
    expect(note()).toBeNull();
    await pass(IDLE);
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    expect(count(LOCK)).toBe(1);
  });

  it("직원 고르기에는 없다", async () => {
    office({}, null);
    renderApp();
    await screen.findByRole("heading", { name: "누가 쓰나요?" });
    await pass(20 * MIN);
    expect(note()).toBeNull();
  });
});

describe("탭과 잠든 컴퓨터", () => {
  it("다른 탭에서 손대면 이 탭의 예고도 바로 사라진다. 다른 세션의 기록으로는 아니다", async () => {
    const { pc, count } = await open();
    await pass(IDLE - 10 * SEC);
    otherTab(999);
    expect(note()).not.toBeNull();
    otherTab(pc.me.pin!.id);
    expect(note()).toBeNull();
    await pass(IDLE - 31 * SEC);
    expect(count(LOCK)).toBe(0);
    expect(note()).toBeNull();
  });

  it("예고가 떠 있을 때 손대면 다른 탭이 바로 알 수 있게 적는다", async () => {
    const { pc } = await open();
    await pass(IDLE - 10 * SEC);
    key();
    expect(window.localStorage.getItem("pos.pin.activity")).toBe(`${pc.me.pin!.id}:${Date.now()}`);
  });

  it("잠들었다 깨어 이미 시간이 지났으면, 깨운 키로 이어지지 않고 바로 잠긴다", async () => {
    const { count } = await open();
    const seen = vi.fn();
    window.addEventListener("keydown", seen);
    // 잠든 동안에는 타이머가 돌지 않는다.
    vi.setSystemTime(Date.now() + 30 * MIN);
    expect(key("1")).toBe(false);
    window.removeEventListener("keydown", seen);
    expect(seen).not.toHaveBeenCalled();
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    expect(count(LOCK)).toBe(1);
  });

  it("뒤에 있던 탭으로 돌아오면 기다리지 않고 확인한다", async () => {
    const { count } = await open();
    vi.setSystemTime(Date.now() + IDLE - 10 * SEC);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(note()).toHaveTextContent("10초 뒤 잠겨요");
    expect(screen.getByText(/아무 키나 누르거나/)).toHaveTextContent(/^10초 뒤 잠겨요/);
    vi.setSystemTime(Date.now() + 10 * SEC);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(count(LOCK)).toBe(1));
  });

  it("PC의 시계를 뒤로 돌려도 언젠가 잠긴다", async () => {
    const { count } = await open();
    vi.setSystemTime(Date.now() - 60 * MIN);
    await pass(IDLE + SEC);
    await waitFor(() => expect(count(LOCK)).toBe(1));
  });
});

describe("서버에 알리기", () => {
  /** 서버처럼 센다(server/src/pin-session.ts): 앞 활동에서 10초가 안 됐으면 시각을 고치지 않고, 60초를 더 기다려 끝낸다. */
  function server() {
    let last = Date.now();
    let ended = false;
    let down = false;
    return {
      set down(v: boolean) {
        down = v;
      },
      alive: () => !ended && Date.now() - last <= IDLE + 60 * SEC,
      lag: (input: number) => input - last,
      route: () => {
        if (down) return { status: 503, body: { error: "DB_UNAVAILABLE", message: "잠시 뒤 다시 해 주세요." } };
        if (Date.now() - last > IDLE + 60 * SEC) ended = true;
        if (ended) return { status: 401, body: { error: "PIN_REQUIRED", message: "직원을 고르고 PIN을 넣으세요." } };
        if (Date.now() - last > 10 * SEC) last = Date.now();
        return { body: { ok: true } };
      },
    };
  }

  it("마지막 알림 뒤의 입력도 다음 때에 모아 알린다", async () => {
    const { count } = await open();
    // 들어온 것은 서버도 안다. 그 뒤 30초 안의 입력은 모아 둔다.
    key();
    expect(count(ACTIVITY)).toBe(0);
    await pass(30 * SEC);
    expect(count(ACTIVITY)).toBe(1);
    await pass(20 * SEC);
    key();
    expect(count(ACTIVITY)).toBe(1);
    await pass(10 * SEC);
    expect(count(ACTIVITY)).toBe(2);
    // 더 손대지 않으면 더 알리지 않는다.
    await pass(3 * MIN);
    expect(count(ACTIVITY)).toBe(2);
  });

  it("언제 마지막으로 손댔든, 예고의 마지막 순간에 손대면 서버의 세션도 살아 있다", async () => {
    for (const after of [0, 5, 9.9, 15, 29, 29.9, 30, 45]) {
      const s = server();
      const app = await open("/", { [ACTIVITY]: s.route });
      key();
      await pass(after * SEC);
      key();
      const input = Date.now();
      await pass(IDLE - 100);
      expect(note(), `${after}초`).toHaveTextContent("1초 뒤 잠겨요");
      expect(s.lag(input), `${after}초`).toBeLessThanOrEqual(40 * SEC);
      key();
      expect(note()).toBeNull();
      await pass(0);
      expect(s.alive(), `${after}초`).toBe(true);
      await pass(IDLE - MIN);
      expect(s.alive(), `${after}초`).toBe(true);
      app.unmount();
      resetPinLocal();
    }
  });

  it("알리지 못하면 3초 뒤 다시 알린다", async () => {
    const s = server();
    const { count } = await open("/", { [ACTIVITY]: s.route });
    await pass(30 * SEC);
    s.down = true;
    key();
    await pass(0);
    expect(count(ACTIVITY)).toBe(1);
    await pass(3 * SEC);
    expect(count(ACTIVITY)).toBe(2);
    s.down = false;
    await pass(3 * SEC);
    expect(count(ACTIVITY)).toBe(3);
    await pass(MIN);
    expect(count(ACTIVITY)).toBe(3);
  });

  it("알림의 답이 끝내 오지 않으면 10초쯤에서 끊고 다시 알린다", async () => {
    let stuck = true;
    const { count } = await open("/", { [ACTIVITY]: () => (stuck ? new Promise(() => {}) : { body: { ok: true } }) });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "setTimeout", "clearTimeout"] });
    key();
    await pass(0);
    // 시계를 새로 걸었으니 화면이 다시 보게 한다.
    vi.setSystemTime(Date.now() + 40 * SEC);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    key();
    await pass(0);
    expect(count(ACTIVITY)).toBe(1);
    await pass(9 * SEC);
    key();
    expect(count(ACTIVITY)).toBe(1);
    stuck = false;
    await pass(2 * SEC);
    vi.setSystemTime(Date.now() + 4 * SEC);
    key();
    await pass(0);
    expect(count(ACTIVITY)).toBe(2);
  });

  it("세션이 이미 끝났다고 하면 바로 직원 고르기로 간다", async () => {
    const o = office({ [ACTIVITY]: () => ((o.pc.me = o.pc.door()), { status: 401, body: { error: "PIN_REQUIRED", message: "직원을 고르고 PIN을 넣으세요." } }) }, 3);
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    await pass(30 * SEC);
    key();
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
  });

  it("새로 고치기 바로 전의 입력은 새로 고친 뒤에 알린다. 오래전이면 알리지 않는다", async () => {
    const o = office({}, 3);
    window.localStorage.setItem("pos.pin.activity", `${o.pc.me.pin!.id}:${Date.now() - 10 * SEC}`);
    const app = renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    await waitFor(() => expect(o.count(ACTIVITY)).toBe(1));
    app.unmount();
    window.localStorage.setItem("pos.pin.activity", `${o.pc.me.pin!.id}:${Date.now() - 2 * MIN}`);
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    await pass(MIN);
    expect(o.count(ACTIVITY)).toBe(1);
  });
});

it("창이 떠 있어도 예고를 읽어 준다", async () => {
  await open("/me", { "GET /api/me/devices": () => ({ body: { devices: [] } }) });
  fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey: true });
  const dialog = await screen.findByRole("dialog");
  await pass(IDLE - 10 * SEC);
  const spoken = screen.getByText(/초 뒤 잠겨요\. 아무 키나/);
  expect(spoken.closest('[aria-hidden="true"]')).toBeNull();
  expect(within(dialog).queryByText(/뒤 잠겨요/)).not.toBeInTheDocument();
});

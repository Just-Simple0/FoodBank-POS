import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Me, PinStaff } from "../api/me";
import { device, me } from "../test/fixtures";
import { mockFetch } from "../test/fetchMock";
import { stubAnimate } from "../test/motion";
import { renderApp } from "../test/render";
import { resetPinLocal } from "./pinLocal";

// 사무실 PC(공용 계정의 기기)에서 직원 고르기와 PIN. 모두 지어낸 가짜 데이터.
afterEach(() => {
  resetPinLocal();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const MIN = 60_000;
const mainPc = device({ id: 7, name: "office-main" });
const owner = { id: 9, login: "office@example.com", mainPcOnly: false, displayName: "사무실 공용", role: "staff", status: "active", pinSet: false } as const;
const STAFF: PinStaff[] = [
  { id: 2, name: "이사무", role: "staff", locked: false },
  { id: 3, name: "박관리", role: "manager", locked: false },
  { id: 4, name: "최잠김", role: "staff", locked: true },
];
const picked = (over: Partial<Me> = {}): Me =>
  me({
    user: { id: 2, login: null, mainPcOnly: true, displayName: "이사무", role: "staff", status: "active", pinSet: true },
    device: mainPc,
    shared: true,
    pin: { id: 31, mustChange: false, idleMs: 10 * MIN },
    ...over,
  });

const bodies = (calls: { url: string; init: RequestInit | undefined }[], key: string) =>
  calls.filter((c) => `${c.init?.method ?? "GET"} ${c.url}` === key).map((c) => JSON.parse(String(c.init?.body ?? "{}")));

describe("직원 고르기", () => {
  it("직원을 고르고 PIN을 넣으면 그 직원으로 들어가고, 틀리면 남은 횟수를 알려 준다", async () => {
    const u = userEvent.setup();
    const { played, restore } = stubAnimate();
    const shakes = () => played.filter((p) => Array.isArray(p.frames) && p.frames.some((f) => f.transform === "translateX(-9px)"));
    let state: Me = me({ state: "pin_required", user: owner, device: mainPc, shared: true });
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/login": (init) => {
        const { pin } = JSON.parse(String(init?.body));
        if (pin !== "482913") return { status: 401, body: { error: "WRONG_PIN", message: "PIN이 맞지 않아요.", details: { remaining: 3 } } };
        state = picked();
        return { body: { ok: true } };
      },
    });
    renderApp();
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    const list = await screen.findByRole("list", { name: "직원 목록" });
    expect(within(list).getByRole("button", { name: /최잠김/ })).toBeDisabled();
    expect(screen.queryByRole("navigation", { name: "메뉴" })).not.toBeInTheDocument();

    await u.click(within(list).getByRole("button", { name: /이사무/ }));
    expect(screen.getByRole("heading", { name: "이사무님, PIN을 넣으세요" })).toBeInTheDocument();
    const input = screen.getByLabelText("PIN");
    expect(input).toHaveFocus();
    await u.type(input, "12a34567");
    expect(input).toHaveValue("123456");
    await u.click(screen.getByRole("button", { name: "들어가기" }));
    expect(await screen.findByText("PIN이 맞지 않아요. 3번 더 틀리면 잠겨요.")).toBeInTheDocument();
    expect(input).toHaveValue("");
    // 틀리면 칸이 한 번 흔들리고, 커서는 그대로 있어 바로 다시 칠 수 있다.
    expect(shakes()).toHaveLength(1);
    expect(shakes()[0]!.el).toContainElement(input);
    expect(input).toHaveFocus();

    await u.type(input, "482913{Enter}");
    const nav = await screen.findByRole("navigation", { name: "메뉴" });
    expect(nav).toBeInTheDocument();
    expect(bodies(calls, "POST /api/pin/login")).toEqual([
      { userId: 2, pin: "123456" },
      { userId: 2, pin: "482913" },
    ]);
    expect(shakes()).toHaveLength(1);
    restore();
  });

  it("키보드만으로: 첫 카드에 커서가 있고, Enter로 고르고 Esc로 그 카드에 돌아온다", async () => {
    const u = userEvent.setup();
    mockFetch({
      "GET /api/me": () => ({ body: me({ state: "pin_required", user: owner, device: mainPc, shared: true }) }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
    });
    renderApp();
    const list = await screen.findByRole("list", { name: "직원 목록" });
    expect(within(list).getByRole("button", { name: /이사무/ })).toHaveFocus();
    expect(screen.getByRole("complementary", { name: "접속 정보" })).toHaveTextContent("사무실 공용 office@example.com");
    await u.keyboard("{Tab}{Enter}");
    expect(screen.getByRole("heading", { name: "박관리님, PIN을 넣으세요" })).toBeInTheDocument();
    await u.keyboard("1234{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("PIN은 숫자 6자리예요.");
    expect(screen.getByLabelText("PIN")).toHaveFocus();
    await u.keyboard("{Escape}");
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /박관리/ })).toHaveFocus();
  });

  it("여러 번 틀려 잠기면 알리고, 고른 직원 표시도 잠김으로 바뀐다", async () => {
    const u = userEvent.setup();
    let locked = false;
    mockFetch({
      "GET /api/me": () => ({ body: me({ state: "pin_required", user: owner, device: mainPc, shared: true }) }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF.map((s) => (s.id === 2 ? { ...s, locked } : s)) } }),
      "POST /api/pin/login": () => {
        locked = true;
        return { status: 423, body: { error: "PIN_LOCKED", message: "PIN을 여러 번 틀려 잠겼어요. 책임자에게 풀어 달라고 하세요." } };
      },
    });
    renderApp();
    await u.click(await screen.findByRole("button", { name: /이사무/ }));
    await u.keyboard("111112{Enter}");
    expect(await screen.findByText("PIN을 여러 번 틀려 잠겼어요. 책임자에게 풀어 달라고 하세요.")).toBeInTheDocument();
    expect(await screen.findByText("잠김")).toBeInTheDocument();
  });

  it("직원 목록을 못 불러오면 다시 불러올 수 있다", async () => {
    const u = userEvent.setup();
    let down = true;
    mockFetch({
      "GET /api/me": () => ({ body: me({ state: "pin_required", user: owner, device: mainPc, shared: true }) }),
      "GET /api/pin/staff": () => (down ? { status: 503, body: { error: "DB_UNAVAILABLE", message: "잠시 뒤 다시 해 주세요." } } : { body: { staff: STAFF } }),
    });
    renderApp();
    expect(await screen.findByRole("button", { name: "다시 불러오기" })).toHaveFocus();
    down = false;
    await u.keyboard("{Enter}");
    expect(await screen.findByRole("list", { name: "직원 목록" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: /이사무/ })).toHaveFocus());
  });

  it("잠근 뒤 같은 직원이 들어오면 보던 화면으로, 다른 직원이면 오늘 화면으로 간다", async () => {
    const u = userEvent.setup();
    let state = picked();
    let session = 31;
    mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/lock": () => {
        state = me({ state: "pin_required", user: owner, device: mainPc, shared: true });
        return { body: { ok: true } };
      },
      "POST /api/pin/login": (init) => {
        const id = JSON.parse(String(init?.body)).userId as number;
        const s = STAFF.find((x) => x.id === id)!;
        state = picked({ user: { id, login: null, mainPcOnly: true, displayName: s.name, role: s.role, status: "active", pinSet: true }, pin: { id: ++session, mustChange: false, idleMs: 10 * MIN } });
        return { body: { ok: true } };
      },
    });
    const { router } = renderApp("/products");
    const lockAndEnter = async (name: RegExp) => {
      await screen.findByRole("navigation", { name: "메뉴" });
      await u.click(screen.getByRole("button", { name: "잠금" }));
      await u.click(await screen.findByRole("button", { name }));
      await u.type(screen.getByLabelText("PIN"), "482913{Enter}");
      await screen.findByRole("navigation", { name: "메뉴" });
    };
    await lockAndEnter(/이사무/);
    expect(router.state.location.pathname).toBe("/products");
    await lockAndEnter(/박관리/);
    expect(router.state.location.pathname).toBe("/");
  });

  it("들어가는 중에는 다른 직원을 고를 수 없다", async () => {
    const u = userEvent.setup();
    let state: Me = me({ state: "pin_required", user: owner, device: mainPc, shared: true });
    let answer: (() => void) | null = null;
    mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/login": () =>
        new Promise((resolve) => {
          answer = () => {
            state = picked();
            resolve({ body: { ok: true } });
          };
        }),
    });
    renderApp();
    const list = await screen.findByRole("list", { name: "직원 목록" });
    await u.click(within(list).getByRole("button", { name: /이사무/ }));
    await u.type(screen.getByLabelText("PIN"), "482913{Enter}");
    await waitFor(() => expect(answer).not.toBeNull());
    expect(screen.getByRole("button", { name: "다른 직원 고르기" })).toBeDisabled();
    expect(screen.getByRole("heading", { name: "이사무님, PIN을 넣으세요" })).toBeInTheDocument();
    act(() => answer!());
    expect(await screen.findByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
  });

  it("PIN을 받은 직원이 없으면 책임자가 할 일을 알려 준다", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: me({ state: "pin_required", user: owner, device: mainPc, shared: true }) }),
      "GET /api/pin/staff": () => ({ body: { staff: [] } }),
    });
    renderApp();
    expect(await screen.findByText(/아직 PIN을 받은 직원이 없어요/)).toBeInTheDocument();
    expect(screen.getByText(/책임자가 자기 계정으로 들어온 기기에서 관리 → 사용자 관리로 가서/)).toBeInTheDocument();
    expect(screen.getByText(/여러 직원이 함께 쓰는 사무실 PC예요/)).toBeInTheDocument();
  });
});

describe("임시 PIN 바꾸기", () => {
  it("임시 PIN으로 들어오면 자기 PIN을 정하기 전에는 다른 화면이 열리지 않는다", async () => {
    const u = userEvent.setup();
    let state = picked({ pin: { id: 31, mustChange: true, idleMs: 10 * MIN } });
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: state }),
      "POST /api/me/pin": () => {
        state = picked();
        return { body: { ok: true } };
      },
    });
    renderApp();
    expect(await screen.findByRole("heading", { name: "이사무님, 내 PIN을 정하세요" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "메뉴" })).not.toBeInTheDocument();

    await u.type(screen.getByLabelText("받은 임시 PIN"), "333333");
    await u.type(screen.getByLabelText("새 PIN"), "123456");
    await u.type(screen.getByLabelText("새 PIN 한 번 더"), "123456");
    await u.click(screen.getByRole("button", { name: "PIN 바꾸기" }));
    expect(screen.getByText("123456처럼 이어지는 숫자는 쓸 수 없어요.")).toBeInTheDocument();
    expect(screen.getByLabelText("새 PIN")).toHaveFocus();

    await u.clear(screen.getByLabelText("새 PIN"));
    await u.type(screen.getByLabelText("새 PIN"), "482913");
    await u.click(screen.getByRole("button", { name: "PIN 바꾸기" }));
    expect(screen.getByText("새 PIN이 서로 달라요. 다시 넣어 주세요.")).toBeInTheDocument();

    await u.clear(screen.getByLabelText("새 PIN 한 번 더"));
    await u.type(screen.getByLabelText("새 PIN 한 번 더"), "482913");
    await u.click(screen.getByRole("button", { name: "PIN 바꾸기" }));
    expect(await screen.findByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
    expect(bodies(calls, "POST /api/me/pin")).toEqual([{ current: "333333", next: "482913" }]);
  });
});

describe("임시 PIN이 틀렸을 때", () => {
  it("칸 아래에 남은 횟수를 적고 그 칸만 비운다. 처음 커서는 임시 PIN 칸", async () => {
    const u = userEvent.setup();
    mockFetch({
      "GET /api/me": () => ({ body: picked({ pin: { id: 31, mustChange: true, idleMs: 10 * MIN } }) }),
      "POST /api/me/pin": () => ({ status: 401, body: { error: "WRONG_PIN", message: "x", details: { remaining: 4 } } }),
    });
    renderApp();
    const current = await screen.findByLabelText("받은 임시 PIN");
    expect(current).toHaveFocus();
    await u.keyboard("333333{Tab}482913{Tab}482913{Enter}");
    expect(await screen.findByText("지금 PIN이 맞지 않아요. 4번 더 틀리면 잠겨요.")).toBeInTheDocument();
    expect(current).toHaveFocus();
    expect(current).toHaveValue("");
    expect(screen.getByLabelText("새 PIN")).toHaveValue("482913");
  });
});

describe("잠금", () => {
  it("잠금을 누르면 세션을 끝내고 직원 고르기로 돌아간다", async () => {
    const u = userEvent.setup();
    let state = picked();
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/lock": () => {
        state = me({ state: "pin_required", user: owner, device: mainPc, shared: true });
        return { body: { ok: true } };
      },
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    await u.click(screen.getAllByRole("button", { name: "잠금" })[0]!);
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    expect(calls.filter((c) => c.url === "/api/pin/lock")).toHaveLength(1);
  });

  it("잠금 요청이 실패해도 화면을 바로 가리고, 서버가 세션을 아직 열어 두었다고 해도 가린 채로 둔다", async () => {
    const u = userEvent.setup();
    let state = picked();
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/lock": () => ({ status: 503, body: { error: "DB_UNAVAILABLE", message: "잠시 뒤 다시 해 주세요." } }),
      "POST /api/pin/login": () => {
        state = picked({ pin: { id: 32, mustChange: false, idleMs: 10 * MIN } });
        return { body: { ok: true } };
      },
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    await u.click(screen.getAllByRole("button", { name: "잠금" })[0]!);
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/me").length).toBeGreaterThan(1));
    expect(screen.queryByRole("navigation", { name: "메뉴" })).not.toBeInTheDocument();

    // 새로 고쳐도(다시 그려도) 같은 세션이면 가린 채로
    cleanup();
    renderApp();
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "메뉴" })).not.toBeInTheDocument();

    // 다시 들어가면 새 세션이라 풀린다
    await u.click(within(await screen.findByRole("list", { name: "직원 목록" })).getByRole("button", { name: /이사무/ }));
    await u.type(screen.getByLabelText("PIN"), "482913{Enter}");
    expect(await screen.findByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
  });

  it("임시 PIN 화면에서 잠금이 실패해도 직원 고르기로 가린다", async () => {
    const u = userEvent.setup();
    mockFetch({
      "GET /api/me": () => ({ body: picked({ pin: { id: 31, mustChange: true, idleMs: 10 * MIN } }) }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/lock": () => ({ status: 503, body: { error: "DB_UNAVAILABLE", message: "잠시 뒤 다시 해 주세요." } }),
    });
    renderApp();
    await u.click(await screen.findByRole("button", { name: "잠금(다른 직원 고르기)" }));
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
  });

  it("다른 탭에서 잠그면 이 탭도 가린다", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: picked() }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    act(() => {
      window.localStorage.setItem("pos.pin.locked", JSON.stringify(["31"]));
      window.dispatchEvent(new StorageEvent("storage", { key: "pos.pin.locked" }));
    });
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
  });

  it("다른 세션의 잠금이 저장소 값을 덮어써도, 이 탭에서 잠근 세션은 계속 가린다", async () => {
    const u = userEvent.setup();
    mockFetch({
      "GET /api/me": () => ({ body: picked() }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/lock": () => ({ status: 503, body: { error: "DB_UNAVAILABLE", message: "잠시 뒤 다시 해 주세요." } }),
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    await u.click(screen.getAllByRole("button", { name: "잠금" })[0]!);
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem("pos.pin.locked")!)).toEqual(["31"]);
    act(() => {
      window.localStorage.setItem("pos.pin.locked", JSON.stringify(["40"]));
      window.dispatchEvent(new StorageEvent("storage", { key: "pos.pin.locked" }));
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "메뉴" })).not.toBeInTheDocument();
  });

  it("다른 탭의 잠금을 한 번 보면, 저장소 기록이 정리돼도 새 세션이 생길 때까지 가린다", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: picked() }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    act(() => {
      window.localStorage.setItem("pos.pin.locked", JSON.stringify(["31"]));
      window.dispatchEvent(new StorageEvent("storage", { key: "pos.pin.locked" }));
    });
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    act(() => {
      window.localStorage.setItem("pos.pin.locked", JSON.stringify(["50", "51"]));
      window.dispatchEvent(new StorageEvent("storage", { key: "pos.pin.locked" }));
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "메뉴" })).not.toBeInTheDocument();
  });

  it("앞 직원의 잠금 요청이 끝나기 전에는 다음 직원이 들어가지 않는다", async () => {
    const u = userEvent.setup();
    let state = picked();
    let finishLock: (() => void) | null = null;
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/lock": () =>
        new Promise((resolve) => {
          finishLock = () => {
            state = me({ state: "pin_required", user: owner, device: mainPc, shared: true });
            resolve({ body: { ok: true } });
          };
        }),
      "POST /api/pin/login": () => {
        state = picked({ user: { id: 3, login: null, mainPcOnly: true, displayName: "박관리", role: "manager", status: "active", pinSet: true }, pin: { id: 32, mustChange: false, idleMs: 5 * MIN } });
        return { body: { ok: true } };
      },
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    await u.click(screen.getAllByRole("button", { name: "잠금" })[0]!);
    // 화면은 바로 가린다
    const list = await screen.findByRole("list", { name: "직원 목록" });
    await u.click(within(list).getByRole("button", { name: /박관리/ }));
    expect(screen.getByText("앞 화면을 잠그는 중이에요. 끝나면 들어가요.")).toBeInTheDocument();
    await u.type(screen.getByLabelText("PIN"), "482913{Enter}");
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.filter((c) => c.url === "/api/pin/login")).toHaveLength(0);

    act(() => finishLock!());
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/pin/login")).toHaveLength(1));
    const order = calls.filter((c) => c.url.startsWith("/api/pin/l")).map((c) => c.url);
    expect(order).toEqual(["/api/pin/lock", "/api/pin/login"]);
  });

  it("개인 기기에는 잠금 버튼이 없다", async () => {
    mockFetch({ "GET /api/me": () => ({ body: me() }) });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    expect(screen.queryByRole("button", { name: "잠금" })).not.toBeInTheDocument();
  });

  it("정해진 시간 동안 손대지 않으면 저절로 잠기고, 만지면 서버에 알린다", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    let state = picked({ pin: { id: 31, mustChange: false, idleMs: 5 * MIN } });
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/activity": () => ({ body: { ok: true } }),
      "POST /api/pin/lock": () => {
        state = me({ state: "pin_required", user: owner, device: mainPc, shared: true });
        return { body: { ok: true } };
      },
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });

    act(() => vi.advanceTimersByTime(4 * MIN));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/pin/activity")).toHaveLength(1));
    act(() => vi.advanceTimersByTime(4 * MIN));
    expect(calls.filter((c) => c.url === "/api/pin/lock")).toHaveLength(0);

    act(() => vi.advanceTimersByTime(MIN + 10_000));
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    expect(calls.filter((c) => c.url === "/api/pin/lock")).toHaveLength(1);
  });

  it("새로 고쳐도 마지막으로 손댄 때부터 센다", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    window.localStorage.setItem("pos.pin.activity", `31:${Date.now() - 4 * MIN}`);
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: picked({ pin: { id: 31, mustChange: false, idleMs: 5 * MIN } }) }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/lock": () => ({ body: { ok: true } }),
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    act(() => vi.advanceTimersByTime(MIN + 10_000));
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/pin/lock")).toHaveLength(1));
  });

  it("다른 탭에서 쓰는 중이면 이 탭은 혼자 잠그지 않는다", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: picked({ pin: { id: 31, mustChange: false, idleMs: 5 * MIN } }) }),
      "POST /api/pin/lock": () => ({ body: { ok: true } }),
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    // 다른 탭이 4분마다 손댄 시각을 남긴다(이 탭에는 입력이 없음)
    for (let i = 0; i < 3; i++) {
      act(() => vi.advanceTimersByTime(4 * MIN));
      window.localStorage.setItem("pos.pin.activity", `31:${Date.now()}`);
    }
    act(() => vi.advanceTimersByTime(4 * MIN));
    expect(calls.filter((c) => c.url === "/api/pin/lock")).toHaveLength(0);
    expect(screen.getByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
    // 다른 세션의 기록은 세지 않는다
    window.localStorage.setItem("pos.pin.activity", `99:${Date.now()}`);
    act(() => vi.advanceTimersByTime(MIN + 10_000));
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/pin/lock")).toHaveLength(1));
  });
});

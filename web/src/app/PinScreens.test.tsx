import { act, cleanup, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActiveMe, Me, PinStaff } from "../api/me";
import { beforePin, me, thisPc } from "../test/fixtures";
import { mockFetch } from "../test/fetchMock";
import { stubAnimate } from "../test/motion";
import { renderApp } from "../test/render";
import { resetPinLocal } from "./pinLocal";
import { releaseLocks } from "../test/locks";

// 직원 고르기와 PIN. 모두 지어낸 가짜 데이터.
afterEach(() => {
  resetPinLocal();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const MIN = 60_000;
const mainPc = thisPc({ id: 7, kind: "main", name: "메인 PC" });
const STAFF: PinStaff[] = [
  { id: 2, name: "이사무", role: "staff", locked: false },
  { id: 3, name: "박관리", role: "manager", locked: false },
  { id: 4, name: "최잠김", role: "staff", locked: true },
];
const picked = (over: Partial<ActiveMe> = {}): ActiveMe =>
  me({
    user: { id: 2, displayName: "이사무", role: "staff", status: "active" },
    device: mainPc,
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
    let state: Me = beforePin(mainPc);
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/login": (init) => {
        const { pin } = JSON.parse(String(init?.body));
        if (pin !== "482913") return { status: 401, body: { error: "WRONG_PIN", message: "PIN이 맞지 않아요.", details: { remaining: 3 } } };
        state = picked();
        return { body: { ok: true, sessionId: state.pin!.id } };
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
      "GET /api/me": () => ({ body: beforePin(mainPc) }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
    });
    renderApp();
    const list = await screen.findByRole("list", { name: "직원 목록" });
    expect(within(list).getByRole("button", { name: /이사무/ })).toHaveFocus();
    expect(screen.getByRole("complementary", { name: "접속 정보" })).toHaveTextContent("이 PC메인 PC여러 직원이 함께 쓰는 PC예요.");
    await u.keyboard("{Tab}{Enter}");
    expect(screen.getByRole("heading", { name: "박관리님, PIN을 넣으세요" })).toBeInTheDocument();
    await u.keyboard("1234{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("PIN은 숫자 6자리예요.");
    expect(screen.getByLabelText("PIN")).toHaveFocus();
    await u.keyboard("{Escape}");
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /박관리/ })).toHaveFocus();
  });

  it("여러 번 틀려 잠기면 알리고, 돌아가면 그 직원은 고를 수 없다", async () => {
    const u = userEvent.setup();
    let locked = false;
    mockFetch({
      "GET /api/me": () => ({ body: beforePin(mainPc) }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF.map((s) => (s.id === 2 ? { ...s, locked } : s)) } }),
      "POST /api/pin/login": () => {
        locked = true;
        return { status: 423, body: { error: "PIN_LOCKED", message: "PIN을 여러 번 틀려 이 PC에서 잠겼어요. 책임자에게 풀어 달라고 하세요." } };
      },
    });
    renderApp();
    await u.click(await screen.findByRole("button", { name: /이사무/ }));
    await u.keyboard("111112{Enter}");
    expect(await screen.findByText("PIN을 여러 번 틀려 이 PC에서 잠겼어요. 책임자에게 풀어 달라고 하세요.")).toBeInTheDocument();
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("button", { name: /이사무/ })).toBeDisabled());
  });

  it("직원 목록을 못 불러오면 다시 불러올 수 있다", async () => {
    const u = userEvent.setup();
    let down = true;
    mockFetch({
      "GET /api/me": () => ({ body: beforePin(mainPc) }),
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
    let state: Me = picked();
    let session = 31;
    mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/lock": () => {
        state = beforePin(mainPc);
        return { body: { ok: true } };
      },
      "POST /api/pin/login": (init) => {
        const id = JSON.parse(String(init?.body)).userId as number;
        const s = STAFF.find((x) => x.id === id)!;
        state = picked({ user: { id, displayName: s.name, role: s.role, status: "active" }, pin: { id: ++session, mustChange: false, idleMs: 10 * MIN } });
        return { body: { ok: true, sessionId: state.pin!.id } };
      },
    });
    const { router, desks } = renderApp("/products");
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
    // 새 직원의 화면은 따로 생긴다(app/desk.test.tsx).
    expect(desks.at(-1)!.router.state.location.pathname).toBe("/");
  });

  it("들어가는 중에는 다른 직원을 고를 수 없다", async () => {
    const u = userEvent.setup();
    let state: Me = beforePin(mainPc);
    let answer: (() => void) | null = null;
    mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/login": () =>
        new Promise((resolve) => {
          answer = () => {
            state = picked();
            resolve({ body: { ok: true, sessionId: state.pin!.id } });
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
      "GET /api/me": () => ({ body: beforePin(mainPc) }),
      "GET /api/pin/staff": () => ({ body: { staff: [] } }),
    });
    renderApp();
    expect(await screen.findByText(/아직 PIN을 받은 직원이 없어요/)).toBeInTheDocument();
  });
});

describe("잠긴 줄 모르고 바코드를 찍으면", () => {
  const SCAN_NOTE = "바코드는 들어온 뒤에 찍어 주세요.";
  const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
  function open() {
    let state: Me = beforePin(mainPc);
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/login": (init) => {
        if (JSON.parse(String(init?.body)).pin !== "482913") return { status: 401, body: { error: "WRONG_PIN", message: "x", details: { remaining: 4 } } };
        state = picked();
        return { body: { ok: true, sessionId: state.pin!.id } };
      },
    });
    renderApp();
    return () => bodies(calls, "POST /api/pin/login");
  }

  it("직원 고르기에서는 뒤따라온 Enter로 첫 직원이 골라지지 않는다. 사람이 누른 Enter는 그대로 된다", async () => {
    const u = userEvent.setup({ delay: null });
    open();
    await waitFor(() => expect(screen.getByRole("button", { name: /이사무/ })).toHaveFocus());
    await u.keyboard("2000000000015{Enter}");
    await u.keyboard("2000000000022{Enter}");
    expect(screen.getByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    await wait(150);
    await u.keyboard("{Enter}");
    expect(screen.getByRole("heading", { name: "이사무님, PIN을 넣으세요" })).toBeInTheDocument();
    expect(screen.queryByText(SCAN_NOTE)).not.toBeInTheDocument();
  });

  it("PIN 칸에서는 몰아 들어온 숫자를 받지 않고 보내지도 않으며, 그때만 한 줄로 알린다", async () => {
    const u = userEvent.setup({ delay: null });
    const logins = open();
    await u.click(await screen.findByRole("button", { name: /이사무/ }));
    const input = screen.getByLabelText("PIN");
    expect(screen.queryByText(SCAN_NOTE)).not.toBeInTheDocument();
    for (let i = 0; i < 6; i++) {
      await u.keyboard("2000000000015{Enter}");
      expect(input).toHaveValue("");
      await wait(110);
    }
    expect(logins()).toEqual([]);
    expect(screen.getByRole("status")).toHaveTextContent(SCAN_NOTE);
    expect(screen.queryByText("PIN은 숫자 6자리예요.")).not.toBeInTheDocument();
    // 이어서 제 PIN을 치면 들어간다.
    await u.keyboard("482913{Enter}");
    expect(await screen.findByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
    expect(logins()).toHaveLength(1);
  });

  it("다른 단추에 초점이 있어도 바코드의 Enter로 눌리지 않는다", async () => {
    const u = userEvent.setup({ delay: null });
    open();
    await u.click(await screen.findByRole("button", { name: /이사무/ }));
    act(() => screen.getByRole("button", { name: /다른 직원 고르기/ }).focus());
    await u.keyboard("2000000000015{Enter}");
    expect(screen.getByRole("heading", { name: "이사무님, PIN을 넣으세요" })).toBeInTheDocument();
  });

  it("사람이 빨리 친 PIN, 숫자만 이어 치다 고친 것, 붙여넣은 PIN은 그대로 된다", async () => {
    const u = userEvent.setup({ delay: null });
    const logins = open();
    await u.click(await screen.findByRole("button", { name: /이사무/ }));
    const input = screen.getByLabelText("PIN");
    for (const n of "11111") {
      await u.keyboard(n);
      await wait(50);
    }
    expect(input).toHaveValue("11111");
    await u.clear(input);
    await u.click(input);
    await u.paste("482913");
    await u.keyboard("{Enter}");
    expect(await screen.findByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
    expect(logins()).toEqual([{ userId: 2, pin: "482913" }]);
    expect(screen.queryByText(SCAN_NOTE)).not.toBeInTheDocument();
  });
});

describe("6자리를 넣으면 저절로 들어가기(#102)", () => {
  const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
  /** 저절로 보내기를 기다리고도 남는 시간. */
  const SETTLED = 600;
  const NOTE = "바코드는 들어온 뒤에 찍어 주세요.";
  type Reply = { status?: number; body: unknown };
  /** 이사무의 PIN 칸을 연다. reply가 없으면 482913만 맞고, 틀릴 때마다 남은 횟수가 준다. */
  async function open(reply: (n: number) => Reply | Promise<Reply> | null = () => null) {
    const u = userEvent.setup({ delay: null });
    let state: Me = beforePin(mainPc);
    let left = 5;
    const sent: string[] = [];
    mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/login": async (init) => {
        const { pin } = JSON.parse(String(init?.body));
        sent.push(pin);
        const r = await reply(sent.length);
        if (r) return r;
        if (pin !== "482913") return { status: 401, body: { error: "WRONG_PIN", message: "x", details: { remaining: --left } } };
        state = picked();
        return { body: { ok: true, sessionId: state.pin!.id } };
      },
    });
    renderApp();
    await u.click(await screen.findByRole("button", { name: /이사무/ }));
    const input = screen.getByLabelText<HTMLInputElement>("PIN");
    expect(input).toHaveFocus();
    return { u, input, sent };
  }
  const inside = () => screen.findByRole("navigation", { name: "메뉴" });
  /** 자리마다의 칸. */
  const boxes = (input: HTMLElement) => [...input.parentElement!.querySelectorAll("[aria-hidden] > span")];
  const red = (input: HTMLElement) => boxes(input).some((b) => b.className.includes("bg-redbg2"));

  it("마지막 숫자를 넣으면 Enter 없이 들어간다. 단추는 그대로 있다", async () => {
    const { u, sent } = await open();
    await u.keyboard("48291");
    await wait(SETTLED);
    expect(sent).toEqual([]);
    expect(screen.getByRole("button", { name: "들어가기" })).toBeEnabled();
    await u.keyboard("3");
    expect(sent).toEqual([]);
    expect(await inside()).toBeInTheDocument();
    expect(sent).toEqual(["482913"]);
  });

  it("마지막 숫자 바로 뒤에 Enter를 누르면 기다리지 않고 한 번만 보낸다", async () => {
    const { u, input, sent } = await open();
    await u.keyboard("111112{Enter}");
    expect(await screen.findByText("PIN이 맞지 않아요. 4번 더 틀리면 잠겨요.")).toBeInTheDocument();
    await wait(SETTLED);
    expect(sent).toEqual(["111112"]);
    expect(input).toHaveFocus();
  });

  it("저절로 보낸 뒤 손에 익은 Enter를 눌러도 또 보내거나 남은 횟수 안내를 가리지 않는다", async () => {
    const { u, sent } = await open();
    await u.keyboard("111112");
    const left = await screen.findByText("PIN이 맞지 않아요. 4번 더 틀리면 잠겨요.");
    await u.keyboard("{Enter}");
    expect(left).toBeInTheDocument();
    expect(sent).toEqual(["111112"]);
    // 다시 넣기 시작하면 Enter가 도로 듣는다.
    await wait(50);
    await u.keyboard("482913{Enter}");
    expect(await inside()).toBeInTheDocument();
    expect(sent).toEqual(["111112", "482913"]);
  });

  it("보내는 동안 누른 것은 PIN에 섞이지 않고, 들어간 화면의 단추도 누르지 않는다", async () => {
    let answer!: () => void;
    const gate = new Promise<void>((r) => (answer = r));
    const { u, input, sent } = await open((n) => (n === 1 ? gate.then(() => ({ status: 401, body: { error: "WRONG_PIN", message: "x", details: { remaining: 4 } } })) : null));
    await u.keyboard("111112");
    await waitFor(() => expect(sent).toHaveLength(1));
    await u.keyboard("{Backspace}7{Enter}");
    expect(input).toHaveValue("111112");
    await act(async () => answer());
    await waitFor(() => expect(input).toHaveValue(""));
    await wait(SETTLED);
    expect(sent).toEqual(["111112"]);

    const clicked = vi.fn();
    await u.keyboard("482913");
    await inside();
    const button = document.body.appendChild(document.createElement("button"));
    button.onclick = clicked;
    button.focus();
    await u.keyboard("{Enter}");
    expect(clicked).not.toHaveBeenCalled();
    // 글쇠를 하나라도 누르면 새로 하는 일이다.
    await u.keyboard("{Shift}{Enter}");
    expect(clicked).toHaveBeenCalledTimes(1);
    button.remove();
  });

  it("답이 늦게 와도, 막 들어간 화면의 단추를 습관으로 누른 Enter가 누르지 않는다", async () => {
    const { u } = await open(() => new Promise((r) => setTimeout(() => r(null as never), 1100)));
    await u.keyboard("482913");
    await screen.findByRole("navigation", { name: "메뉴" }, { timeout: 3000 });
    const button = document.body.appendChild(document.createElement("button"));
    const clicked = vi.fn();
    button.onclick = clicked;
    button.focus();
    await u.keyboard("{Enter}");
    expect(clicked).not.toHaveBeenCalled();
    button.remove();
  });

  it.each([
    [1, 0],
    [20, 0],
    [40, 0],
    [20, 300],
  ])("바코드는(글자 사이 %dms, 화면이 %dms 버벅여도) 보내지 않는다. 치던 PIN이 있어도, 이어 찍어도 같다", async (gap, stall) => {
    const { u, input, sent } = await open();
    await u.keyboard("12");
    // 바쁜 자동 검사 PC에서도 글자 사이가 똑같게, 시각을 정해 준다.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // 소수 시각이면 40ms씩 더한 사이가 40.00…1이 되어 바코드로 보는 한계(BURST_MS)를 넘을 때가 있다.
    let at = Math.ceil(performance.now()) + 60;
    const key = (k: string) => {
      const e = createEvent.keyDown(input, { key: k });
      Object.defineProperty(e, "timeStamp", { value: at });
      const go = fireEvent(input, e);
      if (go && /\d/.test(k) && input.value.length < 6) fireEvent.change(input, { target: { value: input.value + k } });
      if (go && k === "Enter") fireEvent.submit(input.form!);
      // 버벅이면 다음 글자를 늦게 처리할 뿐, 누른 때(timeStamp)는 그대로다.
      act(() => vi.advanceTimersByTime(gap + (input.value.length === 6 ? stall : 0)));
      at += gap;
    };
    for (let i = 0; i < 2; i++) {
      [..."2000000000015", "Enter"].forEach(key);
      act(() => vi.advanceTimersByTime(1000));
      at += 1000;
      expect(input).toHaveValue("");
    }
    vi.useRealTimers();
    await wait(20);
    expect(sent).toEqual([]);
    expect(screen.getByRole("status")).toHaveTextContent(NOTE);
  });

  it("숫자가 하나 더 이어 오면 저절로 보내지 않는다. Enter로는 보낸다", async () => {
    const { u, sent } = await open();
    await u.keyboard("4829137");
    await wait(SETTLED);
    expect(sent).toEqual([]);
    await u.keyboard("{Enter}");
    expect(await inside()).toBeInTheDocument();
    expect(sent).toEqual(["482913"]);
  });

  it("누르고 있어 채워진 숫자는 저절로 보내지 않는다. 비우고 다시 치면 보낸다", async () => {
    const { u, input, sent } = await open();
    fireEvent.keyDown(input, { key: "1" });
    for (let n = 1; n <= 6; n++) {
      if (n > 1) fireEvent.keyDown(input, { key: "1", repeat: true });
      fireEvent.change(input, { target: { value: "1".repeat(n) } });
    }
    await wait(SETTLED);
    expect(sent).toEqual([]);
    await u.clear(input);
    await u.keyboard("482913");
    expect(await inside()).toBeInTheDocument();
    expect(sent).toEqual(["482913"]);
  });

  it("붙여 넣은 PIN, 숫자 키패드, 글쇠 이름이 오지 않는 화면 키보드와 한글 입력 상태에서도 같다", async () => {
    const { u, input, sent } = await open();
    const wrong = (n: number) => screen.findByText(`PIN이 맞지 않아요. ${n}번 더 틀리면 잠겨요.`);
    await u.paste("111112");
    await wrong(4);
    // 숫자 키패드
    for (const [i, d] of [..."222223"].entries()) {
      fireEvent.keyDown(input, { key: d, code: `Numpad${d}` });
      fireEvent.change(input, { target: { value: "222223".slice(0, i + 1) } });
    }
    await wrong(3);
    // 태블릿 화면 키보드(Unidentified), 한글 입력 상태(Process)
    for (const [left, key, pin] of [[2, "Unidentified", "333334"], [1, "Process", "444445"]] as const) {
      for (let i = 1; i <= 6; i++) {
        fireEvent.keyDown(input, { key, keyCode: 229 });
        fireEvent.change(input, { target: { value: pin.slice(0, i) } });
      }
      await wrong(left);
    }
    expect(sent).toEqual(["111112", "222223", "333334", "444445"]);
  });

  it("연결이 끊겨 들어가지 못했으면 저절로 되풀이하지 않는다", async () => {
    let down = true;
    const { u, input, sent } = await open(() => {
      if (down) throw new TypeError("끊김");
      return null;
    });
    await u.keyboard("482913");
    await waitFor(() => expect(screen.getByRole("alert")).not.toBeEmptyDOMElement());
    expect(input).toHaveValue("");
    down = false;
    await wait(SETTLED * 2);
    expect(sent).toHaveLength(1);
  });

  it("틀리면 칸이 빨갛고, 다시 넣기 시작하면 칸만 돌아온다. 남은 횟수는 다음 결과까지 읽을 수 있다", async () => {
    const { u, input } = await open();
    await u.keyboard("111112");
    const alert = screen.getByRole("alert");
    await waitFor(() => expect(alert).toHaveTextContent("4번 더 틀리면 잠겨요."));
    expect(red(input)).toBe(true);
    expect(input).toHaveAttribute("aria-invalid", "true");
    await wait(50);
    await u.keyboard("2");
    expect(red(input)).toBe(false);
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(alert).toHaveTextContent("4번 더 틀리면 잠겨요.");
    expect(input).toHaveAccessibleDescription(/4번 더 틀리면 잠겨요/);
    await u.keyboard("22223");
    await waitFor(() => expect(alert).toHaveTextContent("3번 더 틀리면 잠겨요."));
    expect(red(input)).toBe(true);
  });

  it("보내려고 기다리는 사이 Esc로 돌아가면 보내지 않는다", async () => {
    const { u, sent } = await open();
    await u.keyboard("482913{Escape}");
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    await wait(SETTLED);
    expect(sent).toEqual([]);
  });
});

describe("들어가다 막혔을 때", () => {
  it("PIN은 맞았는데 이어서 내 상태를 못 받으면 알리고, 다시 누르면 들어간다", async () => {
    const u = userEvent.setup();
    let state: Me = beforePin(mainPc);
    let down = false;
    let session = 30;
    mockFetch({
      "GET /api/me": () => (down ? { status: 503, body: { error: "DB_UNAVAILABLE", message: "잠시 뒤 다시 해 주세요." } } : { body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/login": () => {
        state = picked({ pin: { id: ++session, mustChange: false, idleMs: 10 * MIN } });
        return { body: { ok: true, sessionId: state.pin!.id } };
      },
    });
    renderApp();
    await u.click(await screen.findByRole("button", { name: /이사무/ }));
    down = true;
    await u.keyboard("482913{Enter}");
    expect(await screen.findByText("들어가지 못했어요. 다시 눌러 주세요.")).toBeInTheDocument();
    expect(screen.getByLabelText("PIN")).toHaveValue("482913");
    down = false;
    // PIN이 칸에 남아 있어도 저절로 되풀이해 보내지 않는다(#102).
    await act(() => new Promise<void>((r) => setTimeout(r, 250)));
    expect(session).toBe(31);
    await u.click(screen.getByRole("button", { name: "들어가기" }));
    expect(await screen.findByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
  });

  it("책임자가 혼자일 때 PIN을 잊었으면 할 일은 메인 PC의 책임자 PIN 화면에만 적는다", async () => {
    const u = userEvent.setup();
    const alone = /책임자가 혼자면/;
    mockFetch({ "GET /api/me": () => ({ body: beforePin(mainPc) }), "GET /api/pin/staff": () => ({ body: { staff: STAFF } }) });
    renderApp();
    await u.click(await screen.findByRole("button", { name: /이사무/ }));
    expect(screen.queryByText(alone)).not.toBeInTheDocument();
    await u.keyboard("{Escape}");
    await u.click(await screen.findByRole("button", { name: /박관리/ }));
    expect(screen.getByText(alone)).toHaveTextContent("책임자가 혼자면 이 PC의 관리자 권한 PowerShell에서 pos reset-pin으로 임시 PIN을 만드세요.");
    cleanup();
    mockFetch({ "GET /api/me": () => ({ body: beforePin(thisPc({ id: 9, kind: "shared", name: "창구 1번 PC" })) }), "GET /api/pin/staff": () => ({ body: { staff: STAFF } }) });
    renderApp();
    await u.click(await screen.findByRole("button", { name: /박관리/ }));
    expect(screen.queryByText(alone)).not.toBeInTheDocument();
  });
});

describe("책임자만 쓰는 PC", () => {
  const own = beforePin({ id: 8, kind: "managers", name: "박관리 노트북" });
  const boss = (locked = false): PinStaff[] => [{ id: 3, name: "박관리", role: "manager", locked }];

  it("고른 책임자가 한 사람뿐이면 고르기 없이 바로 PIN 칸이고, 다른 직원 고르기도 없다", async () => {
    const u = userEvent.setup();
    let state: Me = own;
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: boss() } }),
      "POST /api/pin/login": () => {
        state = picked({ user: { id: 3, displayName: "박관리", role: "manager", status: "active" }, device: own.device });
        return { body: { ok: true, sessionId: state.pin!.id } };
      },
    });
    renderApp();
    expect(await screen.findByRole("heading", { name: "박관리님, PIN을 넣으세요" })).toBeInTheDocument();
    expect(screen.getByLabelText("PIN")).toHaveFocus();
    expect(screen.getByRole("complementary", { name: "접속 정보" })).toHaveTextContent("박관리 노트북박관리님만 쓰는 PC예요.");
    expect(screen.queryByRole("button", { name: /다른 직원/ })).not.toBeInTheDocument();
    await u.keyboard("{Escape}482913{Enter}");
    expect(await screen.findByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
    expect(bodies(calls, "POST /api/pin/login")).toEqual([{ userId: 3, pin: "482913" }]);
  });

  it("한 사람뿐인 책임자의 PIN이 잠겼거나 아직 없으면 그렇게 알린다", async () => {
    let staff = boss(true);
    mockFetch({ "GET /api/me": () => ({ body: own }), "GET /api/pin/staff": () => ({ body: { staff } }) });
    renderApp();
    expect(await screen.findByText("PIN을 여러 번 틀려 이 PC에서 잠겼어요. 다른 책임자에게 풀어 달라고 하세요.")).toBeInTheDocument();
    cleanup();
    staff = [];
    renderApp();
    expect(await screen.findByText("아직 PIN이 없어요")).toBeInTheDocument();
  });

  it("PIN을 넣는 사이 쓸 책임자가 바뀌면 칸을 비우고, 앞사람 것으로 보낸 결과를 새 칸에 보이지 않는다", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"], shouldAdvanceTime: true });
    try {
      const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const lee: PinStaff = { id: 5, name: "정관리", role: "manager", locked: false };
      const choi: PinStaff = { id: 6, name: "최관리", role: "manager", locked: false };
      let staff = [lee];
      let state: Me = own;
      const waiting: ((r: { status: number; body: unknown }) => void)[] = [];
      const { calls } = mockFetch({
        "GET /api/me": () => ({ body: state }),
        "POST /api/pin/lock": () => ((state = own), { body: { ok: true } }),
        "GET /api/pin/staff": () => ({ body: { staff } }),
        "POST /api/pin/login": () => new Promise<{ status: number; body: unknown }>((r) => waiting.push(r)),
      });
      const turnTo = async (s: PinStaff) => {
        staff = [s];
        act(() => void vi.advanceTimersByTime(60_100));
        expect(await screen.findByRole("heading", { name: `${s.name}님, PIN을 넣으세요` })).toBeInTheDocument();
        expect(screen.getByLabelText("PIN")).toHaveValue("");
        expect(screen.getByLabelText("PIN")).toHaveFocus();
      };
      renderApp();
      await screen.findByRole("heading", { name: "정관리님, PIN을 넣으세요" });
      await u.keyboard("1");
      expect(screen.getByLabelText("PIN")).toHaveValue("1");
      await turnTo(choi);
      await turnTo(lee);
      await u.keyboard("111111{Enter}");
      await waitFor(() => expect(waiting).toHaveLength(1));
      await turnTo(choi);
      await u.keyboard("2222");
      await act(async () => waiting[0]!({ status: 401, body: { error: "WRONG_PIN", message: "x", details: { remaining: 3 } } }));
      expect(screen.getByLabelText("PIN")).toHaveValue("2222");
      expect(screen.queryByText(/맞지 않아요/)).toBeNull();
      await u.keyboard("22{Enter}");
      await waitFor(() => expect(waiting).toHaveLength(2));
      // 앞사람의 로그인이 늦게 되면: 그 화면을 열지 않고 닫은 뒤에, 지금 사람의 것을 보낸다.
      await turnTo(lee);
      await u.keyboard("333333{Enter}");
      await act(() => new Promise((r) => setTimeout(r, 30)));
      expect(waiting).toHaveLength(2);
      state = { ...me({ user: { id: 6, displayName: "최관리", role: "manager", status: "active" } }), device: own.device } as Me;
      await act(async () => waiting[1]!({ status: 200, body: { ok: true, sessionId: 41 } }));
      await waitFor(() => expect(waiting).toHaveLength(3));
      expect(screen.getByRole("heading", { name: "정관리님, PIN을 넣으세요" })).toBeInTheDocument();
      const order = calls.map((c) => c.url).filter((x) => x === "/api/pin/login" || x === "/api/pin/lock");
      expect(order).toEqual(["/api/pin/login", "/api/pin/login", "/api/pin/lock", "/api/pin/login"]);
      // 닫는 것은 방금 늦게 열린 그 세션이다.
      expect(bodies(calls, "POST /api/pin/lock")).toEqual([{ sessionId: 41 }]);
      expect(bodies(calls, "POST /api/pin/login")).toEqual([
        { userId: 5, pin: "111111" },
        { userId: 6, pin: "222222" },
        { userId: 5, pin: "333333" },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("늦게 열린 앞사람의 세션", () => {
    const lee: PinStaff = { id: 5, name: "정관리", role: "manager", locked: false };
    const choi: PinStaff = { id: 6, name: "최관리", role: "manager", locked: false };
    const inside = (id: number, s: PinStaff): Me => ({ ...me({ user: { id: s.id, displayName: s.name, role: "manager", status: "active" } }), device: own.device, pin: { id, mustChange: false, idleMs: 5 * MIN } }) as Me;
    const nav = () => screen.queryByRole("navigation", { name: "메뉴" });
    type Answer = { status: number; body: unknown };

    /** 정관리의 PIN을 보내 둔 채 쓸 사람이 최관리로 바뀐 화면. */
    async function overtaken(lock: () => Answer | Promise<Answer>) {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"], shouldAdvanceTime: true });
      const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const at = { staff: [lee], me: own as Me, down: false };
      const waiting: ((r: Answer | Promise<Answer>) => void)[] = [];
      const routes = () => ({
        "GET /api/me": () => (at.down ? { status: 503, body: { error: "BUSY", message: "x" } } : { body: at.me }),
        "GET /api/pin/staff": () => ({ body: { staff: at.staff } }),
        "POST /api/pin/lock": lock,
        "POST /api/pin/login": () => new Promise<Answer>((r) => waiting.push(r)),
      });
      const { calls } = mockFetch(routes());
      renderApp();
      await screen.findByRole("heading", { name: "정관리님, PIN을 넣으세요" });
      await u.keyboard("111111{Enter}");
      await waitFor(() => expect(waiting).toHaveLength(1));
      const minute = () => act(async () => void (await vi.advanceTimersByTimeAsync(60_100)));
      at.staff = [choi];
      await minute();
      await screen.findByRole("heading", { name: "최관리님, PIN을 넣으세요" });
      return { u, at, calls, minute, answer: (r: Answer | Promise<Answer>) => act(async () => waiting.at(-1)!(r)), waiting };
    }
    /** 새로 고침: 화면과 메모리는 사라지고 브라우저 저장소만 남는다. */
    const reload = async () => {
      cleanup();
      const kept = [window.localStorage, window.sessionStorage].map((from) => ({ from, items: Object.entries(from) as [string, string][] }));
      resetPinLocal();
      releaseLocks();
      for (const { from, items } of kept) for (const [k, v] of items) from.setItem(k, v);
      renderApp();
      await screen.findByRole("heading", { name: "최관리님, PIN을 넣으세요" });
    };
    const shut = async (minute: () => Promise<void>) => {
      await minute();
      expect(nav()).toBeNull();
      expect(screen.getByRole("heading", { name: "최관리님, PIN을 넣으세요" })).toBeInTheDocument();
    };

    it("답이 오기 전에 서버가 세션이 있다고 해도 열지 않는다", async () => {
      const { at, answer, minute, u, waiting } = await overtaken(() => ({ status: 200, body: { ok: true } }));
      at.me = inside(41, lee);
      await shut(minute);
      await answer({ status: 200, body: { ok: true, sessionId: 41 } });
      await shut(minute);
      // 지금 사람의 것은 들어간다.
      await u.keyboard("222222{Enter}");
      await waitFor(() => expect(waiting).toHaveLength(2));
      at.me = inside(42, choi);
      await answer({ status: 200, body: { ok: true, sessionId: 42 } });
      await waitFor(() => expect(nav()).not.toBeNull());
    });

    it("닫는 중이거나 닫지 못했어도 열지 않는다. 새로 고쳐도 같다", async () => {
      let fail = (_: Error) => {};
      const { at, answer, minute } = await overtaken(() => new Promise<Answer>((_, no) => (fail = no)));
      at.me = inside(41, lee);
      await answer({ status: 200, body: { ok: true, sessionId: 41 } });
      await shut(minute);
      await act(async () => fail(new TypeError("Failed to fetch")));
      await shut(minute);
      await reload();
      await shut(minute);
    });

    it("로그인을 보내 둔 채 새로 고쳐도 그 세션을 닫았다는 답을 받을 때까지 열지 않는다", async () => {
      let up = false;
      const { at, minute } = await overtaken(() => {
        if (up) at.me = own;
        return up ? { status: 200, body: { ok: true } } : { status: 503, body: { error: "BUSY", message: "x" } };
      });
      const unsure = () => window.localStorage.getItem("pos.pin.unsure");
      expect(unsure()).toBe("1");
      at.me = inside(41, lee);
      await reload();
      await shut(minute);
      expect(unsure()).toBe("1");
      up = true;
      await reload();
      await waitFor(() => expect(unsure()).toBeNull());
      await shut(minute);
    });

    it("닫았다고 해도 내 상태를 새로 받지 못했으면 문을 놓아주지 않는다", async () => {
      const { at, answer, minute } = await overtaken(() => ({ status: 200, body: { ok: true } }));
      at.me = inside(41, lee);
      await shut(minute);
      at.down = true;
      await answer(Promise.reject(new TypeError("Failed to fetch")));
      await shut(minute);
      expect(window.localStorage.getItem("pos.pin.unsure")).toBe("1");
    });

    it("서버가 알려 준 세션이 방금 연 것이 아니면 열지 않는다", async () => {
      const { at, answer, u, waiting, minute } = await overtaken(() => ({ status: 200, body: { ok: true } }));
      await answer({ status: 401, body: { error: "WRONG_PIN", message: "x", details: { remaining: 3 } } });
      await u.keyboard("222222{Enter}");
      await waitFor(() => expect(waiting).toHaveLength(2));
      at.me = inside(43, lee);
      await answer({ status: 200, body: { ok: true, sessionId: 42 } });
      expect(await screen.findByText("들어가지 못했어요. 다시 눌러 주세요.")).toBeInTheDocument();
      await shut(minute);
    });

    it("로그인의 답을 받지 못했으면 세션을 닫을 때까지, 새로 고쳐도 열지 않는다", async () => {
      let ok = false;
      const { at, answer, minute, calls } = await overtaken(() => {
        if (!ok) throw new TypeError("Failed to fetch");
        at.me = own;
        return { status: 200, body: { ok: true } };
      });
      at.me = inside(41, lee);
      await answer(Promise.reject(new TypeError("Failed to fetch")));
      await shut(minute);
      const locks = () => calls.filter((c) => c.url === "/api/pin/lock").length;
      expect(locks()).toBe(1);
      ok = true;
      await reload();
      await waitFor(() => expect(window.localStorage.getItem("pos.pin.unsure")).toBeNull());
      expect(locks()).toBeGreaterThan(1);
      await shut(minute);
    });
  });

  /** 이 브라우저에서 쓸 수 없게 만든다. 되돌리는 함수를 준다. */
  const BROKEN = {
    "탭끼리 차례를 세울 수 없는": () => {
      vi.stubGlobal("navigator", Object.create(navigator, { locks: { value: undefined } }));
      return () => {};
    },
    "저장소에 적을 수 없는": () => {
      const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("막힘", "QuotaExceededError");
      });
      return () => spy.mockRestore();
    },
    "저장소에 닿을 수 없는": () => {
      const spy = vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
        throw new DOMException("막힘", "SecurityError");
      });
      return () => spy.mockRestore();
    },
  };
  describe.each(Object.entries(BROKEN))("%s 브라우저", (_what, breakIt) => {
    const opened = { ...me({ user: { id: 5, displayName: "정관리", role: "manager", status: "active" } }), device: own.device, pin: { id: 52, mustChange: false, idleMs: 5 * MIN } } as Me;

    it.each([
      ["열린 세션이 없으면", own],
      ["세션이 이미 열려 있어도", opened],
    ])("%s 안쪽을 열거나 로그인을 보내지 않고 알린다", async (_when, state) => {
      localStorage.setItem("pos.pin.unsure", "1");
      const mend = breakIt();
      try {
        const { calls } = mockFetch({
          "GET /api/me": () => ({ body: state }),
          "GET /api/pin/staff": () => ({ body: { staff: [{ id: 5, name: "정관리", role: "manager", locked: false }] } }),
        });
        renderApp();
        expect(await screen.findByRole("heading", { name: "이 브라우저로는 들어갈 수 없어요" })).toBeInTheDocument();
        expect(screen.queryByRole("navigation", { name: "메뉴" })).toBeNull();
        expect(screen.queryByLabelText("PIN")).toBeNull();
        expect(screen.queryByRole("button", { name: /정관리/ })).toBeNull();
        expect(calls.map((c) => c.url).filter((x) => !["/api/me", "/api/pin/staff"].includes(x))).toEqual([]);
      } finally {
        mend();
      }
      // 확인하지 못한 세션이 있다는 표시는 그대로 둔다.
      expect(localStorage.getItem("pos.pin.unsure")).toBe("1");
    });

    it("쓰던 화면은 그대로 두고, 표시가 없어도 새로 열 때는 막는다", async () => {
      mockFetch({
        "GET /api/me": () => ({ body: opened }),
        "GET /api/pin/staff": () => ({ body: { staff: [] } }),
      });
      renderApp();
      expect(await screen.findByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
      const mend = breakIt();
      try {
        act(() => void window.dispatchEvent(new StorageEvent("storage", { key: null })));
        expect(screen.getByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
        cleanup();
        renderApp();
        expect(await screen.findByRole("heading", { name: "이 브라우저로는 들어갈 수 없어요" })).toBeInTheDocument();
      } finally {
        mend();
      }
    });
  });

  it("PIN을 넣는 사이 쓸 책임자가 바뀌면 칸을 비우고, 앞사람 것으로 보낸 결과를 새 칸에 보이지 않는다", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"], shouldAdvanceTime: true });
    try {
      const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const lee: PinStaff = { id: 5, name: "정관리", role: "manager", locked: false };
      const choi: PinStaff = { id: 6, name: "최관리", role: "manager", locked: false };
      let staff = [lee];
      let state: Me = own;
      const waiting: ((r: { status: number; body: unknown }) => void)[] = [];
      const { calls } = mockFetch({
        "GET /api/me": () => ({ body: state }),
        "POST /api/pin/lock": () => ((state = own), { body: { ok: true } }),
        "GET /api/pin/staff": () => ({ body: { staff } }),
        "POST /api/pin/login": () => new Promise<{ status: number; body: unknown }>((r) => waiting.push(r)),
      });
      const turnTo = async (s: PinStaff) => {
        staff = [s];
        act(() => void vi.advanceTimersByTime(60_100));
        expect(await screen.findByRole("heading", { name: `${s.name}님, PIN을 넣으세요` })).toBeInTheDocument();
        expect(screen.getByLabelText("PIN")).toHaveValue("");
        expect(screen.getByLabelText("PIN")).toHaveFocus();
      };
      renderApp();
      await screen.findByRole("heading", { name: "정관리님, PIN을 넣으세요" });
      await u.keyboard("1");
      expect(screen.getByLabelText("PIN")).toHaveValue("1");
      await turnTo(choi);
      await turnTo(lee);
      await u.keyboard("111111{Enter}");
      await waitFor(() => expect(waiting).toHaveLength(1));
      await turnTo(choi);
      await u.keyboard("2222");
      await act(async () => waiting[0]!({ status: 401, body: { error: "WRONG_PIN", message: "x", details: { remaining: 3 } } }));
      expect(screen.getByLabelText("PIN")).toHaveValue("2222");
      expect(screen.queryByText(/맞지 않아요/)).toBeNull();
      await u.keyboard("22{Enter}");
      await waitFor(() => expect(waiting).toHaveLength(2));
      // 앞사람의 로그인이 늦게 되면: 그 화면을 열지 않고 닫은 뒤에, 지금 사람의 것을 보낸다.
      await turnTo(lee);
      await u.keyboard("333333{Enter}");
      await act(() => new Promise((r) => setTimeout(r, 30)));
      expect(waiting).toHaveLength(2);
      state = { ...me({ user: { id: 6, displayName: "최관리", role: "manager", status: "active" } }), device: own.device } as Me;
      await act(async () => waiting[1]!({ status: 200, body: { ok: true, sessionId: 41 } }));
      await waitFor(() => expect(waiting).toHaveLength(3));
      expect(screen.getByRole("heading", { name: "정관리님, PIN을 넣으세요" })).toBeInTheDocument();
      const order = calls.map((c) => c.url).filter((x) => x === "/api/pin/login" || x === "/api/pin/lock");
      expect(order).toEqual(["/api/pin/login", "/api/pin/login", "/api/pin/lock", "/api/pin/login"]);
      expect(bodies(calls, "POST /api/pin/login")).toEqual([
        { userId: 5, pin: "111111" },
        { userId: 6, pin: "222222" },
        { userId: 5, pin: "333333" },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("늦게 열린 앞사람의 세션", () => {
    const lee: PinStaff = { id: 5, name: "정관리", role: "manager", locked: false };
    const choi: PinStaff = { id: 6, name: "최관리", role: "manager", locked: false };
    const inside = (id: number, s: PinStaff): Me => ({ ...me({ user: { id: s.id, displayName: s.name, role: "manager", status: "active" } }), device: own.device, pin: { id, mustChange: false, idleMs: 5 * MIN } }) as Me;
    const nav = () => screen.queryByRole("navigation", { name: "메뉴" });
    type Answer = { status: number; body: unknown };

    /** 정관리의 PIN을 보내 둔 채 쓸 사람이 최관리로 바뀐 화면. */
    async function overtaken(lock: () => Answer | Promise<Answer>) {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"], shouldAdvanceTime: true });
      const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const at = { staff: [lee], me: own as Me, down: false };
      const waiting: ((r: Answer | Promise<Answer>) => void)[] = [];
      const routes = () => ({
        "GET /api/me": () => (at.down ? { status: 503, body: { error: "BUSY", message: "x" } } : { body: at.me }),
        "GET /api/pin/staff": () => ({ body: { staff: at.staff } }),
        "POST /api/pin/lock": lock,
        "POST /api/pin/login": () => new Promise<Answer>((r) => waiting.push(r)),
      });
      const { calls } = mockFetch(routes());
      renderApp();
      await screen.findByRole("heading", { name: "정관리님, PIN을 넣으세요" });
      await u.keyboard("111111{Enter}");
      await waitFor(() => expect(waiting).toHaveLength(1));
      const minute = () => act(async () => void (await vi.advanceTimersByTimeAsync(60_100)));
      at.staff = [choi];
      await minute();
      await screen.findByRole("heading", { name: "최관리님, PIN을 넣으세요" });
      return { u, at, calls, minute, answer: (r: Answer | Promise<Answer>) => act(async () => waiting.at(-1)!(r)), waiting };
    }
    /** 새로 고침: 화면과 메모리는 사라지고 브라우저 저장소만 남는다. */
    const reload = async () => {
      cleanup();
      const kept = [window.localStorage, window.sessionStorage].map((from) => ({ from, items: Object.entries(from) as [string, string][] }));
      resetPinLocal();
      releaseLocks();
      for (const { from, items } of kept) for (const [k, v] of items) from.setItem(k, v);
      renderApp();
      await screen.findByRole("heading", { name: "최관리님, PIN을 넣으세요" });
    };
    const shut = async (minute: () => Promise<void>) => {
      await minute();
      expect(nav()).toBeNull();
      expect(screen.getByRole("heading", { name: "최관리님, PIN을 넣으세요" })).toBeInTheDocument();
    };

    it("답이 오기 전에 서버가 세션이 있다고 해도 열지 않는다", async () => {
      const { at, answer, minute, u, waiting } = await overtaken(() => ({ status: 200, body: { ok: true } }));
      at.me = inside(41, lee);
      await shut(minute);
      await answer({ status: 200, body: { ok: true, sessionId: 41 } });
      await shut(minute);
      // 지금 사람의 것은 들어간다.
      await u.keyboard("222222{Enter}");
      await waitFor(() => expect(waiting).toHaveLength(2));
      at.me = inside(42, choi);
      await answer({ status: 200, body: { ok: true, sessionId: 42 } });
      await waitFor(() => expect(nav()).not.toBeNull());
    });

    it("닫는 중이거나 닫지 못했어도 열지 않는다. 새로 고쳐도 같다", async () => {
      let fail = (_: Error) => {};
      const { at, answer, minute } = await overtaken(() => new Promise<Answer>((_, no) => (fail = no)));
      at.me = inside(41, lee);
      await answer({ status: 200, body: { ok: true, sessionId: 41 } });
      await shut(minute);
      await act(async () => fail(new TypeError("Failed to fetch")));
      await shut(minute);
      await reload();
      await shut(minute);
    });

    it("로그인을 보내 둔 채 새로 고쳐도 그 세션을 닫았다는 답을 받을 때까지 열지 않는다", async () => {
      let up = false;
      const { at, minute } = await overtaken(() => {
        if (up) at.me = own;
        return up ? { status: 200, body: { ok: true } } : { status: 503, body: { error: "BUSY", message: "x" } };
      });
      const unsure = () => window.localStorage.getItem("pos.pin.unsure");
      expect(unsure()).toBe("1");
      at.me = inside(41, lee);
      await reload();
      await shut(minute);
      expect(unsure()).toBe("1");
      up = true;
      await reload();
      await waitFor(() => expect(unsure()).toBeNull());
      await shut(minute);
    });

    it("닫았다고 해도 내 상태를 새로 받지 못했으면 문을 놓아주지 않는다", async () => {
      const { at, answer, minute } = await overtaken(() => ({ status: 200, body: { ok: true } }));
      at.me = inside(41, lee);
      await shut(minute);
      at.down = true;
      await answer(Promise.reject(new TypeError("Failed to fetch")));
      await shut(minute);
      expect(window.localStorage.getItem("pos.pin.unsure")).toBe("1");
    });

    it("서버가 알려 준 세션이 방금 연 것이 아니면 열지 않는다", async () => {
      const { at, answer, u, waiting, minute } = await overtaken(() => ({ status: 200, body: { ok: true } }));
      await answer({ status: 401, body: { error: "WRONG_PIN", message: "x", details: { remaining: 3 } } });
      await u.keyboard("222222{Enter}");
      await waitFor(() => expect(waiting).toHaveLength(2));
      at.me = inside(43, lee);
      await answer({ status: 200, body: { ok: true, sessionId: 42 } });
      expect(await screen.findByText("들어가지 못했어요. 다시 눌러 주세요.")).toBeInTheDocument();
      await shut(minute);
    });

    it("로그인의 답을 받지 못했으면 세션을 닫을 때까지, 새로 고쳐도 열지 않는다", async () => {
      let ok = false;
      const { at, answer, minute, calls } = await overtaken(() => {
        if (!ok) throw new TypeError("Failed to fetch");
        at.me = own;
        return { status: 200, body: { ok: true } };
      });
      at.me = inside(41, lee);
      await answer(Promise.reject(new TypeError("Failed to fetch")));
      await shut(minute);
      const locks = () => calls.filter((c) => c.url === "/api/pin/lock").length;
      expect(locks()).toBe(1);
      ok = true;
      await reload();
      await waitFor(() => expect(window.localStorage.getItem("pos.pin.unsure")).toBeNull());
      expect(locks()).toBeGreaterThan(1);
      await shut(minute);
    });
  });

  it.each(["탭끼리 차례를 세울 수 없는", "저장소를 쓸 수 없는"])("%s 브라우저면 들어가지 않고 알린다", async (what) => {
    localStorage.setItem("pos.pin.unsure", "1");
    if (what.startsWith("탭끼리")) vi.stubGlobal("navigator", Object.create(navigator, { locks: { value: undefined } }));
    const full = what.startsWith("저장소")
      ? vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
          throw new DOMException("막힘", "QuotaExceededError");
        })
      : null;
    try {
      const { calls } = mockFetch({
        "GET /api/me": () => ({ body: own }),
        "GET /api/pin/staff": () => ({ body: { staff: [{ id: 5, name: "정관리", role: "manager", locked: false }] } }),
      });
      renderApp();
      expect(await screen.findByRole("heading", { name: "이 브라우저로는 들어갈 수 없어요" })).toBeInTheDocument();
      expect(screen.queryByLabelText("PIN")).toBeNull();
      expect(screen.queryByRole("button", { name: /정관리/ })).toBeNull();
      expect(calls.filter((c) => c.url.startsWith("/api/pin/") && c.url !== "/api/pin/staff")).toEqual([]);
      // 확인하지 못한 세션이 있다는 표시는 그대로 둔다.
      expect(localStorage.getItem("pos.pin.unsure")).toBe("1");
    } finally {
      full?.mockRestore();
    }
  });

  it("PIN을 넣는 사이 저장소에 적지 못하게 됐으면 로그인을 보내지 않는다", async () => {
    const u = userEvent.setup();
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: own }),
      "GET /api/pin/staff": () => ({ body: { staff: [{ id: 5, name: "정관리", role: "manager", locked: false }] } }),
    });
    renderApp();
    await u.type(await screen.findByLabelText("PIN"), "482913");
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("막힘", "QuotaExceededError");
    });
    try {
      await u.keyboard("{Enter}");
      expect(await screen.findByRole("heading", { name: "이 브라우저로는 들어갈 수 없어요" })).toBeInTheDocument();
      expect(calls.map((c) => c.url).filter((x) => x.startsWith("/api/pin/") && x !== "/api/pin/staff")).toEqual([]);
    } finally {
      full.mockRestore();
    }
  });

  it("다른 탭이 들어가는 중이면 그 표시를 지우거나 끼어들지 않고, 끝난 뒤 차례로 한다", async () => {
    const u = userEvent.setup();
    const lee: PinStaff = { id: 5, name: "정관리", role: "manager", locked: false };
    const UNSURE = "pos.pin.unsure";
    const otherTab = () => {
      let end = () => {};
      void navigator.locks.request("pos.pin.turn", () => new Promise<void>((r) => (end = r)));
      localStorage.setItem(UNSURE, "1");
      return (sure: boolean) => {
        if (sure) localStorage.removeItem(UNSURE);
        end();
      };
    };
    let state: Me = own;
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: [lee] } }),
      "POST /api/pin/lock": () => ((state = own), { body: { ok: true } }),
      "POST /api/pin/login": () => {
        state = { ...me({ user: { id: 5, displayName: "정관리", role: "manager", status: "active" } }), device: own.device, pin: { id: 52, mustChange: false, idleMs: 5 * MIN } } as Me;
        return { body: { ok: true, sessionId: 52 } };
      },
    });
    const sent = () => calls.map((c) => c.url).filter((x) => x === "/api/pin/login" || x === "/api/pin/lock");
    const pause = () => act(() => new Promise((r) => setTimeout(r, 50)));

    // 다른 탭이 보내 둔 동안 연 탭: 닫지도 지우지도 않는다. 확인이 끝났으면 할 일이 없다.
    const first = otherTab();
    renderApp();
    await screen.findByRole("heading", { name: "정관리님, PIN을 넣으세요" });
    await pause();
    expect(sent()).toEqual([]);
    expect(localStorage.getItem(UNSURE)).toBe("1");
    await act(async () => first(true));
    await pause();
    expect(sent()).toEqual([]);
    cleanup();

    // 확인하지 못한 채 닫힌 탭의 것은 치운다.
    const second = otherTab();
    renderApp();
    await screen.findByRole("heading", { name: "정관리님, PIN을 넣으세요" });
    await act(async () => second(false));
    await waitFor(() => expect(localStorage.getItem(UNSURE)).toBeNull());
    expect(sent()).toEqual(["/api/pin/lock"]);

    // 이 탭에서 넣어도 다른 탭의 것이 끝난 뒤에 보낸다.
    const third = otherTab();
    await u.type(screen.getByLabelText("PIN"), "482913{Enter}");
    await pause();
    expect(sent()).toEqual(["/api/pin/lock"]);
    await act(async () => third(true));
    expect(await screen.findByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
    expect(sent()).toEqual(["/api/pin/lock", "/api/pin/login"]);
    expect(localStorage.getItem(UNSURE)).toBeNull();
  });

  it("여럿이면 그 사람들만 고르고, 고르는 사이 이름이 바뀌면 따라가며 삭제되면 고르기로 돌아간다", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"], shouldAdvanceTime: true });
    try {
      const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const lee: PinStaff = { id: 5, name: "정관리", role: "manager", locked: false };
      const choi: PinStaff = { id: 6, name: "최관리", role: "manager", locked: false };
      let staff = [...boss(), lee, choi];
      mockFetch({ "GET /api/me": () => ({ body: own }), "GET /api/pin/staff": () => ({ body: { staff } }) });
      renderApp();
      expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
      expect(screen.getByRole("complementary", { name: "접속 정보" })).toHaveTextContent("고른 책임자만 쓰는 PC예요.");
      await u.click(screen.getByRole("button", { name: /정관리/ }));
      expect(screen.getByRole("button", { name: /다른 직원 고르기/ })).toBeInTheDocument();
      staff = [...boss(), { ...lee, name: "정관리 (팀장)" }, choi];
      act(() => void vi.advanceTimersByTime(60_100));
      expect(await screen.findByRole("heading", { name: "정관리 (팀장)님, PIN을 넣으세요" })).toBeInTheDocument();
      staff = [...boss(), choi];
      act(() => void vi.advanceTimersByTime(60_100));
      expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
      expect(screen.queryByText(/정관리/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("임시 PIN 바꾸기", () => {
  it("임시 PIN으로 들어오면 자기 PIN을 정하기 전에는 다른 화면이 열리지 않는다", async () => {
    const u = userEvent.setup();
    let state: Me = picked({ pin: { id: 31, mustChange: true, idleMs: 10 * MIN } });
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
    let state: Me = picked();
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/lock": () => {
        state = beforePin(mainPc);
        return { body: { ok: true } };
      },
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    await u.click(screen.getAllByRole("button", { name: "잠금" })[0]!);
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    // 누른 때의 세션만 잠근다. 늦게 닿아도 다음 직원의 세션은 끝나지 않는다.
    expect(bodies(calls, "POST /api/pin/lock")).toEqual([{ sessionId: 31 }]);
  });

  it("잠금 요청이 실패해도 화면을 바로 가리고, 서버가 세션을 아직 열어 두었다고 해도 가린 채로 둔다", async () => {
    const u = userEvent.setup();
    let state: Me = picked();
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/lock": () => ({ status: 503, body: { error: "DB_UNAVAILABLE", message: "잠시 뒤 다시 해 주세요." } }),
      "POST /api/pin/login": () => {
        state = picked({ pin: { id: 32, mustChange: false, idleMs: 10 * MIN } });
        return { body: { ok: true, sessionId: state.pin!.id } };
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
    let state: Me = picked();
    let finishLock: (() => void) | null = null;
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/lock": () =>
        new Promise((resolve) => {
          finishLock = () => {
            state = beforePin(mainPc);
            resolve({ body: { ok: true } });
          };
        }),
      "POST /api/pin/login": () => {
        state = picked({ user: { id: 3, displayName: "박관리", role: "manager", status: "active" }, pin: { id: 32, mustChange: false, idleMs: 5 * MIN } });
        return { body: { ok: true, sessionId: state.pin!.id } };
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

  it("잠금 요청의 답이 끝내 오지 않아도 10초쯤 뒤에는 다음 직원이 들어온다", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    let state: Me = picked();
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/lock": () => new Promise(() => {}),
      "POST /api/pin/login": () => {
        state = picked({ user: { id: 3, displayName: "박관리", role: "manager", status: "active" }, pin: { id: 32, mustChange: false, idleMs: 5 * MIN } });
        return { body: { ok: true, sessionId: state.pin!.id } };
      },
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    await u.click(screen.getAllByRole("button", { name: "잠금" })[0]!);
    await u.click(await screen.findByRole("button", { name: /박관리/ }));
    await u.keyboard("482913{Enter}");
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(calls.filter((c) => c.url === "/api/pin/login")).toHaveLength(0);
    await act(() => vi.advanceTimersByTimeAsync(9_500));
    expect(await screen.findByRole("link", { name: /^내 정보: 박관리/ })).toBeInTheDocument();
  });

  it("정해진 시간 동안 손대지 않으면 저절로 잠기고, 만지면 서버에 알린다", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    let state: Me = picked({ pin: { id: 31, mustChange: false, idleMs: 5 * MIN } });
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/pin/staff": () => ({ body: { staff: STAFF } }),
      "POST /api/pin/activity": () => ({ body: { ok: true } }),
      "POST /api/pin/lock": () => {
        state = beforePin(mainPc);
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

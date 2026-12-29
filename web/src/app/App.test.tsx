import { focusManager } from "@tanstack/react-query";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { beforePin, me, thisPc } from "../test/fixtures";
import { mockFetch } from "../test/fetchMock";
import { stubAnimate } from "../test/motion";
import { renderApp } from "../test/render";

afterEach(() => vi.unstubAllGlobals());

const staff = () => me({ user: { id: 2, displayName: "이사무", role: "staff", status: "active" } });

/** 기기 화면 크기와, 손가락으로 쓰는 기기인지. */
function stubDevice(width: number, height: number, coarse: boolean) {
  vi.stubGlobal("screen", { width, height });
  vi.stubGlobal("matchMedia", (q: string) => Object.assign(new EventTarget(), { matches: coarse && q === "(pointer: coarse)" }));
}

describe("휴대폰", () => {
  it.each([
    ["세운", 390, 844],
    ["눕힌", 844, 390],
  ])("%s 휴대폰에서는 안내만 띄우고 서버에 묻지 않는다", async (_, w, h) => {
    stubDevice(w, h, true);
    const { calls } = mockFetch({ "GET /api/me": () => ({ body: me() }) });
    renderApp("/provision");
    expect(await screen.findByRole("heading", { name: "PC나 태블릿에서 써 주세요" })).toBeInTheDocument();
    expect(document.title).toContain("PC나 태블릿에서 써 주세요");
    expect(calls).toEqual([]);
  });

  it.each([
    ["태블릿", 768, 1024, true],
    ["작은 태블릿", 600, 960, true],
    ["화면이 작은 PC", 1024, 580, false],
  ])("%s에서는 그대로 쓴다", async (_, w, h, coarse) => {
    stubDevice(w, h, coarse);
    mockFetch({ "GET /api/me": () => ({ body: me() }) });
    renderApp();
    expect(await screen.findByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
  });

  it("접는 휴대폰을 펴면 앱이 열린다", async () => {
    stubDevice(344, 882, true);
    mockFetch({ "GET /api/me": () => ({ body: me() }) });
    renderApp();
    await screen.findByRole("heading", { name: "PC나 태블릿에서 써 주세요" });
    vi.stubGlobal("screen", { width: 690, height: 829 });
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(await screen.findByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
  });
});

describe("접속 상태별 화면", () => {
  it("서버 오류면 잠시 뒤 다시 하라고 한 번만 알리고, 어느 PC인지 모르므로 왼쪽 띠는 비워 둔다", async () => {
    mockFetch({ "GET /api/me": () => ({ status: 500, body: { error: "INTERNAL", message: "요청을 처리하지 못했어요. 잠시 뒤 다시 시도하세요." } }) });
    renderApp();
    expect(await screen.findByRole("heading", { name: "서버에서 문제가 생겼어요" })).toBeInTheDocument();
    expect(screen.getByText("요청을 처리하지 못했어요.")).toBeInTheDocument();
    expect(screen.getByText("잠시 뒤 다시 시도하세요. 계속되면 책임자에게 알려 주세요.")).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "접속 정보" })).not.toHaveTextContent("이 PC");
  });

  it("서버에 닿지 못하면 메인 PC와 인터넷을 확인하라고 한다", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    renderApp();
    expect(await screen.findByRole("heading", { name: "서버에 연결하지 못했어요" })).toBeInTheDocument();
    expect(screen.getByText(/메인 PC가 켜져 있는지, 인터넷이 되는지 확인하세요/)).toBeInTheDocument();
  });

  it("없는 주소면 옆 줄은 그대로 두고, Enter로 오늘 화면에 간다", async () => {
    mockFetch({ "GET /api/me": () => ({ body: staff() }) });
    const { router } = renderApp("/nowhere");
    expect(await screen.findByText("없는 화면이에요")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "오늘 화면으로" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  });

  it("서버가 받아 주지 않으면 그 안내를 보여 주고 다시 시도할 수 있다", async () => {
    let fail = true;
    mockFetch({
      "GET /api/me": () =>
        fail
          ? { status: 403, body: { error: "NOT_LOCAL", message: "이 주소는 메인 PC에서만 열 수 있어요." } }
          : { body: me() },
    });
    renderApp();
    expect(await screen.findByText("이 주소는 메인 PC에서만 열 수 있어요.")).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(await screen.findByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
  });
});

describe("메뉴와 역할", () => {
  it("책임자는 관리 메뉴와 처리할 일(승인 요청) 수를 본다", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: me() }),
      "GET /api/admin/summary": () => ({ body: { pendingApprovals: 3, openNotifications: 9 } }),
    });
    renderApp();
    const nav = await screen.findByRole("navigation", { name: "메뉴" });
    const admin = within(nav).getByRole("link", { name: /관리/ });
    await waitFor(() => expect(admin).toHaveAccessibleName("관리 처리할 일 3건"));
  });

  it("처리할 일 수는 늘었을 때만 한 번 커졌다 돌아온다. 처음 받은 수와 준 수는 그냥 바뀐다", async () => {
    const { played, restore } = stubAnimate();
    const bumps = () => played.filter((p) => Array.isArray(p.frames) && p.frames.some((f) => f.transform === "scale(1.4)"));
    let pendingApprovals = 2;
    mockFetch({
      "GET /api/me": () => ({ body: me() }),
      "GET /api/admin/summary": () => ({ body: { pendingApprovals, openNotifications: 0 } }),
    });
    const { qc } = renderApp();
    const admin = await screen.findByRole("link", { name: "관리 처리할 일 2건" });
    expect(bumps()).toHaveLength(0);
    const to = async (n: number) => {
      pendingApprovals = n;
      await act(() => qc.invalidateQueries());
      await waitFor(() => expect(admin).toHaveAccessibleName(n ? `관리 처리할 일 ${n}건` : "관리"));
    };
    await to(3);
    expect(bumps()).toHaveLength(1);
    await to(1);
    await to(0);
    expect(bumps()).toHaveLength(1);
    await to(1);
    expect(bumps()).toHaveLength(2);
    restore();
  });

  it("옆 줄 메뉴는 오늘·창구·고객·상품·기록 순서이고, 맨 아래 동그라미가 내 정보로 간다", async () => {
    mockFetch({ "GET /api/me": () => ({ body: staff() }) });
    renderApp();
    const nav = await screen.findByRole("navigation", { name: "메뉴" });
    expect(within(nav).getAllByRole("link").map((a) => a.textContent)).toEqual(["오늘", "창구", "고객", "상품", "기록"]);
    expect(await screen.findByRole("heading", { level: 1, name: "오늘" })).toBeInTheDocument();
    expect(document.title).toBe("오늘 · FoodBank POS");
    expect(document.body).not.toHaveTextContent("대시보드");
    const meLink = screen.getByRole("link", { name: /^내 정보:/ });
    expect(meLink).toHaveAccessibleName(expect.stringContaining("담당자"));
    // 담당자는 내 요청부터 열린다
    expect(meLink).toHaveAttribute("href", "/me/requests");
  });

  it("담당자에게는 관리 메뉴가 없고, 주소로 들어가도 막힌다", async () => {
    const { calls } = mockFetch({ "GET /api/me": () => ({ body: staff() }) });
    renderApp("/admin");
    expect(await screen.findByRole("heading", { name: "책임자만 볼 수 있어요" })).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "메뉴" });
    expect(within(nav).queryByRole("link", { name: /관리/ })).not.toBeInTheDocument();
    expect(calls.some((c) => c.url.startsWith("/api/admin"))).toBe(false);
  });

  it("지금 화면의 메뉴에 표시가 붙는다", async () => {
    mockFetch({ "GET /api/me": () => ({ body: staff() }) });
    renderApp("/me");
    expect(await screen.findByRole("heading", { level: 1, name: "계정" })).toBeInTheDocument();
    expect(document.title).toBe("계정 · FoodBank POS");
    expect(screen.getByRole("link", { name: /^내 정보:/ })).toHaveAttribute("aria-current", "page");
  });
});

describe("쓰는 중에 달라지면", () => {
  const request = (name: string) => ({ id: 1, type: "customer_add", targetId: null, payload: { customer: { name, birth: null, status: "지원" } }, changes: null, status: "pending", requestedBy: "x", requestedByName: null, requestedAt: "2026-12-20T01:00:00.000Z", decidedBy: null, decidedByName: null, decidedAt: null, note: null, result: null });

  it("PIN 세션이 끝났으면 직원 고르기로 바뀌고, 다른 직원이 들어오면 앞사람이 받아 둔 목록을 보이지 않는다", async () => {
    let state: unknown = staff();
    let mine = "김하늘";
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/me/approvals": () => ({ body: { approvals: [request(mine)] } }),
      "GET /api/pin/staff": () => ({ body: { staff: [] } }),
    });
    const { meClient } = renderApp("/me/requests");
    expect(await screen.findByText(/김하늘/)).toBeInTheDocument();

    state = beforePin();
    await act(() => meClient.refetchQueries({ queryKey: ["me"], exact: true }));
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("이사무");

    mine = "이바다";
    state = me({ user: { id: 3, displayName: "박담당", role: "staff", status: "active" }, pin: { id: 18, mustChange: false, idleMs: 600_000 } });
    const before = calls.filter((c) => c.url === "/api/me/approvals").length;
    await act(() => meClient.refetchQueries({ queryKey: ["me"], exact: true }));
    await userEvent.click(await screen.findByRole("link", { name: /^내 정보: 박담당/ }));
    expect(await screen.findByText(/이바다/)).toBeInTheDocument();
    expect(screen.queryByText(/김하늘/)).not.toBeInTheDocument();
    expect(calls.filter((c) => c.url === "/api/me/approvals").length).toBe(before + 1);
  });

  it("아무것도 누르지 않아도 창으로 돌아오면 접속 상태를 다시 확인하고, 탭 제목도 바뀐다", async () => {
    let state: unknown = staff();
    mockFetch({ "GET /api/me": () => ({ body: state }), "GET /api/pin/staff": () => ({ body: { staff: [] } }) });
    renderApp("/me");
    expect(await screen.findByRole("heading", { level: 1, name: "계정" })).toBeInTheDocument();
    state = beforePin();
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe("누가 쓰나요? · FoodBank POS"));
    focusManager.setFocused(undefined);
  });

  it("다시 확인하다 서버에 잠깐 닿지 못하면 이전 화면을 그대로 둔다", async () => {
    let down = false;
    mockFetch({ "GET /api/me": () => (down ? { status: 503, body: { error: "DB_UNAVAILABLE", message: "x" } } : { body: staff() }) });
    const { meClient } = renderApp("/me");
    expect(await screen.findByRole("heading", { level: 1, name: "계정" })).toBeInTheDocument();
    down = true;
    await act(() => meClient.refetchQueries({ queryKey: ["me"], exact: true }).catch(() => undefined));
    expect(screen.getByRole("heading", { level: 1, name: "계정" })).toBeInTheDocument();
  });

  it("요청이 PIN 세션 때문에 막히거나 도중에 끊기면 내 상태를 바로 다시 묻는다", async () => {
    let state: unknown = staff();
    let how: "blocked" | "cut" = "blocked";
    mockFetch({
      "GET /api/me": () => ({ body: state }),
      "GET /api/me/approvals": () => {
        state = beforePin();
        if (how === "cut") throw new TypeError("socket hang up");
        return { status: 403, body: { error: "PIN_REQUIRED", message: "직원을 고르고 PIN을 넣으세요." } };
      },
      "GET /api/pin/staff": () => ({ body: { staff: [] } }),
    });
    renderApp("/me/requests");
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    cleanup();
    how = "cut";
    state = staff();
    renderApp("/me/requests");
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
  });

  it("앱을 열 때 차례로 기다리는 요청은 둘뿐이다(내 상태와 직원 목록 → 화면의 자료). 들어온 뒤 첫 입력에도 요청을 더하지 않는다", async () => {
    // 답을 한 바퀴씩만 풀어 준다. 몇 바퀴 만에 화면이 다 되는지가 중계를 거칠 때 기다리는 횟수다.
    let waiting: (() => void)[] = [];
    const relay = (body: unknown) => () => new Promise<{ body: unknown }>((r) => waiting.push(() => r({ body })));
    const { calls } = mockFetch({
      "GET /api/me": relay(staff()),
      "GET /api/pin/staff": relay({ staff: [] }),
      "GET /api/customers": relay({ customers: [], total: 0, page: 1, pageSize: 50 }),
    });
    renderApp("/customers");
    let rounds = 0;
    while (!screen.queryByText(/고객이 없어요/) && rounds < 6) {
      await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
      const now = waiting;
      waiting = [];
      rounds++;
      await act(async () => now.forEach((go) => go()));
      await act(() => new Promise((r) => setTimeout(r, 20)));
    }
    expect(rounds).toBe(2);
    const before = calls.length;
    await userEvent.keyboard("a");
    expect(calls.length).toBe(before);
  });

  it("앱을 열 때 내 상태와 직원 목록을 나란히 받는다", async () => {
    let answer: () => void = () => {};
    const { calls } = mockFetch({
      "GET /api/me": () => new Promise((r) => (answer = () => r({ body: beforePin(thisPc({ kind: "main", name: "메인 PC" })) }))),
      "GET /api/pin/staff": () => ({ body: { staff: [{ id: 2, name: "이사무", role: "staff", locked: false }] } }),
    });
    renderApp();
    await waitFor(() => expect(calls.map((c) => c.url).sort()).toEqual(["/api/me", "/api/pin/staff"]));
    act(() => answer());
    expect(await screen.findByRole("button", { name: /이사무/ })).toBeInTheDocument();
    expect(calls).toHaveLength(2);
  });
});

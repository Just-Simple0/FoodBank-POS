import { focusManager } from "@tanstack/react-query";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { device, me } from "../test/fixtures";
import { mockFetch } from "../test/fetchMock";
import { stubAnimate } from "../test/motion";
import { renderApp } from "../test/render";

afterEach(() => vi.unstubAllGlobals());

const staff = () => me({ user: { id: 2, login: "lee.staff@example.com", displayName: "이사무", role: "staff", status: "active", pinSet: false, mainPcOnly: false } });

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
  it.each([
    ["pending_user", "책임자 승인을 기다리고 있어요"],
    ["disabled", "사용이 중지된 계정이에요"],
    ["device_limit", "이 기기는 아직 등록되지 않았어요"],
    ["device_conflict", "이 기기는 다른 계정에 등록돼 있어요"],
    ["device_blocked", "책임자가 해제한 기기예요"],
  ] as const)("%s", async (state, title) => {
    mockFetch({ "GET /api/me": () => ({ body: me({ state, device: null, activeDevices: 3 }) }) });
    renderApp();
    expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "메뉴" })).not.toBeInTheDocument();
  });

  it("막힘 화면에는 접속한 계정과 이 기기 이름이 보이고, 기다리면 되는 화면에는 단추가 없다", async () => {
    mockFetch({ "GET /api/me": () => ({ body: me({ state: "pending_user", device: null, deviceName: "kim-laptop" }) }) });
    renderApp();
    await screen.findByRole("heading", { name: "책임자 승인을 기다리고 있어요" });
    const info = screen.getByRole("complementary", { name: "접속 정보" });
    expect(info).toHaveTextContent("접속한 계정김관리 kim.manager@example.com");
    expect(info).toHaveTextContent("이 기기kim-laptop");
    expect(screen.getByText("30초마다 다시 확인하고 있어요.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("다시 확인에 처음부터 커서가 있어 Enter로 눌리고, 풀렸으면 앱 안쪽으로 간다", async () => {
    let state = me({ state: "device_limit", device: null, activeDevices: 3 });
    mockFetch({ "GET /api/me": () => ({ body: state }) });
    renderApp();
    const retry = await screen.findByRole("button", { name: "다시 확인" });
    expect(retry).toHaveFocus();
    expect(screen.getByText("3").parentElement).toHaveTextContent("이 계정에 이미 3대가 등록돼 있어요.");
    state = me();
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
  });

  it("다시 확인해도 그대로면 확인했다고 알리고, 답을 못 받았으면 그렇게 알린다", async () => {
    let status = 200;
    mockFetch({
      "GET /api/me": () => (status === 200 ? { body: me({ state: "disabled", device: null }) } : { status, body: { error: "SERVER_ERROR", message: "서버 오류가 났어요." } }),
    });
    renderApp();
    const retry = await screen.findByRole("button", { name: "다시 확인" });
    expect(screen.queryByText("방금 확인했어요. 아직 그대로예요.")).not.toBeInTheDocument();
    await userEvent.click(retry);
    expect(await screen.findByText("방금 확인했어요. 아직 그대로예요.")).toBeInTheDocument();
    status = 500;
    await userEvent.click(retry);
    expect(await screen.findByText("확인하지 못했어요. 연결을 보고 다시 눌러 주세요.")).toBeInTheDocument();
  });

  it("기기 수 초과 안내는 역할마다 실제로 있는 길을 적는다(책임자의 내 정보에는 탭이 없다)", async () => {
    let state = me({ state: "device_limit", device: null, activeDevices: 3 });
    mockFetch({ "GET /api/me": () => ({ body: state }) });
    renderApp();
    expect(await screen.findByText(/내 정보의 ‘내 기기’로 가서/)).toHaveTextContent("다른 책임자에게 해제를 요청하세요.");
    expect(screen.queryByText(/계정·기기/)).not.toBeInTheDocument();
    cleanup();
    state = { ...state, user: staff().user };
    renderApp();
    expect(await screen.findByText(/내 정보 → 계정·기기로 가서/)).toBeInTheDocument();
  });

  it("등록된 기기 수를 모르면 다 찼다고만 적는다", async () => {
    mockFetch({ "GET /api/me": () => ({ body: me({ state: "device_limit", device: null }) }) });
    renderApp();
    expect(await screen.findByText("이 계정에 등록할 수 있는 기기가 다 찼어요.")).toBeInTheDocument();
  });

  it("서버 오류면 잠시 뒤 다시 하라고 한 번만 알리고, 누구인지 모르므로 계정은 적지 않는다", async () => {
    mockFetch({ "GET /api/me": () => ({ status: 500, body: { error: "INTERNAL", message: "요청을 처리하지 못했어요. 잠시 뒤 다시 시도하세요." } }) });
    renderApp();
    expect(await screen.findByRole("heading", { name: "서버에서 문제가 생겼어요" })).toBeInTheDocument();
    expect(screen.getByText("요청을 처리하지 못했어요.")).toBeInTheDocument();
    expect(screen.getByText("잠시 뒤 다시 시도하세요. 계속되면 책임자에게 알려 주세요.")).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "접속 정보" })).not.toHaveTextContent("접속한 계정");
  });

  it("서버에 닿지 못하면 메인 PC와 Tailscale을 확인하라고 한다", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    renderApp();
    expect(await screen.findByRole("heading", { name: "서버에 연결하지 못했어요" })).toBeInTheDocument();
    expect(screen.getByText(/메인 PC와 Tailscale이 켜져 있는지 확인하세요/)).toBeInTheDocument();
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

  it("신원을 확인하지 못하면 서버 안내를 보여 주고 다시 시도할 수 있다", async () => {
    let fail = true;
    mockFetch({
      "GET /api/me": () =>
        fail
          ? { status: 403, body: { error: "TAGGED_DEVICE", message: "태그가 붙은 기기에서는 쓸 수 없어요." } }
          : { body: me() },
    });
    renderApp();
    expect(await screen.findByText("태그가 붙은 기기에서는 쓸 수 없어요.")).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(await screen.findByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
  });
});

describe("메뉴와 역할", () => {
  it("책임자는 관리 메뉴와 처리할 일(승인 요청 + 승인 대기 계정) 수를 본다", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: me() }),
      "GET /api/admin/summary": () => ({ body: { pendingUsers: 1, pendingApprovals: 2, openNotifications: 9 } }),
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
      "GET /api/admin/summary": () => ({ body: { pendingUsers: 0, pendingApprovals, openNotifications: 0 } }),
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
    mockFetch({ "GET /api/me": () => ({ body: staff() }), "GET /api/me/devices": () => ({ body: { devices: [] } }) });
    renderApp("/me");
    expect(await screen.findByRole("heading", { name: "계정·기기" })).toBeInTheDocument();
    expect(document.title).toBe("계정·기기 · FoodBank POS");
    expect(screen.getByRole("link", { name: /^내 정보:/ })).toHaveAttribute("aria-current", "page");
  });

  it("쓰는 중에 기기가 Tailscale에서 막히면 이전 사람 화면을 두지 않는다", async () => {
    let changed = false;
    mockFetch({
      "GET /api/me": () =>
        changed ? { status: 403, body: { error: "TAGGED_DEVICE", message: "태그가 붙은 기기에서는 쓸 수 없어요." } } : { body: staff() },
      "GET /api/me/devices": () => {
        changed = true;
        return { status: 403, body: { error: "TAGGED_DEVICE", message: "태그가 붙은 기기에서는 쓸 수 없어요." } };
      },
    });
    renderApp("/me");
    expect(await screen.findByRole("heading", { name: "이 기기로는 접속할 수 없어요" })).toBeInTheDocument();
    expect(screen.queryByText("이사무")).not.toBeInTheDocument();
  });

  it("기기의 사람이 바뀌어 다시 들어오면 앞사람이 받아 둔 기기 목록을 보이지 않고 새로 받는다", async () => {
    let who: "staff" | "error" | "manager" = "staff";
    const { calls } = mockFetch({
      "GET /api/me": () =>
        who === "error"
          ? { status: 403, body: { error: "TAGGED_DEVICE", message: "태그가 붙은 기기에서는 쓸 수 없어요." } }
          : { body: who === "staff" ? staff() : me({ device: device({ id: 7, name: "manager-laptop" }) }) },
      "GET /api/me/devices": () => ({
        body: { devices: who === "staff" ? [device({ id: 1, name: "staff-old-phone" })] : [device({ id: 7, name: "manager-laptop" })] },
      }),
      "GET /api/admin/summary": () => ({ body: { pendingUsers: 0, pendingApprovals: 0, openNotifications: 0 } }),
    });
    const { qc } = renderApp("/me");
    expect(await screen.findByText("staff-old-phone")).toBeInTheDocument();

    who = "error";
    await qc.refetchQueries({ queryKey: ["me"], exact: true }).catch(() => undefined);
    expect(await screen.findByRole("heading", { name: "이 기기로는 접속할 수 없어요" })).toBeInTheDocument();

    who = "manager";
    const before = calls.filter((c) => c.url === "/api/me/devices").length;
    await userEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect((await screen.findAllByText("manager-laptop")).length).toBeGreaterThan(0);
    expect(screen.queryByText("staff-old-phone")).not.toBeInTheDocument();
    expect(calls.filter((c) => c.url === "/api/me/devices").length).toBe(before + 1);
  });

  it("아무것도 누르지 않아도 창으로 돌아오면 접속 상태를 다시 확인한다", async () => {
    let blocked = false;
    mockFetch({
      "GET /api/me": () => ({ body: blocked ? me({ state: "device_blocked", device: null }) : staff() }),
      "GET /api/me/devices": () => ({ body: { devices: [] } }),
    });
    renderApp("/me");
    expect(await screen.findByRole("heading", { name: "계정·기기" })).toBeInTheDocument();
    blocked = true;
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    expect(await screen.findByRole("heading", { name: "책임자가 해제한 기기예요" })).toBeInTheDocument();
    focusManager.setFocused(undefined);
  });

  it("안내 화면으로 바뀌면 브라우저 탭 제목도 바뀐다", async () => {
    let blocked = false;
    const { qc } = (mockFetch({
      "GET /api/me": () => ({ body: blocked ? me({ state: "device_blocked", device: null }) : staff() }),
      "GET /api/me/devices": () => ({ body: { devices: [] } }),
    }), renderApp("/me"));
    await waitFor(() => expect(document.title).toBe("계정·기기 · FoodBank POS"));
    blocked = true;
    await qc.refetchQueries({ queryKey: ["me"], exact: true });
    await waitFor(() => expect(document.title).toBe("책임자가 해제한 기기예요 · FoodBank POS"));
  });

  it("다시 확인하다 서버에 잠깐 닿지 못하면 이전 화면을 그대로 둔다", async () => {
    let down = false;
    const { qc } = (mockFetch({
      "GET /api/me": () => (down ? { status: 503, body: { error: "TAILSCALE_UNAVAILABLE", message: "x" } } : { body: staff() }),
      "GET /api/me/devices": () => ({ body: { devices: [] } }),
    }), renderApp("/me"));
    expect(await screen.findByRole("heading", { name: "계정·기기" })).toBeInTheDocument();
    down = true;
    await qc.refetchQueries({ queryKey: ["me"], exact: true }).catch(() => undefined);
    expect(screen.getByRole("heading", { name: "계정·기기" })).toBeInTheDocument();
  });

  it("쓰는 중에 기기가 막히면 안내 화면으로 바뀐다", async () => {
    let blocked = false;
    mockFetch({
      "GET /api/me": () => ({ body: blocked ? me({ state: "device_blocked", device: null }) : staff() }),
      "GET /api/me/devices": () => {
        blocked = true;
        return { status: 403, body: { error: "DEVICE_BLOCKED", message: "책임자가 해제한 기기예요." } };
      },
    });
    renderApp("/me");
    expect(await screen.findByRole("heading", { name: "책임자가 해제한 기기예요" })).toBeInTheDocument();
  });
});

describe("내 정보: 기기 해제", () => {
  it("확인 창을 거쳐 해제하고, 목록을 다시 받는다", async () => {
    let revoked = false;
    const devices = () => [
      device({ id: 1, current: true }),
      device({ id: 2, name: "kim-laptop", os: "macOS", current: false, ...(revoked ? { status: "revoked" as const } : {}) }),
    ];
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: me() }),
      "GET /api/admin/summary": () => ({ body: { pendingUsers: 0, pendingApprovals: 0, openNotifications: 0 } }),
      "GET /api/me/devices": () => ({ body: { devices: devices() } }),
      "POST /api/me/devices/2/revoke": () => {
        revoked = true;
        return { body: { device: devices()[1] } };
      },
    });
    renderApp("/me");

    expect(await screen.findByText("지금 쓰는 기기")).toBeInTheDocument();
    // 지금 쓰는 기기에는 해제 버튼이 없다.
    expect(screen.getAllByRole("button", { name: /해제$/ })).toHaveLength(1);

    await userEvent.click(screen.getByRole("button", { name: "kim-laptop 해제" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("heading", { name: "kim-laptop 기기를 해제할까요?" })).toBeInTheDocument();
    // 처음 초점은 취소에.
    expect(within(dialog).getByRole("button", { name: "취소" })).toHaveFocus();

    await userEvent.click(within(dialog).getByRole("button", { name: "기기 해제" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(await screen.findByText("kim-laptop 기기를 해제했어요.")).toBeInTheDocument();
    expect(await screen.findByText("해제됨")).toBeInTheDocument();

    const post = calls.find((c) => c.init?.method === "POST")!;
    expect(post.init!.body).toBe("{}");
  });

  it("해제에 실패하면 창을 열어 두고 창 안에 서버 안내를 띄우며, 초점은 확인 버튼에 남는다", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/devices": () => ({ body: { devices: [device({ id: 1, current: true }), device({ id: 2, name: "old-pc", current: false })] } }),
      "POST /api/me/devices/2/revoke": () => ({ status: 500, body: { error: "SERVER_ERROR", message: "서버 오류가 났어요." } }),
    });
    renderApp("/me");
    await userEvent.click(await screen.findByRole("button", { name: "old-pc 해제" }));
    const dialog = await screen.findByRole("alertdialog");
    const confirm = within(dialog).getByRole("button", { name: "기기 해제" });
    await userEvent.click(confirm);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("기기를 해제하지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    expect(confirm).toHaveFocus();
  });

  it("이미 다른 곳에서 해제된 기기면 창을 닫고 목록을 새로 받는다", async () => {
    let gets = 0;
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/devices": () => {
        gets++;
        return { body: { devices: [device({ id: 1, current: true }), device({ id: 2, name: "old-pc", current: false, status: gets > 1 ? "revoked" : "active" })] } };
      },
      "POST /api/me/devices/2/revoke": () => ({ status: 404, body: { error: "DEVICE_NOT_FOUND", message: "해제할 수 있는 내 기기가 아니에요." } }),
    });
    renderApp("/me");
    await userEvent.click(await screen.findByRole("button", { name: "old-pc 해제" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "기기 해제" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(await screen.findByText("old-pc 기기는 이미 해제돼 있어요.")).toBeInTheDocument();
    expect(await screen.findByText("해제됨")).toBeInTheDocument();
  });
});

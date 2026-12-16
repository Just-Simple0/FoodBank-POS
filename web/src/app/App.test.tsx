import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { device, me } from "../test/fixtures";
import { mockFetch } from "../test/fetchMock";
import { renderApp } from "../test/render";

afterEach(() => vi.unstubAllGlobals());

const staff = () => me({ user: { id: 2, login: "lee.staff@example.com", displayName: "이사무", role: "staff", status: "active" } });

describe("접속 상태별 화면", () => {
  it.each([
    ["pending_user", "관리직 승인을 기다리고 있어요"],
    ["disabled", "사용이 중지된 계정이에요"],
    ["device_limit", "이 기기는 아직 등록되지 않았어요"],
    ["device_conflict", "이 기기는 다른 계정에 등록돼 있어요"],
    ["device_blocked", "관리직이 해제한 기기예요"],
  ] as const)("%s", async (state, title) => {
    mockFetch({ "GET /api/me": () => ({ body: me({ state, device: null, activeDevices: 3 }) }) });
    renderApp();
    expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "메뉴" })).not.toBeInTheDocument();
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
  it("관리직은 관리 메뉴와 확인 안 한 알림 수를 본다", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: me() }),
      "GET /api/admin/notifications?open=1": () => ({
        body: { notifications: [1, 2].map((id) => ({ id, kind: "pending_user", detail: {}, createdAt: "", resolvedBy: null, resolvedAt: null })) },
      }),
    });
    renderApp();
    const nav = await screen.findByRole("navigation", { name: "메뉴" });
    const admin = within(nav).getByRole("link", { name: /관리/ });
    await waitFor(() => expect(admin).toHaveTextContent("확인 안 한 알림 2건"));
  });

  it("사무직에게는 관리 메뉴가 없고, 주소로 들어가도 막힌다", async () => {
    const { calls } = mockFetch({ "GET /api/me": () => ({ body: staff() }) });
    renderApp("/admin");
    expect(await screen.findByRole("heading", { name: "관리직만 볼 수 있어요" })).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "메뉴" });
    expect(within(nav).queryByRole("link", { name: /관리/ })).not.toBeInTheDocument();
    expect(calls.some((c) => c.url.startsWith("/api/admin"))).toBe(false);
  });

  it("지금 화면의 메뉴에 표시가 붙는다", async () => {
    mockFetch({ "GET /api/me": () => ({ body: staff() }), "GET /api/me/devices": () => ({ body: { devices: [] } }) });
    renderApp("/me");
    expect(await screen.findByRole("heading", { name: "내 정보" })).toBeInTheDocument();
    expect(document.title).toBe("내 정보 · FoodBank POS");
  });

  it("쓰는 중에 기기가 막히면 안내 화면으로 바뀐다", async () => {
    let blocked = false;
    mockFetch({
      "GET /api/me": () => ({ body: blocked ? me({ state: "device_blocked", device: null }) : staff() }),
      "GET /api/me/devices": () => {
        blocked = true;
        return { status: 403, body: { error: "DEVICE_BLOCKED", message: "관리직이 해제한 기기예요." } };
      },
    });
    renderApp("/me");
    expect(await screen.findByRole("heading", { name: "관리직이 해제한 기기예요" })).toBeInTheDocument();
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
      "GET /api/admin/notifications?open=1": () => ({ body: { notifications: [] } }),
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

  it("해제에 실패하면 창을 열어 두고 서버 안내를 띄운다", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/devices": () => ({ body: { devices: [device({ id: 1, current: true }), device({ id: 2, name: "old-pc", current: false })] } }),
      "POST /api/me/devices/2/revoke": () => ({ status: 404, body: { error: "DEVICE_NOT_FOUND", message: "해제할 수 있는 내 기기가 아니에요." } }),
    });
    renderApp("/me");
    await userEvent.click(await screen.findByRole("button", { name: "old-pc 해제" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "기기 해제" }));
    expect(await screen.findByText("해제할 수 있는 내 기기가 아니에요.")).toBeInTheDocument();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });
});

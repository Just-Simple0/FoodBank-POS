import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminUser, Approval, AuditLog, OldData, UpdateInfo } from "../../api/admin";
import type { AutoBackup } from "../../api/dashboard";
import type { ProvisionRow } from "../../api/stats";
import { me } from "../../test/fixtures";
import { renderApp } from "../../test/render";

// 모두 지어낸 가짜 데이터.
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Reply = { status?: number; body?: unknown; raw?: Response };
type Route = (url: URL, init: RequestInit | undefined) => Reply | undefined;

/** 주소의 경로로 고르는 가짜 응답. */
function stub(routes: Record<string, Route>) {
  const calls: { url: URL; init: RequestInit | undefined }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1");
      calls.push({ url, init });
      const r = routes[`${init?.method ?? "GET"} ${url.pathname}`]?.(url, init);
      if (!r) return new Response(JSON.stringify({ error: "NOT_FOUND", message: "없는 주소예요." }), { status: 404 });
      if (r.raw) return r.raw;
      return new Response(r.body === undefined ? "" : JSON.stringify(r.body), { status: r.status ?? 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  return calls;
}

const user = (over: Partial<AdminUser>): AdminUser => {
  const pin = over.pin ?? { set: true, mustChange: false, locked: false };
  return {
    id: 1,
    displayName: "김관리",
    role: "manager",
    status: "active",
    state: over.status === "disabled" ? "disabled" : pin.locked ? "locked" : !pin.set ? "no_pin" : pin.mustChange ? "temp" : "active",
    createdAt: "2026-11-01T00:00:00.000Z",
    lastLoginAt: "2026-12-16T01:00:00.000Z",
    lastLoginDevice: "창구 2번 PC",
    pinLocks: [],
    managerDevices: [],
    ...over,
    pin,
  };
};

const USERS = [
  user({}),
  user({ id: 2, displayName: "이사무", role: "staff" }),
  user({ id: 3, displayName: "박사무", role: "staff" }),
  user({ id: 4, displayName: "정중지", role: "staff", status: "disabled" }),
];

const approval = (over: Partial<Approval>): Approval => ({
  id: 11,
  type: "customer_add",
  targetId: null,
  payload: { customer: { name: "박구름", birth: "1948-03-12", status: "지원" }, allowDuplicate: false },
  changes: null,
  status: "pending",
  requestedBy: "lee.staff@example.com",
  requestedByName: "이사무",
  requestedAt: "2026-12-16T01:00:00.000Z",
  decidedBy: null,
  decidedByName: null,
  decidedAt: null,
  note: null,
  result: null,
  ...over,
});

const log = (id: number, over: Partial<AuditLog> = {}): AuditLog => ({
  id,
  type: "user_updated",
  at: "2026-12-16T01:00:00.000Z",
  actor: "kim.manager@example.com",
  actorName: "김관리",
  target: { id: 2, login: "lee.staff@example.com", name: "이사무" },
  group: "accounts",
  subject: null,
  device: null,
  data: { user_id: 2, role: ["staff", "manager"], status: ["active", "active"] },
  source: "app",
  ...over,
});
const auditBody = (logs: AuditLog[], total = logs.length, page = 1) => ({ body: { logs, total, page, pageSize: 20 } });

const zeroCounts = { provisions: 0, visits: 0, approvals: 0, auditLogs: 0, loginEvents: 0, notifications: 0, deletedRequests: 0 };

const oldData = (over: Partial<OldData> = {}): OldData => ({ cutoff: "2023-12-16", counts: zeroCounts, phrase: "DELETE-DATA", customers: { total: 0, first: [], targets: [] }, ...over });

const autoBackup = (over: Partial<AutoBackup> = {}): AutoBackup => ({ at: "02:00", state: "ok", last: { at: "2025-12-17T17:02:00Z", size: 12.4 * 1024 * 1024 }, fail: null, missed: null, ...over });

function base(extra: Record<string, Route> = {}) {
  return stub({
    "GET /api/me": () => ({ body: me() }),
    "GET /api/admin/notifications": () => ({ body: { notifications: [] } }),
    "GET /api/admin/summary": () => ({ body: { pendingApprovals: 2, openNotifications: 120 } }),
    "GET /api/admin/users": () => ({ body: { users: USERS } }),
    "GET /api/admin/audit-logs": () => auditBody([]),
    "GET /api/admin/approvals": () => ({ body: { approvals: [] } }),
    "GET /api/admin/cleanup/records": () => ({ body: oldData() }),
    "GET /api/admin/backup/schedule": () => ({ body: autoBackup() }),
    ...extra,
  });
}

const sent = (calls: ReturnType<typeof stub>, method: string, path: string) =>
  calls.filter((c) => (c.init?.method ?? "GET") === method && c.url.pathname === path).map((c) => (c.init?.body ? JSON.parse(String(c.init.body)) : undefined));

/** 승인 창은 뜬 직후의 Enter를 받지 않는다. 읽고 누르는 사람처럼 잠깐 기다린다. */
const readIt = () => act(() => new Promise<void>((ok) => setTimeout(ok, 450)));

const status = (url: URL) => url.searchParams.get("status");
const sea = approval({ id: 12, payload: { customer: { name: "최바다", birth: null, status: "지원" } } });

describe("관리 화면 탭", () => {
  it("탭마다 기다리는 건수를 보이고, 탭은 주소에 남는다", async () => {
    const u = userEvent.setup();
    base();
    const { router } = renderApp("/admin");
    const tabs = await screen.findByRole("tablist", { name: "관리 화면 고르기" });
    expect(await within(tabs).findByRole("tab", { name: "승인 요청 대기 2건" })).toHaveAttribute("aria-selected", "true");
    expect(within(tabs).getByRole("tab", { name: "알림 확인 안 한 알림 99+건" })).toBeInTheDocument();
    for (const [name, path] of [["직원", "/admin/users"], ["PC", "/admin/devices"], ["감사 기록", "/admin/audit"], ["승인 요청", "/admin"]] as const) {
      await u.click(within(tabs).getByRole("tab", { name: new RegExp(name) }));
      await u.keyboard("{Enter}");
      await waitFor(() => expect(router.state.location.pathname).toBe(path));
      expect(screen.getByRole("heading", { level: 1, name })).toBeInTheDocument();
    }
  });

  it("예전 주소로 들어오면 새 주소로 보낸다", async () => {
    base();
    for (const [old, path] of [["users", "/admin/users"], ["approvals", "/admin"], ["notifications", "/admin/alerts"], ["data", "/admin/data"]]) {
      const { router } = renderApp(`/admin?tab=${old}`);
      await waitFor(() => expect(router.state.location.pathname + router.state.location.search).toBe(path));
      cleanup();
    }
  });

  it("담당자는 들어오지 못한다", async () => {
    const calls = stub({
      "GET /api/me": () => ({ body: me({ user: { id: 2, displayName: "이사무", role: "staff", status: "active" } }) }),
    });
    renderApp("/admin/users");
    expect(await screen.findByRole("heading", { name: "책임자만 볼 수 있어요" })).toBeInTheDocument();
    expect(screen.queryByRole("tablist", { name: "관리 화면 고르기" })).not.toBeInTheDocument();
    expect(calls.some((c) => c.url.pathname.startsWith("/api/admin"))).toBe(false);
  });
});

describe("직원", () => {
  const openPanel = async (name: string) => {
    const table = await screen.findByRole("table", { name: "직원 목록" });
    await userEvent.click(await within(table).findByText(name));
    return screen.findByRole("complementary", { name });
  };

  it("이름을 초성으로도 찾고, 「ㅇ」을 막 친 동안에는 목록을 비우지 않는다(#104)", async () => {
    const u = userEvent.setup();
    base();
    renderApp("/admin/users");
    const table = await screen.findByRole("table", { name: "직원 목록" });
    await within(table).findByText("이사무");
    const box = screen.getByRole("searchbox", { name: "직원 검색하기" });
    await u.type(box, "ㅇ");
    expect(screen.getByText("정중지")).toBeInTheDocument();
    await u.type(box, "ㅅㅁ");
    expect(screen.getByText("이사무")).toBeInTheDocument();
    expect(screen.queryByText("박사무")).not.toBeInTheDocument();
  });

  it("판에서 역할을 고르면 저장 단추가 나오고, 본인을 담당자로 내리면 한 번 더 묻는다", async () => {
    const u = userEvent.setup();
    let raised = false;
    const calls = base({
      "GET /api/admin/users": () => ({ body: { users: USERS.map((x) => (raised && x.id === 2 ? { ...x, role: "manager" } : x)) } }),
      "PATCH /api/admin/users/2": () => ((raised = true), { body: { user: user({ id: 2, role: "manager" }) } }),
      "PATCH /api/admin/users/1": () => ({ status: 409, body: { error: "LAST_MANAGER", message: "책임자가 최소 한 명은 있어야 해요." } }),
    });
    renderApp("/admin/users");
    let panel = await openPanel("이사무");
    expect(within(panel).queryByRole("button", { name: "역할 저장" })).not.toBeInTheDocument();
    await u.click(within(panel).getByRole("radio", { name: "책임자" }));
    await u.click(within(panel).getByRole("button", { name: "역할 저장" }));
    await waitFor(() => expect(sent(calls, "PATCH", "/api/admin/users/2")).toEqual([{ role: "manager" }]));
    await waitFor(() => expect(within(panel).queryByRole("button", { name: "역할 저장" })).toBeNull());

    // 저장했으면 묻지 않고 다른 사람을 연다
    panel = await openPanel("김관리");
    await u.click(within(panel).getByRole("radio", { name: "담당자" }));
    await u.click(within(panel).getByRole("button", { name: "역할 저장" }));
    const ask = await screen.findByRole("alertdialog", { name: "본인 역할 바꾸기" });
    expect(sent(calls, "PATCH", "/api/admin/users/1")).toEqual([]);
    expect(within(ask).getByRole("button", { name: /취소/ })).toHaveFocus();
    await u.click(within(ask).getByRole("button", { name: "본인 역할 바꾸기" }));
    await waitFor(() => expect(sent(calls, "PATCH", "/api/admin/users/1")).toEqual([{ role: "staff" }]));
    expect(await screen.findByText("책임자가 최소 한 명은 있어야 해요.")).toBeInTheDocument();
  });

  it("고른 계정을 한꺼번에 사용 중지하고(본인은 맨 뒤), 처리 못 한 계정에서 멈춘 뒤 남은 것만 고른 채로 둔다", async () => {
    const u = userEvent.setup();
    const done = new Set<number>();
    const calls = base({
      "GET /api/admin/users": () => ({ body: { users: USERS.map((x) => (done.has(x.id) ? { ...x, status: "disabled" } : x)) } }),
      "PATCH /api/admin/users/2": () => (done.add(2), { body: { user: user({ id: 2, status: "disabled" }) } }),
      "PATCH /api/admin/users/3": () => ({ status: 409, body: { error: "CONFLICT", message: "그사이 다른 사람이 바꿨어요." } }),
    });
    renderApp("/admin/users");
    const table = await screen.findByRole("table", { name: "직원 목록" });
    await within(table).findByText("박사무");
    await u.click(within(table).getByRole("checkbox", { name: "보이는 직원 모두 고르기" }));
    const bar = screen.getByRole("region", { name: "고른 직원 한꺼번에 바꾸기" });
    expect(bar).toHaveTextContent("4명 고름");
    await u.click(within(bar).getByRole("button", { name: "사용 중지" }));
    const ask = await screen.findByRole("alertdialog", { name: "본인이 들어 있어요" });
    await u.click(within(ask).getByRole("button", { name: "그래도 사용 중지" }));
    await waitFor(() => expect(bar).toHaveTextContent("1명 처리한 뒤 멈췄어요. 박사무: 그사이 다른 사람이 바꿨어요. 다시 누르면 남은 것부터 이어 해요."));
    expect(bar).toHaveTextContent("3명 고름");
    expect(sent(calls, "PATCH", "/api/admin/users/2")).toEqual([{ status: "disabled" }]);
    // 멈춘 뒤 다음 계정(본인)은 건드리지 않는다
    expect(sent(calls, "PATCH", "/api/admin/users/1")).toEqual([]);
  });

  it("고른 사람에 내 계정이 있으면 본인만 빼고 할 수 있다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "PATCH /api/admin/users/2": () => ({ body: { user: user({ id: 2, status: "disabled" }) } }),
      "PATCH /api/admin/users/3": () => ({ body: { user: user({ id: 3, status: "disabled" }) } }),
    });
    renderApp("/admin/users");
    const table = await screen.findByRole("table", { name: "직원 목록" });
    await within(table).findByText("박사무");
    await u.click(within(table).getByRole("checkbox", { name: "보이는 직원 모두 고르기" }));
    await u.click(within(screen.getByRole("region", { name: "고른 직원 한꺼번에 바꾸기" })).getByRole("button", { name: "사용 중지" }));
    await u.click(within(await screen.findByRole("alertdialog", { name: "본인이 들어 있어요" })).getByRole("button", { name: "본인 빼고 하기" }));
    expect(await screen.findByText("2명을 사용 중지했어요.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(calls.some((c) => c.init?.method === "PATCH" && c.url.pathname.endsWith("/users/1"))).toBe(false);
  });

  it("본인만 골랐으면 들어 있다고 하지 않고, 여러 명이면 누구인지 창에 적는다", async () => {
    const u = userEvent.setup();
    base();
    renderApp("/admin/users");
    const table = await screen.findByRole("table", { name: "직원 목록" });
    await u.click(await within(table).findByRole("checkbox", { name: "김관리 고르기" }));
    const bar = () => screen.getByRole("region", { name: "고른 직원 한꺼번에 바꾸기" });
    await u.click(within(bar()).getByRole("button", { name: "사용 중지" }));
    let ask = await screen.findByRole("alertdialog", { name: "본인 사용 중지" });
    expect(ask).toHaveTextContent("지금 쓰는 본인이에요.");
    expect(within(ask).queryByRole("button", { name: "본인 빼고 하기" })).toBeNull();
    await u.click(within(ask).getByRole("button", { name: /취소/ }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await u.click(within(bar()).getByRole("button", { name: "역할 적용" }));
    ask = await screen.findByRole("alertdialog", { name: "본인 역할 바꾸기" });
    expect(ask).not.toHaveTextContent("들어 있어요");
    await u.click(within(ask).getByRole("button", { name: /취소/ }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    await u.click(within(table).getByRole("checkbox", { name: "김관리 고르기" }));
    await u.click(within(table).getByRole("checkbox", { name: "이사무 고르기" }));
    await u.click(within(table).getByRole("checkbox", { name: "박사무 고르기" }));
    await u.click(within(bar()).getByRole("button", { name: "사용 중지" }));
    ask = await screen.findByRole("alertdialog", { name: "2명 사용 중지" });
    expect(within(ask).getByLabelText("고른 직원")).toHaveTextContent("이사무, 박사무");
  });

  it("일부만 고르면 모두 고르기 네모는 반만 고른 모양이고, 누르면 모두 고른다", async () => {
    const u = userEvent.setup();
    base();
    renderApp("/admin/users");
    const table = await screen.findByRole("table", { name: "직원 목록" });
    await within(table).findByText("박사무");
    const all = within(table).getByRole("checkbox", { name: "보이는 직원 모두 고르기" });
    expect(all).not.toBePartiallyChecked();
    await u.click(within(table).getByRole("checkbox", { name: "이사무 고르기" }));
    expect(all).toBePartiallyChecked();
    await u.click(all);
    expect(all).toBeChecked();
    expect(all).not.toBePartiallyChecked();
  });

  it("고른 역할을 저장하지 않고 다른 사람을 열거나 닫으면 버릴지 묻는다", async () => {
    const u = userEvent.setup();
    const calls = base();
    const { router } = renderApp("/admin/users");
    let panel = await openPanel("이사무");
    await u.click(within(panel).getByRole("radio", { name: "책임자" }));
    await u.click(within(screen.getByRole("table", { name: "직원 목록" })).getByText("박사무"));
    let ask = await within(panel).findByRole("group", { name: "고른 역할을 버릴까요?" });
    expect(router.state.location.pathname).toBe("/admin/users/2");
    expect(within(ask).getByRole("button", { name: /계속 고치기/ })).toHaveFocus();
    // Esc는 계속 고치기
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("group", { name: "고른 역할을 버릴까요?" })).toBeNull());
    expect(within(panel).getByRole("radio", { name: "책임자" })).toBeChecked();
    await u.keyboard("{Escape}");
    ask = await within(panel).findByRole("group", { name: "고른 역할을 버릴까요?" });
    await u.click(within(ask).getByRole("button", { name: "버리고 닫기" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/users"));
    // 도로 돌려놓았으면 묻지 않는다
    panel = await openPanel("이사무");
    expect(within(panel).getByRole("radio", { name: "담당자" })).toBeChecked();
    await u.click(within(panel).getByRole("radio", { name: "책임자" }));
    await u.click(within(panel).getByRole("radio", { name: "담당자" }));
    await u.keyboard("{Escape}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/users"));
    expect(calls.some((c) => c.init?.method === "PATCH")).toBe(false);
  });

  it("줄에서 Enter를 두 번 쳐도 판이 열린 채로 있다. 조금 뒤의 Enter는 닫는다", async () => {
    const u = userEvent.setup();
    base();
    renderApp("/admin/users");
    const table = await screen.findByRole("table", { name: "직원 목록" });
    const row = (await within(table).findByText("이사무")).closest("tr")!;
    act(() => row.focus());
    await u.keyboard("{Enter}{Enter}");
    const panel = await screen.findByRole("complementary", { name: "이사무" });
    await readIt();
    expect(panel).toBeInTheDocument();
    await u.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "이사무" })).toBeNull());
  });

  it("본인 빼고 하는 동안에는 창이 닫히지 않는다", async () => {
    const u = userEvent.setup();
    let finish = () => {};
    base({ "GET /api/admin/users": () => ({ body: { users: USERS } }) });
    renderApp("/admin/users");
    const table = await screen.findByRole("table", { name: "직원 목록" });
    await within(table).findByText("이사무");
    await u.click(within(table).getByRole("checkbox", { name: "보이는 직원 모두 고르기" }));
    await u.click(within(screen.getByRole("region", { name: "고른 직원 한꺼번에 바꾸기" })).getByRole("button", { name: "사용 중지" }));
    const ask = await screen.findByRole("alertdialog", { name: "본인이 들어 있어요" });
    const reply = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => (init?.method === "PATCH" ? new Promise<Response>((ok) => (finish = () => ok(new Response("{}", { status: 200 })))) : reply(input, init))));
    await u.click(within(ask).getByRole("button", { name: "본인 빼고 하기" }));
    await u.keyboard("{Escape}");
    await u.click(within(ask).getByRole("button", { name: /취소/ }));
    expect(ask).toBeInTheDocument();
    expect(ask).toHaveAttribute("data-state", "open");
    // 둘을 차례로 보낸다
    await act(async () => finish());
    await act(async () => finish());
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("한꺼번에 바꿀 역할은 고른 것이 풀리면 담당자로 돌아가고, 띠는 표 아래에 나온다", async () => {
    const u = userEvent.setup();
    base({ "PATCH /api/admin/users/2": () => ({ body: { user: USERS[1] } }) });
    renderApp("/admin/users");
    const table = await screen.findByRole("table", { name: "직원 목록" });
    await u.click(await within(table).findByRole("checkbox", { name: "이사무 고르기" }));
    await u.selectOptions(screen.getByLabelText("바꿀 역할"), "책임자");
    await u.click(screen.getByRole("button", { name: "역할 적용" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "고른 직원 한꺼번에 바꾸기" })).toBeNull());
    await u.click(within(table).getByRole("checkbox", { name: "박사무 고르기" }));
    expect(screen.getByLabelText("바꿀 역할")).toHaveDisplayValue("담당자");
    expect(table.compareDocumentPosition(screen.getByRole("region", { name: "고른 직원 한꺼번에 바꾸기" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("직원 추가 판에서 다른 사람 줄을 연 뒤 Esc를 누르면 추가 판이 아니라 목록으로 간다", async () => {
    const u = userEvent.setup();
    base();
    const { router } = renderApp("/admin/users");
    const table = await screen.findByRole("table", { name: "직원 목록" });
    await u.click(await screen.findByRole("button", { name: "직원 추가" }));
    await screen.findByRole("complementary", { name: "직원 추가" });
    await u.click(within(table).getByText("이사무"));
    await screen.findByRole("complementary", { name: "이사무" });
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "이사무" })).toBeNull());
    expect(router.state.location.pathname).toBe("/admin/users");
    await waitFor(() => expect(within(table).getByRole("row", { name: /이사무/ })).toHaveFocus());
  });

  it("이미 그 상태인 계정은 건너뛰고, 모두 그렇다면 알려만 준다", async () => {
    const u = userEvent.setup();
    const calls = base();
    renderApp("/admin/users");
    const table = await screen.findByRole("table", { name: "직원 목록" });
    await u.click(await within(table).findByRole("checkbox", { name: "이사무 고르기" }));
    await u.click(within(table).getByRole("checkbox", { name: "박사무 고르기" }));
    const bar = screen.getByRole("region", { name: "고른 직원 한꺼번에 바꾸기" });
    await u.click(within(bar).getByRole("button", { name: "사용 재개" }));
    expect(await screen.findByText("고른 직원은 모두 이미 사용 중 상태예요.")).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    // 찾기 조건을 바꾸면 고른 것이 풀린다
    await u.type(screen.getByRole("searchbox", { name: "직원 검색하기" }), "박");
    expect(screen.queryByRole("region", { name: "고른 직원 한꺼번에 바꾸기" })).not.toBeInTheDocument();
    expect(calls.some((c) => c.init?.method === "PATCH")).toBe(false);
  });

  it("찾은 사람이 없으면 필터를 풀어 돌아온다", async () => {
    const u = userEvent.setup();
    base();
    renderApp("/admin/users");
    await screen.findByText("박사무");
    await u.type(screen.getByRole("searchbox", { name: "직원 검색하기" }), "없는이름");
    expect(screen.getByText("조건에 맞는 직원이 없어요")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "필터 해제" }));
    expect(screen.getByText("박사무")).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "직원 검색하기" })).toHaveFocus();
  });

  it("키보드로 줄을 고르고 열고 닫으면 그 줄로 초점이 돌아온다", async () => {
    const u = userEvent.setup();
    base();
    const { router } = renderApp("/admin/users");
    const table = await screen.findByRole("table", { name: "직원 목록" });
    const row = (await within(table).findByText("이사무")).closest("tr")!;
    act(() => row.focus());
    await u.keyboard(" ");
    expect(screen.getByRole("region", { name: "고른 직원 한꺼번에 바꾸기" })).toHaveTextContent("1명 고름");
    await u.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: "고른 직원 한꺼번에 바꾸기" })).not.toBeInTheDocument();
    await u.keyboard("{Enter}");
    await screen.findByRole("complementary", { name: "이사무" });
    // 판의 단추에 초점이 있어도 ↓로 다음 계정
    await u.keyboard("{ArrowDown}");
    await screen.findByRole("complementary", { name: "박사무" });
    expect(router.state.location.pathname).toBe("/admin/users/3");
    await u.keyboard("{Escape}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/users"));
    await waitFor(() => expect(document.activeElement).toHaveTextContent("박사무"));
  });

  it("들어오면 찾기 칸에서 시작하고, 마우스로 고른 뒤에도 ↑↓·Space가 이어진다", async () => {
    const u = userEvent.setup();
    base();
    renderApp("/admin/users");
    const table = await screen.findByRole("table", { name: "직원 목록" });
    await within(table).findByText("이사무");
    expect(screen.getByRole("searchbox", { name: "직원 검색하기" })).toHaveFocus();
    await u.click(within(table).getByRole("checkbox", { name: "이사무 고르기" }));
    expect(within(table).getByRole("row", { name: /이사무/ })).toHaveFocus();
    await u.keyboard("{ArrowDown} ");
    expect(within(table).getByRole("checkbox", { name: "박사무 고르기" })).toBeChecked();
    expect(screen.getByRole("region", { name: "고른 직원 한꺼번에 바꾸기" })).toHaveTextContent("2명 고름");
  });

  it("없는 계정 주소면 그렇게 알린다", async () => {
    base();
    renderApp("/admin/users/999");
    expect(await screen.findByText("직원을 찾지 못했어요")).toBeInTheDocument();
  });
});

describe("직원 이름, 상태, 삭제", () => {
  const PEOPLE = [
    user({}),
    user({ id: 2, displayName: "이사무", role: "staff" }),
    user({ id: 3, displayName: "박임시", role: "staff", pin: { set: true, mustChange: true, locked: false }, lastLoginAt: null, lastLoginDevice: null }),
    user({ id: 4, displayName: "정중지", role: "staff", status: "disabled" }),
    user({ id: 6, displayName: "한잠김", role: "staff", pin: { set: true, mustChange: true, locked: true } }),
    user({ id: 7, displayName: "오없음", role: "staff", pin: { set: false, mustChange: false, locked: false } }),
  ];
  const people = (get = () => PEOPLE) => ({ "GET /api/admin/users": () => ({ body: { users: get() } }) });

  it("표에 상태와 마지막 접속을 늘 적고(어느 PC인지는 올렸을 때), 같은 상태로 거르며, 줄의 할 일은 상태를 따른다", async () => {
    const u = userEvent.setup();
    base(people());
    renderApp("/admin/users");
    const table = await screen.findByRole("table", { name: "직원 목록" });
    await within(table).findByText("이사무");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent?.replace(/[▲▼]/g, ""))).toEqual(["", "이름", "역할", "상태", "마지막 접속", "할 일"]);
    const cells = (name: string) => [...within(table).getByText(name).closest("tr")!.querySelectorAll("td")].slice(2, 5).map((c) => c.textContent);
    expect(cells("이사무")).toEqual(["담당자", "사용 중", "12. 16. 10:00"]);
    expect(cells("박임시")).toEqual(["담당자", "임시 PIN", "아직 없음"]);
    expect(cells("정중지")[1]).toBe("사용 중지");
    expect(cells("한잠김")[1]).toBe("잠김");
    expect(cells("오없음")[1]).toBe("PIN 없음");
    expect(within(within(table).getByText("이사무").closest("tr")!).getByText("12. 16. 10:00")).toHaveAttribute("title", "창구 2번 PC");
    const todo = (name: string) => within(within(table).getByText(name).closest("tr")!).getAllByRole("button").map((b) => b.textContent);
    expect(todo("한잠김")).toEqual(["잠금 풀기", "사용 중지"]);
    expect(todo("정중지")).toEqual(["사용 재개"]);
    expect(todo("오없음")).toEqual(["임시 PIN", "사용 중지"]);

    const filter = screen.getByRole("combobox", { name: "상태" });
    expect(within(filter).getAllByRole("option").map((o) => o.textContent)).toEqual(["모든 상태", "사용 중", "임시 PIN", "PIN 없음", "잠김", "사용 중지"]);
    await u.selectOptions(filter, "잠김");
    expect(screen.getByText("1명")).toBeInTheDocument();
    expect(within(screen.getByRole("table", { name: "직원 목록" })).queryByText("이사무")).toBeNull();
  });

  it("판에서 이름을 바꾸고, 겹치면 칸 아래에 알린다. 저장하지 않고 닫으면 묻는다", async () => {
    const u = userEvent.setup();
    let name = "이사무";
    const calls = base({
      ...people(() => PEOPLE.map((x) => (x.id === 2 ? { ...x, displayName: name } : x))),
      "PATCH /api/admin/users/2": (_url, init) => {
        const next = (JSON.parse(String(init?.body)) as { name: string }).name;
        if (next === "박임시") return { status: 409, body: { error: "NAME_TAKEN", message: "같은 이름의 직원이 이미 있어요. 구별되게 적어 주세요." } };
        name = next;
        return { body: { user: PEOPLE[1] } };
      },
    });
    const { router } = renderApp("/admin/users/2");
    const panel = await screen.findByRole("complementary", { name: "이사무" });
    expect(panel).toHaveTextContent("마지막 접속12. 16. 10:00 · 창구 2번 PC");
    const field = within(panel).getByLabelText("이름");
    const save = within(panel).getByRole("button", { name: "이름 저장" });
    expect(save).toBeDisabled();
    await u.clear(field);
    await u.type(field, "박임시{Enter}");
    expect(await within(panel).findByText("같은 이름의 직원이 이미 있어요. 구별되게 적어 주세요.")).toBeInTheDocument();
    await u.keyboard("{Escape}");
    expect(await within(panel).findByRole("group", { name: "고친 내용을 버릴까요?" })).toBeInTheDocument();
    await u.keyboard("{Escape}");
    await u.clear(field);
    await u.type(field, " 이사무  (오전) ");
    await u.click(save);
    expect(await screen.findByRole("complementary", { name: "이사무 (오전)" })).toBeInTheDocument();
    expect(await screen.findByText("이름을 바꿨어요.")).toBeInTheDocument();
    expect(field).toHaveValue("이사무 (오전)");
    expect(sent(calls, "PATCH", "/api/admin/users/2")).toEqual([{ name: "박임시" }, { name: "이사무 (오전)" }]);
    await u.keyboard("{Escape}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/users"));
  });

  it("삭제는 이름을 적어 묻고(처음 커서는 취소), 잠깐이면 사용 중지를 쓰라고 한다. 고치던 것이 있어도 지우면 판이 닫힌다. 본인에게는 없다", async () => {
    const u = userEvent.setup();
    let left = PEOPLE;
    const calls = base({ ...people(() => left), "POST /api/admin/users/2/delete": () => ((left = PEOPLE.filter((x) => x.id !== 2)), { body: { ok: true, removed: false } }) });
    const { router } = renderApp("/admin/users/2");
    const panel = await screen.findByRole("complementary", { name: "이사무" });
    await u.type(within(panel).getByLabelText("이름"), " 고침");
    await u.click(within(panel).getByRole("button", { name: "삭제" }));
    const ask = await screen.findByRole("alertdialog", { name: "이사무 삭제" });
    expect(ask).toHaveTextContent("되돌릴 수 없어요. 지난 기록에는 이름이 남아요.");
    expect(ask).toHaveTextContent("잠깐 막을 것이면 사용 중지를 쓰세요.");
    expect(within(ask).getByRole("button", { name: /취소/ })).toHaveFocus();
    expect(sent(calls, "POST", "/api/admin/users/2/delete")).toEqual([]);
    await u.click(within(ask).getByRole("button", { name: "삭제" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/users"));
    expect(await screen.findByText("이사무를 삭제했어요.")).toBeInTheDocument();
    await waitFor(() => expect(within(screen.getByRole("table", { name: "직원 목록" })).queryByText("이사무")).toBeNull());
    await waitFor(() => expect(screen.queryByRole("complementary", { name: /이사무|직원/ })).toBeNull());

    await u.click(within(screen.getByRole("table", { name: "직원 목록" })).getByText("김관리"));
    const mine = await screen.findByRole("complementary", { name: "김관리" });
    expect(within(mine).queryByRole("button", { name: "삭제" })).toBeNull();
    expect(within(mine).getByLabelText("이름")).toBeInTheDocument();
  });

  it("사용 재개는 PIN이 없거나 잠겨 있으면 그렇다고 알린다", async () => {
    const u = userEvent.setup();
    base(people(() => [user({}), user({ id: 4, displayName: "정중지", role: "staff", status: "disabled", pin: { set: false, mustChange: false, locked: false } })]));
    renderApp("/admin/users");
    await u.click(await screen.findByRole("button", { name: "정중지 사용 재개" }));
    expect(await screen.findByRole("alertdialog", { name: "정중지 사용 재개" })).toHaveTextContent("PIN이 없어 임시 PIN도 줘야 해요.");
  });
});

describe("책임자만 쓰는 PC가 있는 책임자", () => {
  const desk = { id: 20, name: "책상 PC", sole: false };
  const boss = user({ id: 5, displayName: "정관리", managerDevices: [desk, { id: 21, name: "정관리 노트북", sole: true }] });
  const choi = user({ id: 8, displayName: "최관리", managerDevices: [desk] });
  const withBoss = { "GET /api/admin/users": () => ({ body: { users: [...USERS, boss, choi] } }), "PATCH /api/admin/users/5": () => ({ body: { user: boss } }), "PATCH /api/admin/users/8": () => ({ body: { user: choi } }) };

  it("담당자로 바꾸거나 사용 중지하거나 삭제하면 아무도 못 쓰게 되는 PC를 먼저 알린다", async () => {
    const u = userEvent.setup();
    const calls = base(withBoss);
    renderApp("/admin/users/5");
    const panel = await screen.findByRole("complementary", { name: "정관리" });
    expect(panel).toHaveTextContent("책임자만 PC책상 PC, 정관리 노트북");
    for (const what of ["사용 중지", "삭제"]) {
      await u.click(within(panel).getByRole("button", { name: what }));
      const ask = await screen.findByRole("alertdialog", { name: `정관리 ${what}` });
      expect(ask).toHaveTextContent("정관리 노트북은 이제 아무도 못 써요.");
      expect(ask).not.toHaveTextContent("책상 PC");
      await u.click(within(ask).getByRole("button", { name: /취소/ }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    }
    await u.click(within(panel).getByRole("radio", { name: "담당자" }));
    await u.click(within(panel).getByRole("button", { name: "역할 저장" }));
    const ask = await screen.findByRole("alertdialog", { name: "정관리 역할 바꾸기" });
    expect(ask).toHaveTextContent("정관리 노트북은 이제 아무도 못 써요.");
    expect(sent(calls, "PATCH", "/api/admin/users/5")).toEqual([]);
    await u.click(within(ask).getByRole("button", { name: "역할 바꾸기" }));
    await waitFor(() => expect(sent(calls, "PATCH", "/api/admin/users/5")).toEqual([{ role: "staff" }]));
  });

  it("둘이 함께 쓰는 PC는 둘을 한꺼번에 내릴 때만 알리고, 한 명이면 묻지 않는다", async () => {
    const u = userEvent.setup();
    const calls = base(withBoss);
    renderApp("/admin/users");
    const table = await screen.findByRole("table", { name: "직원 목록" });
    await u.click(await within(table).findByRole("checkbox", { name: "최관리 고르기" }));
    await u.click(within(table).getByRole("checkbox", { name: "정관리 고르기" }));
    await u.click(screen.getByRole("button", { name: "역할 적용" }));
    const ask = await screen.findByRole("alertdialog", { name: "2명 역할 바꾸기" });
    expect(ask).toHaveTextContent("책상 PC, 정관리 노트북은 이제 아무도 못 써요.");
    await u.click(within(ask).getByRole("button", { name: /취소/ }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await u.click(within(table).getByRole("checkbox", { name: "정관리 고르기" }));
    await u.click(screen.getByRole("button", { name: "역할 적용" }));
    await waitFor(() => expect(sent(calls, "PATCH", "/api/admin/users/8")).toEqual([{ role: "staff" }]));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("직원 추가와 PIN", () => {
  it("직원을 이름과 임시 PIN으로 추가하고, 같은 이름이면 그 칸에 알린다. 추가하면 그 직원의 판이 열린다", async () => {
    const u = userEvent.setup();
    let taken = true;
    let added = false;
    const park = user({ id: 9, displayName: "박전용", role: "staff", pin: { set: true, mustChange: true, locked: false }, approvedByName: "김관리", lastLoginAt: null, lastLoginDevice: null });
    const calls = base({
      "GET /api/admin/users": () => ({ body: { users: added ? [...USERS, park] : USERS } }),
      "POST /api/admin/users": () =>
        taken
          ? ((taken = false), { status: 409, body: { error: "NAME_TAKEN", message: "같은 이름의 직원이 이미 있어요. 구별되게 적어 주세요." } })
          : ((added = true), { status: 201, body: { user: park } }),
    });
    const { router } = renderApp("/admin/users");
    await screen.findByRole("table", { name: "직원 목록" });
    await u.click(screen.getByRole("button", { name: "직원 추가" }));
    const panel = await screen.findByRole("complementary", { name: "직원 추가" });
    expect(router.state.location.pathname).toBe("/admin/users/new");
    expect(within(panel).getByLabelText("이름")).toHaveFocus();
    await u.keyboard("{Control>}{Enter}{/Control}");
    expect(within(panel).getByText("이름을 적으세요.")).toBeInTheDocument();
    expect(sent(calls, "POST", "/api/admin/users")).toEqual([]);

    await u.type(within(panel).getByLabelText("이름"), " 박전용 ");
    await u.type(within(panel).getByLabelText("임시 PIN"), "333333");
    await u.click(within(panel).getByRole("button", { name: /^추가/ }));
    expect(await within(panel).findByText("같은 이름의 직원이 이미 있어요. 구별되게 적어 주세요.")).toBeInTheDocument();
    expect(within(panel).getByLabelText("이름")).toHaveFocus();
    await u.click(within(panel).getByRole("button", { name: /^추가/ }));
    // 직원에게 불러 줄 번호는 이 창에서 한 번만 보인다. 이어 누른 Enter로는 닫히지 않는다
    const given = await screen.findByRole("dialog", { name: "박전용의 임시 PIN" });
    expect(given).toHaveTextContent("333333");
    expect(given).toHaveAccessibleDescription(/^직원에게 직접 알려 주세요\./);
    await u.keyboard("{Enter}");
    expect(given).toBeInTheDocument();
    for (const toast of document.querySelectorAll("[data-sonner-toast]")) expect(toast).not.toHaveTextContent("333333");
    await u.click(within(given).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(document.body).not.toHaveTextContent("333333"));
    const made = await screen.findByRole("complementary", { name: "박전용" });
    await waitFor(() => expect(within(made).getAllByRole("button", { name: "닫기" }).at(-1)).toHaveFocus());
    expect(router.state.location.pathname).toBe("/admin/users/9");
    expect(made).toHaveTextContent("2026. 11. 1. 추가 · 김관리");
    expect(made).toHaveTextContent("처음 들어올 때 자기 PIN으로 바꿔요.");
    expect(sent(calls, "POST", "/api/admin/users")).toEqual([
      { name: "박전용", role: "staff", pin: "333333" },
      { name: "박전용", role: "staff", pin: "333333" },
    ]);
  });

  it("추가하려고 적다가 닫으면 버릴지 묻는다", async () => {
    const u = userEvent.setup();
    base();
    const { router } = renderApp("/admin/users");
    await u.click(await screen.findByRole("button", { name: "직원 추가" }));
    const panel = await screen.findByRole("complementary", { name: "직원 추가" });
    await u.type(within(panel).getByLabelText("이름"), "한결");
    await u.keyboard("{Escape}");
    expect(await screen.findByRole("group", { name: "적은 내용을 버릴까요?" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /계속 적기/ })).toHaveFocus();
    await u.keyboard("{Escape}");
    await waitFor(() => expect(within(panel).getByLabelText("이름")).toHaveFocus());
    expect(within(panel).getByLabelText("이름")).toHaveValue("한결");
    await u.keyboard("{Escape}");
    await u.click(await screen.findByRole("button", { name: "버리고 닫기" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/users"));
    await waitFor(() => expect(screen.getByRole("button", { name: "직원 추가" })).toHaveFocus());
  });

  it("PIN 상태를 보이고, 임시 PIN을 주거나 잠금을 푼다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "GET /api/admin/users": () => ({
        body: {
          users: [
            user({}),
            user({ id: 2, displayName: "이사무", role: "staff", pin: { set: true, mustChange: false, locked: true }, state: "locked", pinLocks: [{ device: "창구 2번 PC", at: "2026-12-16T05:02:00.000Z" }, { device: "상담실 PC", at: "2026-12-16T05:10:00.000Z" }] }),
            user({ id: 9, displayName: "박전용", role: "staff", pin: { set: true, mustChange: true, locked: false } }),
          ],
        },
      }),
      "POST /api/admin/users/2/pin/unlock": () => ({ body: { ok: true } }),
      "POST /api/admin/users/9/pin": () => ({ body: { ok: true } }),
    });
    renderApp("/admin/users");
    const table = await screen.findByRole("table", { name: "직원 목록" });
    const lee = (await within(table).findByText("이사무")).closest("tr")!;
    expect(within(lee).getByText("잠김")).toBeInTheDocument();
    // 어느 PC에서 잠겼는지 함께.
    expect(within(lee).getByText("창구 2번 PC 외 1대")).toBeInTheDocument();
    const park = within(table).getByText("박전용").closest("tr")!;
    expect(within(park).getByText("임시 PIN", { selector: "span" })).toBeInTheDocument();

    await u.click(within(lee).getByRole("button", { name: "이사무 잠금 풀기" }));
    await waitFor(() => expect(sent(calls, "POST", "/api/admin/users/2/pin/unlock")).toHaveLength(1));

    await u.click(await within(park).findByRole("button", { name: "박전용에게 임시 PIN 주기" }));
    const dialog = await screen.findByRole("dialog", { name: "박전용에게 임시 PIN 주기" });
    expect(within(dialog).getByLabelText("임시 PIN")).toHaveFocus();
    // 직원에게 알려 주라는 안내는 번호가 정해진 뒤에 한 번만(#108). 없는 글을 가리키지도 않는다
    expect(dialog).not.toHaveTextContent("직접 알려 주세요");
    expect(within(dialog).getByLabelText("임시 PIN")).not.toHaveAttribute("aria-describedby");
    await u.keyboard("12{Enter}");
    expect(within(dialog).getByLabelText("임시 PIN")).toHaveAccessibleDescription("숫자 6자리를 넣거나 ‘무작위로’를 누르세요.");
    await u.click(within(dialog).getByRole("button", { name: "무작위로" }));
    const value = (within(dialog).getByLabelText("임시 PIN") as HTMLInputElement).value;
    expect(value).toMatch(/^\d{6}$/);
    // 이어서 누른 Enter는 번호를 또 바꾸지 않고 저장한다
    expect(within(dialog).getByLabelText("임시 PIN")).toHaveFocus();
    await u.keyboard("{Enter}");
    await waitFor(() => expect(sent(calls, "POST", "/api/admin/users/9/pin")).toEqual([{ pin: value }]));
    // 저장한 뒤 같은 창이 그 번호를 보인다. 닫으면 어디에도 없다
    const shown = await screen.findByRole("dialog", { name: "박전용의 임시 PIN" });
    expect(shown).toHaveTextContent(value);
    expect(shown).toHaveTextContent("직원에게 직접 알려 주세요.");
    expect(shown).toHaveTextContent("처음 쓸 때 자기 PIN으로 바꿔요.");
    expect(within(shown).queryByRole("textbox")).toBeNull();
    await u.keyboard("{Enter}");
    expect(shown).toBeInTheDocument();
    await u.keyboard("{Escape}");
    await waitFor(() => expect(shown).not.toBeInTheDocument());
    expect(document.body).not.toHaveTextContent(value);
    await waitFor(() => expect(within(table).getByRole("row", { name: /박전용/ })).toHaveFocus());

    await u.click(within(table).getByText("이사무"));
    expect(await screen.findByText(/12\. 16\. 14:02에 창구 2번 PC에서, 12\. 16\. 14:10에 상담실 PC에서 5번 틀려 잠겼어요\. 다른 PC에서는 그대로 쓸 수 있어요/)).toBeInTheDocument();
  });

});

describe("감사 기록", () => {
  it("들어오면 찾기 칸에서 시작하고 ↓로 첫 줄에 간다", async () => {
    const u = userEvent.setup();
    base({ "GET /api/admin/audit-logs": () => auditBody([log(1), log(2)]) });
    renderApp("/admin/audit");
    const table = await screen.findByRole("table", { name: "감사 기록" });
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(3));
    expect(screen.getByRole("searchbox", { name: "감사 기록 검색하기" })).toHaveFocus();
    await u.keyboard("{ArrowDown}{ArrowDown}");
    expect(within(table).getAllByRole("row")[2]).toHaveFocus();
  });

  it("적는 대로 조건에 맞춰 찾고, 20개씩 쪽을 넘긴다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "GET /api/admin/audit-logs": (url) =>
        url.searchParams.get("page") === "2"
          ? auditBody([log(3, { type: "user_approved", data: { user_id: 4, role: "staff" } })], 21, 2)
          : auditBody(url.searchParams.get("q") ? [log(9)] : Array.from({ length: 20 }, (_, i) => log(40 - i)), url.searchParams.get("q") ? 1 : 21),
    });
    renderApp("/admin/audit");
    const table = await screen.findByRole("table", { name: "감사 기록" });
    expect((await within(table).findAllByText(/역할 담당자 → 책임자/)).length).toBe(20);
    expect(screen.getByText("21건 중 1–20")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "다음 쪽" }));
    expect(await within(table).findByText(/계정 승인/)).toBeInTheDocument();

    await u.selectOptions(screen.getByRole("combobox", { name: "종류" }), "accounts");
    await u.selectOptions(screen.getByRole("combobox", { name: "검색 대상" }), "target");
    await u.type(screen.getByRole("searchbox", { name: "감사 기록 검색하기" }), " 이사무 ");
    await waitFor(() => {
      const last = calls.filter((c) => c.url.pathname === "/api/admin/audit-logs").at(-1)!;
      expect(Object.fromEntries(last.url.searchParams)).toEqual({ group: "accounts", q: "이사무", who: "target" });
    });
    expect(await screen.findByText("1건")).toBeInTheDocument();
  });

  it("사람이 아닌 행위자는 메인 PC, PIN을 틀린 사람은 모름, 옮겨 온 기록은 예전 앱으로 보인다", async () => {
    base({
      "GET /api/admin/audit-logs": () =>
        auditBody([
          log(2, { type: "pin_reset", actor: null, actorName: null, data: { user_id: 2 } }),
          log(3, { type: "pin_failed", actor: null, actorName: null, device: "창구 2번 PC", data: { user_id: 2, failed: 1 } }),
          log(1, { type: "legacy_setRole", group: "legacy", source: "legacy", target: null, data: {} }),
        ]),
    });
    renderApp("/admin/audit");
    const table = await screen.findByRole("table", { name: "감사 기록" });
    expect(await within(table).findByText("메인 PC")).toBeInTheDocument();
    expect(within(table).getByRole("row", { name: /모름.*PIN 틀림 · 창구 2번 PC · 1번째/ })).toBeInTheDocument();
    expect(within(table).getByText("예전 앱")).toBeInTheDocument();
    expect(within(table).getByText("역할 변경")).toBeInTheDocument();
  });

  it("예전 앱 기록만 골라 볼 수 있고, 열 폭은 글 길이가 아니라 정해 둔 폭이다", async () => {
    const u = userEvent.setup();
    const calls = base({ "GET /api/admin/audit-logs": () => auditBody([log(1, { type: "legacy_customer_add", group: "legacy", source: "legacy_customerLogs", target: null, data: {}, actor: "main-pc:9", actorName: "박전용" })]) });
    renderApp("/admin/audit");
    const table = await screen.findByRole("table", { name: "감사 기록" });
    expect(table).toHaveClass("table-fixed");
    expect(await within(table).findByText("고객 등록")).toBeInTheDocument();
    // 직원의 안쪽 이름은 풍선 도움말에도 없다
    expect(within(table).getByText("박전용")).toHaveAttribute("title", "박전용");
    await u.selectOptions(screen.getByRole("combobox", { name: "종류" }), "예전 앱");
    await waitFor(() => expect(calls.filter((c) => c.url.pathname === "/api/admin/audit-logs").at(-1)!.url.searchParams.get("group")).toBe("legacy"));
  });

  it("찾은 것이 없으면 필터를 푼다", async () => {
    const u = userEvent.setup();
    base({ "GET /api/admin/audit-logs": (url) => auditBody(url.searchParams.get("group") ? [] : [log(9)]) });
    renderApp("/admin/audit");
    await screen.findByText(/역할 담당자 → 책임자/);
    await u.selectOptions(screen.getByRole("combobox", { name: "종류" }), "products");
    expect(await screen.findByText("조건에 맞는 기록이 없어요")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "필터 해제" }));
    expect(await screen.findByText(/역할 담당자 → 책임자/)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "종류" })).toHaveValue("all");
  });
});

describe("승인 요청", () => {
  /** 처리한 요청은 대기 목록에서 빠지는 가짜 서버. */
  function server(all: Approval[], extra: Record<string, Route> = {}) {
    const done = new Set<number>();
    const routes: Record<string, Route> = {
      "GET /api/admin/approvals": (url) => ({ body: { approvals: status(url) === "pending" ? all.filter((a) => !done.has(a.id)) : [] } }),
    };
    for (const a of all) {
      routes[`GET /api/admin/approvals/${a.id}`] = () => ({ body: { approval: a } });
      for (const verb of ["approve", "reject"]) routes[`POST /api/admin/approvals/${a.id}/${verb}`] = () => (done.add(a.id), { body: { approval: a } });
    }
    return base({ ...routes, ...extra });
  }
  const posted = (calls: ReturnType<typeof stub>, id: number, verb: "approve" | "reject") => sent(calls, "POST", `/api/admin/approvals/${id}/${verb}`);

  it("줄 끝에서 승인하며, 같은 고객이 있으면 그 고객을 보이고 다시 물은 뒤 그래도 승인한다", async () => {
    const u = userEvent.setup();
    let tries = 0;
    const calls = server([approval({})], {
      "POST /api/admin/approvals/11/approve": () =>
        ++tries === 1 ? { status: 409, body: { error: "DUPLICATE", message: "같은 고객이 있어요.", details: { customerIds: [77] } } } : { body: { approval: approval({ status: "approved" }) } },
    });
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    expect(await within(table).findByText("박구름")).toBeInTheDocument();
    expect(within(table).getByText("1948. 3. 12.")).toBeInTheDocument();
    expect(within(table).getByText("새 고객 · 지원")).toBeInTheDocument();
    expect(within(table).getByText("이사무")).toBeInTheDocument();
    await u.click(within(table).getByRole("button", { name: "고객 등록(박구름) 승인" }));
    const ask = await screen.findByRole("alertdialog", { name: "고객 등록(박구름) 요청을 승인할까요?" });
    expect(within(ask).queryByRole("textbox")).not.toBeInTheDocument();
    expect(within(ask).getByRole("button", { name: /^승인/ })).toHaveFocus();
    await readIt();
    await u.keyboard("{Enter}");
    const again = await screen.findByRole("alertdialog", { name: "같은 고객이 이미 있어요" });
    expect(within(again).getByRole("button", { name: /취소/ })).toHaveFocus();
    expect(within(again).getByRole("button", { name: "있는 고객 열기" })).toBeInTheDocument();
    await u.click(within(again).getByRole("button", { name: "그래도 승인" }));
    await waitFor(() => expect(posted(calls, 11, "approve")).toEqual([{ allowDuplicate: false }, { allowDuplicate: true }]));
    expect(await screen.findByText("승인했어요.")).toBeInTheDocument();
  });

  it("들어오면 첫 줄에서 시작하고, 마우스로 고른 뒤에도 ↑↓·Space가 이어진다", async () => {
    const u = userEvent.setup();
    server([approval({}), sea]);
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await waitFor(() => expect(within(table).getByRole("row", { name: /박구름/ })).toHaveFocus());
    await u.click(within(table).getByRole("checkbox", { name: "고객 등록(박구름) 고르기" }));
    expect(within(table).getByRole("checkbox", { name: "고객 등록(박구름) 고르기" })).toBeChecked();
    expect(within(table).getByRole("row", { name: /박구름/ })).toHaveFocus();
    await u.keyboard("{ArrowDown} ");
    expect(screen.getByRole("region", { name: "고른 요청 한꺼번에 처리" })).toHaveTextContent("2건 고름");
    // 머리줄의 모두 고르기는 거기에 초점이 남아 Space로 다시 바꾼다
    const all = within(table).getByRole("checkbox", { name: "보이는 요청 모두 고르기" });
    await u.click(all);
    expect(all).toHaveFocus();
    expect(all).not.toBeChecked();
    await u.keyboard(" ");
    expect(all).toBeInTheDocument();
    expect(all).toHaveFocus();
    expect(all).toBeChecked();
  });

  it("판을 연 채 상태를 바꾸면 판을 닫고, 초점은 상태 고르기에 둔다", async () => {
    const u = userEvent.setup();
    server([approval({}), sea]);
    const { router } = renderApp("/admin");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await u.click(await within(table).findByText("박구름"));
    await screen.findByRole("complementary", { name: "고객 등록 요청" });
    await u.click(screen.getByRole("radio", { name: "거부" }));
    expect(await screen.findByText("거부한 요청이 없어요")).toBeInTheDocument();
    expect(router.state.location.pathname + router.state.location.search).toBe("/admin?status=rejected");
    expect(screen.queryByRole("complementary", { name: "고객 등록 요청" })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "거부" })).toHaveFocus();
    // 앞 목록으로 돌아와도 닫힌 채다
    await u.click(screen.getByRole("radio", { name: /대기/ }));
    expect(await screen.findByText("박구름")).toBeInTheDocument();
    expect(router.state.location.pathname + router.state.location.search).toBe("/admin");
  });

  it("승인하면 판이 다음 대기 요청으로 넘어가고, 마지막이면 닫힌다", async () => {
    const u = userEvent.setup();
    const calls = server([approval({}), sea]);
    const { router } = renderApp("/admin");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await u.click(await within(table).findByText("박구름"));
    let panel = await screen.findByRole("complementary", { name: "고객 등록 요청" });
    expect(router.state.location.pathname).toBe("/admin/requests/11");
    expect(panel).toHaveFocus();
    await u.keyboard("{Control>}{Enter}{/Control}");
    await screen.findByRole("alertdialog", { name: "고객 등록(박구름) 요청을 승인할까요?" });
    await readIt();
    await u.keyboard("{Enter}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/requests/12"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    // 주소가 바뀐 뒤 판이 새로 그려질 때까지 한 박자 걸린다.
    await waitFor(() => expect(screen.getByRole("complementary", { name: "고객 등록 요청" })).toHaveTextContent("최바다"));
    panel = screen.getByRole("complementary", { name: "고객 등록 요청" });
    await waitFor(() => expect(panel).toHaveFocus());

    await u.click(within(panel).getByRole("button", { name: "거부" }));
    const ask = await screen.findByRole("alertdialog", { name: "고객 등록(최바다) 요청을 거부할까요?" });
    expect(within(ask).getByRole("textbox", { name: /거부 사유/ })).toHaveFocus();
    await u.keyboard("서류 확인 필요{Control>}{Enter}{/Control}");
    await waitFor(() => expect(posted(calls, 12, "reject")).toEqual([{ note: "서류 확인 필요" }]));
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin"));
    expect(await screen.findByText("기다리는 승인 요청이 없어요")).toBeInTheDocument();
  });

  it("승인하면 이 화면이 들고 있던 고객·상품·제공 목록도 다시 받는다(#22)", async () => {
    const u = userEvent.setup();
    server([approval({})]);
    const { qc } = renderApp("/admin");
    await screen.findByRole("navigation", { name: "메뉴" });
    const keys = [["customers", "list"], ["products", "all"], ["provisions", "x"], ["stats", "x"], ["dashboard", "x"], ["category-policies"]];
    for (const k of keys) qc.setQueryData(k, {});
    await u.click(await screen.findByRole("button", { name: "고객 등록(박구름) 승인" }));
    await screen.findByRole("alertdialog");
    await readIt();
    await u.keyboard("{Enter}");
    // 앞 시험의 알림이 아직 떠 있을 수 있어 창이 닫힌 것으로 끝을 안다.
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    const stale = keys.filter((k) => qc.getQueryState(k)?.isInvalidated).map((k) => k[0]);
    expect(stale).toEqual(expect.arrayContaining(["customers", "products", "dashboard", "category-policies"]));
    expect(stale.some((k) => k === "stats" || k === "provisions")).toBe(true);
  });

  it("줄에서 Enter를 이어 눌러도 저절로 승인되지 않는다. 승인 창은 뜬 직후의 Enter를 받지 않는다", async () => {
    const u = userEvent.setup();
    const calls = server([approval({}), sea]);
    const { router } = renderApp("/admin");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await waitFor(() => expect(within(table).getByRole("row", { name: /박구름/ })).toHaveFocus());
    await u.keyboard("{Enter}");
    const panel = await screen.findByRole("complementary", { name: "고객 등록 요청" });
    await u.keyboard("{Enter}{Enter}{Enter}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // 이미 연 줄에서 다시 Enter를 눌러도 승인 단추로 가지 않는다
    act(() => within(table).getByRole("row", { name: /박구름/ }).focus());
    await u.keyboard("{Enter}{Enter}{Enter}");
    expect(panel).toHaveFocus();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // 단추로 연 창도 이어진 Enter·Space는 받지 않는다
    act(() => within(panel).getByRole("button", { name: /^승인/ }).focus());
    await u.keyboard("{Enter}");
    const ask = await screen.findByRole("alertdialog");
    await u.keyboard("{Enter} {Enter}");
    expect(ask).toBeInTheDocument();
    expect(posted(calls, 11, "approve")).toEqual([]);
    // 그만두면 누른 단추로 돌아온다
    await u.keyboard("{Escape}");
    await waitFor(() => expect(within(panel).getByRole("button", { name: /^승인/ })).toHaveFocus());
    // 읽고 누르면 승인하고, 넘어간 다음 요청은 저절로 승인하지 않는다
    await u.keyboard("{Enter}");
    await screen.findByRole("alertdialog");
    await readIt();
    await u.keyboard("{Enter}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/requests/12"));
    await waitFor(() => expect(screen.getByRole("complementary", { name: "고객 등록 요청" })).toHaveFocus());
    await u.keyboard("{Enter}{Enter}{Enter}");
    await readIt();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(posted(calls, 12, "approve")).toEqual([]);
  });

  it("예전 앱에서 옮기면서 닫은 요청은 요청한 직원이 취소했다고 하지 않고 까닭을 보인다", async () => {
    const u = userEvent.setup();
    const old = approval({ id: 1, type: "legacy_customer_update", payload: { payload: { displayTarget: "한여름" } }, status: "cancelled", decidedAt: "2026-12-16T02:00:00.000Z", note: "예전 앱에서 처리되지 않은 요청이라 옮기면서 닫았어요." });
    const own = approval({ id: 2, status: "cancelled", decidedBy: "lee.staff@example.com", decidedByName: "이사무", decidedAt: "2026-12-16T02:00:00.000Z" });
    base({
      "GET /api/admin/approvals": (url) => ({ body: { approvals: status(url) === "cancelled" ? [old, own] : [] } }),
      "GET /api/admin/approvals/1": () => ({ body: { approval: old } }),
      "GET /api/admin/approvals/2": () => ({ body: { approval: own } }),
    });
    renderApp("/admin?status=cancelled");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    expect(await within(table).findByRole("row", { name: /한여름.*옮기면서 닫음/ })).toBeInTheDocument();
    await u.click(within(table).getByText("한여름"));
    let panel = await screen.findByRole("complementary", { name: "예전 앱: 고객 수정 요청" });
    expect(panel).toHaveTextContent("예전 앱에서 처리되지 않은 요청이라 옮기면서 닫았어요.");
    expect(panel).not.toHaveTextContent("요청을 취소했어요");
    await u.click(within(table).getByText("박구름"));
    panel = await screen.findByRole("complementary", { name: "고객 등록 요청" });
    expect(panel).toHaveTextContent("이사무가 12. 16. 11:00에 요청을 취소했어요.");
  });

  it("오래 기다린 요청이 어디 있는지는 정렬한 순서대로 말하고, 하나뿐이거나 다른 열로 정렬하면 말하지 않는다", async () => {
    const u = userEvent.setup();
    server([approval({ requestedAt: "2026-12-16T03:00:00.000Z" }), sea]);
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    expect(await screen.findByText("오래 기다린 요청이 아래에 있어요.")).toBeInTheDocument();
    await u.click(within(table).getByRole("button", { name: /요청 시각/ }));
    expect(screen.getByText("오래 기다린 요청이 위에 있어요.")).toBeInTheDocument();
    await u.click(within(table).getByRole("button", { name: /요청자/ }));
    expect(screen.queryByText(/오래 기다린 요청이/)).toBeNull();
    cleanup();
    server([]);
    renderApp("/admin");
    expect(await screen.findByText("기다리는 승인 요청이 없어요")).toBeInTheDocument();
    expect(screen.queryByText(/오래 기다린 요청이/)).toBeNull();
  });

  it("고른 띠는 표 아래에 나와, 고르는 사이 줄이 밀리지 않는다", async () => {
    const u = userEvent.setup();
    server([approval({}), sea]);
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await u.click(await within(table).findByRole("checkbox", { name: "고객 등록(박구름) 고르기" }));
    const bar = screen.getByRole("region", { name: "고른 요청 한꺼번에 처리" });
    expect(table.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("처리하고 창이 닫힌 뒤에도 초점이 화면에 남는다: 줄에서, 마지막 하나, 한꺼번에", async () => {
    const u = userEvent.setup();
    const rain = approval({ id: 13, payload: { customer: { name: "한비", birth: null, status: "지원" } } });
    const third = approval({ id: 14, payload: { customer: { name: "강산", birth: null, status: "지원" } } });
    server([approval({}), sea, rain, third]);
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    const closed = () => waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    // 줄에서 승인하면 다음 줄로
    await u.click(await within(table).findByRole("button", { name: "고객 등록(박구름) 승인" }));
    await u.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: /^승인/ }));
    await closed();
    await waitFor(() => expect(within(table).getByRole("row", { name: /최바다/ })).toHaveFocus());
    // 한꺼번에: 다룬 줄이 모두 빠지면 상태 고르기로
    await u.click(within(table).getByRole("checkbox", { name: "고객 등록(최바다) 고르기" }));
    await u.click(within(table).getByRole("checkbox", { name: "고객 등록(한비) 고르기" }));
    await u.click(screen.getByRole("button", { name: "고른 2건 승인" }));
    await u.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: /^2건 승인/ }));
    await closed();
    await waitFor(() => expect(screen.getByRole("radio", { name: /대기/ })).toHaveFocus());
    // 마지막 하나를 판에서 거부하면
    await u.click(within(table).getByText("강산"));
    await u.click(within(await screen.findByRole("complementary", { name: "고객 등록 요청" })).getByRole("button", { name: "거부" }));
    await u.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: /^거부/ }));
    await closed();
    await waitFor(() => expect(screen.getByRole("radio", { name: /대기/ })).toHaveFocus());
  });

  it("그사이 다른 책임자가 처리한 요청이면 빨간 알림으로 알리고 목록을 새로 받는다", async () => {
    const u = userEvent.setup();
    let gone = false;
    const calls = server([], {
      "GET /api/admin/approvals": (url) => ({ body: { approvals: status(url) === "pending" && !gone ? [approval({})] : [] } }),
      "POST /api/admin/approvals/11/approve": () => ((gone = true), { status: 409, body: { error: "APPROVAL_DECIDED", message: "이미 처리된 요청이에요." } }),
    });
    renderApp("/admin");
    await u.click(await screen.findByRole("button", { name: "고객 등록(박구름) 승인" }));
    await screen.findByRole("alertdialog");
    await readIt();
    await u.keyboard("{Enter}");
    expect(await screen.findByText("이미 처리된 요청이에요.")).toBeInTheDocument();
    expect(await screen.findByText("기다리는 승인 요청이 없어요")).toBeInTheDocument();
    expect(posted(calls, 11, "approve")).toHaveLength(1);
  });

  it("엑셀 올리기는 중단될 수를 단추에 적고, 요청한 뒤 숫자가 달라졌으면 새 숫자로 다시 묻는다", async () => {
    const u = userEvent.setup();
    const summary = { total: 3, new: 1, update: 2, same: 0, error: 0, stop: 1 };
    const newer = { ...summary, stop: 4 };
    const bulk = approval({
      id: 20,
      type: "customer_bulk_upload",
      payload: { rowCount: 3, mode: "all-support-stop-others", fileName: "12월 명단.xlsx", summary, stop: [{ id: 1, name: "문이슬", birth: null }] },
    });
    let first = true;
    const calls = server([bulk], {
      "POST /api/admin/approvals/20/approve": () =>
        first ? ((first = false), { status: 409, body: { error: "PREVIEW_STALE", message: "숫자가 달라졌어요.", details: { summary: newer, stop: [{ id: 2, name: "한구슬", birth: null }] } } }) : { body: { approval: bulk } },
    });
    renderApp("/admin");
    await u.click(await screen.findByRole("button", { name: "고객 엑셀 올리기(12월 명단.xlsx) 승인" }));
    const ask = await screen.findByRole("alertdialog", { name: "고객 엑셀 올리기 요청을 승인할까요?" });
    expect(ask).toHaveTextContent("새 고객 1명을 더하고 2명을 고쳐요.");
    expect(ask).toHaveTextContent("문이슬");
    await u.click(within(ask).getByRole("button", { name: /승인하고 1명 중단/ }));
    const again = await screen.findByText(/숫자가 달라졌어요\. 새 숫자로 다시 확인해 주세요/);
    const dialog = again.closest<HTMLElement>('[role="alertdialog"]')!;
    expect(within(dialog).getByRole("button", { name: /취소/ })).toHaveFocus();
    // 새로 중단될 고객의 이름도 새것으로 보인다
    expect(dialog).toHaveTextContent("한구슬");
    expect(dialog).not.toHaveTextContent("문이슬");
    await u.click(within(dialog).getByRole("button", { name: /승인하고 4명 중단/ }));
    await waitFor(() => expect(posted(calls, 20, "approve")).toEqual([{ allowDuplicate: false }, { allowDuplicate: false, expected: newer }]));
  });

  it("판에서 승인하면 처음 요청의 이름이 아니라 판에 보인 최신 계획의 중단될 고객을 묻는다", async () => {
    const u = userEvent.setup();
    const summary = { total: 3, new: 1, update: 2, same: 0, error: 0, stop: 1, digest: "a" };
    const bulk = approval({ id: 20, type: "customer_bulk_upload", payload: { rowCount: 3, mode: "all-support-stop-others", summary, stop: [{ id: 1, name: "문이슬", birth: null }] } });
    server([bulk], {
      "GET /api/admin/approvals/20": () => ({
        body: { approval: bulk, preview: { summary: { ...summary, digest: "b" }, stop: [{ id: 2, name: "한구슬", birth: null, region1: "", lastVisit: null }], added: [], updated: [] } },
      }),
    });
    renderApp("/admin/requests/20");
    const panel = await screen.findByRole("complementary", { name: /엑셀 올리기/ });
    await within(panel).findByRole("radio", { name: /중단될 고객/ });
    await u.click(within(panel).getByRole("button", { name: /승인/ }));
    const names = within(await screen.findByRole("alertdialog")).getByLabelText("중단될 고객");
    expect(names).toHaveTextContent("한구슬");
    expect(names).not.toHaveTextContent("문이슬");
  });

  it("고른 요청을 하나씩 거부하다 실패하면 멈추고, 다시 누르면 남은 것부터 한다", async () => {
    const u = userEvent.setup();
    let fail = true;
    const done = new Set<number>();
    const all = [approval({}), approval({ id: 12, type: "customer_delete", targetId: 3, payload: { version: "1", name: "김하늘", birth: "1950-01-02" }, target: { name: "김하늘", birth: "1950-01-02" } }), { ...sea, id: 13 }];
    const calls = base({
      "GET /api/admin/approvals": () => ({ body: { approvals: all.filter((a) => !done.has(a.id)) } }),
      "POST /api/admin/approvals/11/reject": () => (done.add(11), { body: { approval: approval({ status: "rejected" }) } }),
      "POST /api/admin/approvals/12/reject": () => (fail ? { status: 503, body: { error: "DB_UNAVAILABLE", message: "잠시 뒤 다시 해 주세요." } } : (done.add(12), { body: { approval: approval({}) } })),
      "POST /api/admin/approvals/13/reject": () => (done.add(13), { body: { approval: approval({}) } }),
    });
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await within(table).findByText("최바다");
    await u.click(within(table).getByRole("checkbox", { name: "보이는 요청 모두 고르기" }));
    // 고른 동안에는 줄 끝 단추가 없다
    expect(within(table).queryByRole("button", { name: /거부$/ })).not.toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "고른 3건 거부" }));
    await u.click(within(await screen.findByRole("alertdialog", { name: "고른 3건을 거부할까요?" })).getByRole("button", { name: /3건 거부/ }));
    const bar = await screen.findByRole("region", { name: "고른 요청 한꺼번에 처리" });
    await waitFor(() => expect(bar).toHaveTextContent("1건 처리한 뒤 멈췄어요. 김하늘: 잠시 뒤 다시 해 주세요. 다시 누르면 남은 것부터 이어 해요."));
    expect(screen.getByText("1건 거부하고 멈췄어요.")).toBeInTheDocument();
    expect(calls.some((c) => c.url.pathname === "/api/admin/approvals/13/reject")).toBe(false);
    fail = false;
    await u.click(await screen.findByRole("button", { name: "고른 2건 거부" }));
    await u.click(within(await screen.findByRole("alertdialog", { name: "고른 2건을 거부할까요?" })).getByRole("button", { name: /2건 거부/ }));
    expect(await screen.findByText("2건 거부했어요.")).toBeInTheDocument();
    expect(posted(calls, 11, "reject")).toHaveLength(1);
    expect(posted(calls, 13, "reject")).toHaveLength(1);
  });

  const changes = Object.fromEntries(["name", "address", "phonePrimary", "note", "region1", "category"].map((k) => [k, { from: `예전 ${k}`, to: `새 ${k}` }]));
  const update = approval({ id: 14, type: "customer_update", targetId: 3, payload: { version: "1" }, changes, target: { name: "김하늘", birth: null } });

  it("고객 수정 요청은 판과 승인 창에 바뀌는 칸을 모두 보인다", async () => {
    const u = userEvent.setup();
    server([update]);
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await u.click(await within(table).findByText("김하늘"));
    const panel = await screen.findByRole("complementary", { name: "고객 수정 요청" });
    const shows = (box: HTMLElement) => {
      const rows = within(box).getAllByRole("row").map((r) => r.textContent);
      expect(rows).toContain("이름예전 name새 name");
      expect(rows).toContain("이용자분류예전 category새 category");
    };
    shows(panel);
    expect(within(panel).getByRole("region", { name: "바뀌는 것" }).querySelector("p")).toBeNull();
    await u.click(within(panel).getByRole("button", { name: /^승인/ }));
    shows(await screen.findByRole("alertdialog", { name: "고객 수정(김하늘) 요청을 승인할까요?" }));
  });

  it("일괄 승인 창에도 고객 수정 요청마다 바뀌는 칸을 모두 보인다", async () => {
    const u = userEvent.setup();
    server([approval({}), update]);
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await within(table).findByText("김하늘");
    await u.click(within(table).getByRole("checkbox", { name: "보이는 요청 모두 고르기" }));
    await u.click(screen.getByRole("button", { name: "고른 2건 승인" }));
    const items = within(within(await screen.findByRole("alertdialog", { name: "고른 2건을 승인할까요?" })).getByRole("list", { name: "고른 요청" })).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent(/^고객 등록박구름.+ 요청이름: 박구름/);
    expect(items[1]).toHaveTextContent("이용자분류: 예전 category → 새 category");
  });

  it("일괄 승인에 지우는 요청이 섞여 있으면 몇 건인지와 되돌릴 수 없다는 것을 알린다", async () => {
    const u = userEvent.setup();
    server([approval({}), approval({ id: 77, type: "product_delete", targetId: 5, payload: { name: "국수 900g" } })]);
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await within(table).findByText("박구름");
    await u.click(within(table).getByRole("checkbox", { name: "보이는 요청 모두 고르기" }));
    await u.click(screen.getByRole("button", { name: "고른 2건 승인" }));
    expect(await screen.findByRole("alertdialog", { name: "고른 2건을 승인할까요?" })).toHaveTextContent("지우는 요청이 1건 들어 있어요. 지운 것은 되돌릴 수 없어요.");
  });

  it("같이 고친 비고가 이미 저장된 요청을 거부하면 비고는 그대로라고 알린다(#34)", async () => {
    const u = userEvent.setup();
    server([{ ...update, savedNote: "문 앞에 두기" }]);
    renderApp("/admin/requests/14");
    const panel = await screen.findByRole("complementary", { name: "고객 수정 요청" });
    expect(panel).toHaveTextContent("문 앞에 두기");
    await u.click(within(panel).getByRole("button", { name: "거부" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("같이 고친 비고는 이미 저장돼 있어서 그대로예요.");
  });

  it("고객 삭제 요청의 승인 창은 고객이 지워지고 되돌릴 수 없다고 말한다", async () => {
    const u = userEvent.setup();
    server([approval({ id: 15, type: "customer_delete", targetId: 3, payload: { version: "1", name: "김하늘", birth: null }, target: { name: "김하늘", birth: null } })]);
    renderApp("/admin/requests/15");
    const panel = await screen.findByRole("complementary", { name: "고객 삭제 요청" });
    await u.click(within(panel).getByRole("button", { name: /^승인/ }));
    const ask = await screen.findByRole("alertdialog", { name: "고객 삭제(김하늘) 요청을 승인할까요?" });
    expect(ask).toHaveTextContent("승인하면 김하늘 고객이 지워져요.");
    expect(ask).toHaveTextContent("제공·방문 기록은 남아요. 지운 고객은 되돌릴 수 없어요.");
  });

  it("여러 건 거부 창은 누구의 요청인지, 엑셀 승인 창은 어느 파일인지 적는다", async () => {
    const u = userEvent.setup();
    server([approval({}), approval({ id: 20, type: "customer_bulk_upload", payload: { rowCount: 3, fileName: "12월 명단.xlsx", mode: "file", summary: { new: 1, update: 2, stop: 0 } } })]);
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await within(table).findByText("박구름");
    await u.click(within(table).getByRole("button", { name: /12월 명단.*승인$/ }));
    let ask = await screen.findByRole("alertdialog", { name: "고객 엑셀 올리기 요청을 승인할까요?" });
    expect(ask).toHaveTextContent("12월 명단.xlsx3명 · 이사무 요청");
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await u.click(within(table).getByRole("checkbox", { name: "보이는 요청 모두 고르기" }));
    await u.click(screen.getByRole("button", { name: "고른 2건 거부" }));
    ask = await screen.findByRole("alertdialog", { name: "고른 2건을 거부할까요?" });
    expect(within(within(ask).getByRole("list", { name: "고른 요청" })).getAllByRole("listitem").map((x) => x.textContent)).toEqual([expect.stringMatching(/^고객 등록박구름.+ 요청$/), expect.stringMatching(/^고객 엑셀 올리기12월 명단\.xlsx.+ 요청$/)]);
    expect(within(ask).getByRole("textbox", { name: /거부 사유/ })).toHaveFocus();
  });

  it("한꺼번에 처리하는 동안 고른 네모와 띠는 창이 닫힐 때까지 그대로다", async () => {
    const u = userEvent.setup();
    const calls = server([approval({}), sea, { ...sea, id: 13, payload: { customer: { name: "남은이", birth: null, status: "지원" } } }]);
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await within(table).findByText("최바다");
    await u.click(within(table).getByRole("checkbox", { name: /박구름.*고르기/ }));
    await u.click(within(table).getByRole("checkbox", { name: /최바다.*고르기/ }));
    await u.click(screen.getByRole("button", { name: "고른 2건 거부" }));
    const ask = await screen.findByRole("alertdialog");
    // 처리한 뒤 목록을 새로 받는 답을 붙들어 둔다
    const reply = globalThis.fetch;
    let release = () => {};
    const held = new Promise<void>((ok) => (release = ok));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/api/admin/approvals?")) await held;
        return reply(input, init);
      }),
    );
    await u.click(within(ask).getByRole("button", { name: /2건 거부/ }));
    expect(await screen.findByText("2건 거부했어요.")).toBeInTheDocument();
    expect(posted(calls, 12, "reject")).toHaveLength(1);
    expect(screen.getByRole("region", { name: "고른 요청 한꺼번에 처리", hidden: true })).toHaveTextContent("2건 고름");
    expect(within(table).getByRole("checkbox", { name: /박구름.*고르기/, hidden: true })).toBeChecked();
    release();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.queryByRole("region", { name: "고른 요청 한꺼번에 처리" })).toBeNull();
  });

  it("대상이 이미 지워진 요청은 승인 단추를 막는다", async () => {
    const u = userEvent.setup();
    const calls = server([{ ...update, targetGone: true, target: null }]);
    renderApp("/admin/requests/14");
    const panel = await screen.findByRole("complementary", { name: "고객 수정 요청" });
    expect(within(panel).getByRole("button", { name: /^승인/ })).toBeDisabled();
    expect(panel).toHaveTextContent("대상이 없어 승인할 수 없어요. 거부해 주세요.");
    await u.keyboard("{Control>}{Enter}{/Control}");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(posted(calls, 14, "approve")).toEqual([]);
  });

  it("맞바꾸기 요청은 두 제공을 함께 보이고, 상대 제공만 지워졌으면 그렇게 알린다(#21)", async () => {
    const swap = approval({
      id: 21,
      type: "provision_update",
      targetId: 7,
      payload: {
        version: 0,
        summary: { customerName: "김하늘", providedAt: "2026-12-03T01:00:00.000Z", newCustomerName: "박구름" },
        swap: { id: 9, version: 0, providedAt: "2026-12-10T01:00:00.000Z", lifelove: false, total: 6, items: [{ name: "쌀", quantity: 1 }] },
      },
      changes: { customerId: { from: 3, to: 4 } },
      provision: { handledBy: "a", handlerName: "이솔", total: 3, items: [{ name: "김", quantity: 1 }] },
    });
    server([{ ...swap, targetGone: true }]);
    renderApp("/admin/requests/21");
    const panel = await screen.findByRole("complementary", { name: "제공 내역 수정 요청" });
    expect(within(panel).getByRole("row", { name: "고객 김하늘 박구름" })).toBeInTheDocument();
    expect(within(panel).getByRole("row", { name: "맞바꿀 제공의 고객 박구름 김하늘" })).toBeInTheDocument();
    expect(panel).toHaveTextContent("12. 10. 10:00 제공 · 쌀 · 6점");
    expect(within(panel).getByText("맞바꿀 제공이 지금은 없어요")).toBeInTheDocument();
    expect(within(panel).queryByText("지금은 없는 제공 내역이에요")).toBeNull();
    expect(within(panel).getByRole("button", { name: /^승인/ })).toBeDisabled();
  });

  it("생명사랑 표시 요청은 들어갈 분기와, 이미 받은 것을 확인했는지를 보인다(#110)", async () => {
    server([
      approval({
        id: 22,
        type: "lifelove_add",
        targetId: 7,
        payload: { version: 0, summary: { customerName: "김하늘", providedAt: "2026-12-10T01:00:00.000Z" }, confirm: { lifeloveRepeat: true } },
        provision: { handledBy: "a", handlerName: "이솔", total: 3, items: [{ name: "김", quantity: 1 }] },
      }),
    ]);
    renderApp("/admin/requests/22");
    const panel = await screen.findByRole("complementary", { name: "생명사랑 표시 요청" });
    expect(panel).toHaveTextContent("2026년 4분기 생명사랑으로 표시해요.");
    expect(panel).toHaveTextContent("이미 생명사랑을 받은 것을, 요청한 사람이 확인하고 보냈어요.");
    expect(within(panel).getByRole("button", { name: /^승인/ })).toBeEnabled();
  });

  it("목록을 불러오지 못하면 알리고 다시 불러온다", async () => {
    const u = userEvent.setup();
    let ok = false;
    base({
      "GET /api/admin/approvals": () => (ok ? { body: { approvals: [approval({})] } } : { status: 500, body: { error: "INTERNAL", message: "서버 오류" } }),
    });
    renderApp("/admin");
    expect(await screen.findByText("승인 요청을 불러오지 못했어요")).toBeInTheDocument();
    ok = true;
    await u.click(screen.getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByText("박구름")).toBeInTheDocument();
  });

  it("처리한 요청은 상태를 바꿔 보고, 누가 언제 처리했는지 보인다", async () => {
    const u = userEvent.setup();
    const rejected = approval({ status: "rejected", decidedBy: "kim.manager@example.com", decidedByName: "김관리", decidedAt: "2026-12-16T02:00:00.000Z", note: "이미 등록된 분이에요." });
    base({
      "GET /api/admin/approvals": (url) => ({ body: { approvals: status(url) === "rejected" ? [rejected] : [] } }),
      "GET /api/admin/approvals/11": () => ({ body: { approval: rejected } }),
    });
    const { router } = renderApp("/admin");
    expect(await screen.findByText("기다리는 승인 요청이 없어요")).toBeInTheDocument();
    await u.click(screen.getByRole("radio", { name: "거부" }));
    const table = await screen.findByRole("table", { name: "승인 요청" });
    expect(router.state.location.search).toBe("?status=rejected");
    expect(screen.getAllByText(/최근 200건까지/)).toHaveLength(1);
    expect(await within(table).findByText(/김관리 · /)).toBeInTheDocument();
    expect(within(table).getByText("사유: 이미 등록된 분이에요.")).toBeInTheDocument();
    expect(within(table).queryByRole("button", { name: /승인$/ })).not.toBeInTheDocument();
    expect(within(table).queryByRole("checkbox")).not.toBeInTheDocument();
    await u.click(within(table).getByText("박구름"));
    const panel = await screen.findByRole("complementary", { name: "고객 등록 요청" });
    expect(panel).toHaveTextContent("김관리가 12. 16. 11:00에 거부했어요.");
    expect(within(panel).queryByRole("button", { name: /승인|거부/ })).not.toBeInTheDocument();
  });

  it("거부할 때 적은 사유를 보내고, 다음 창은 빈 사유로 열린다. 일괄 거부는 고른 요청 모두에 같은 사유를 보낸다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "GET /api/admin/approvals": () => ({ body: { approvals: [approval({}), sea] } }),
      "POST /api/admin/approvals/11/reject": () => ({ body: { approval: approval({ status: "rejected" }) } }),
      "POST /api/admin/approvals/12/reject": () => ({ body: { approval: approval({ id: 12, status: "rejected" }) } }),
    });
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await within(table).findByText("최바다");

    await u.click(within(table).getByRole("button", { name: /박구름.*거부$/ }));
    let ask = await screen.findByRole("alertdialog", { name: "고객 등록(박구름) 요청을 거부할까요?" });
    await u.type(within(ask).getByRole("textbox", { name: /거부 사유/ }), "  이미 등록된 분이에요. ");
    await u.click(within(ask).getByRole("button", { name: /^거부/ }));
    await waitFor(() => expect(posted(calls, 11, "reject")).toEqual([{ note: "이미 등록된 분이에요." }]));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

    // 다음 창은 빈 사유로 열린다. 적지 않아도 거부된다.
    await u.click(within(table).getByRole("button", { name: /최바다.*거부$/ }));
    ask = await screen.findByRole("alertdialog", { name: "고객 등록(최바다) 요청을 거부할까요?" });
    expect(within(ask).getByRole("textbox", { name: /거부 사유/ })).toHaveValue("");
    await u.click(within(ask).getByRole("button", { name: /^거부/ }));
    await waitFor(() => expect(posted(calls, 12, "reject")).toEqual([{ note: "" }]));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

    await u.click(within(table).getByRole("checkbox", { name: "보이는 요청 모두 고르기" }));
    await u.click(screen.getByRole("button", { name: "고른 2건 거부" }));
    ask = await screen.findByRole("alertdialog", { name: "고른 2건을 거부할까요?" });
    await u.type(within(ask).getByRole("textbox", { name: /거부 사유/ }), "서류 확인 필요");
    await u.click(within(ask).getByRole("button", { name: /2건 거부/ }));
    await waitFor(() => expect(posted(calls, 12, "reject")).toHaveLength(2));
    expect(posted(calls, 11, "reject").at(-1)).toEqual({ note: "서류 확인 필요" });
    expect(posted(calls, 12, "reject").at(-1)).toEqual({ note: "서류 확인 필요" });
  });
});

describe("알림", () => {
  const n = (id: number, over = {}) => ({ id, kind: "idle_device", detail: { deviceId: 5, userId: null, nodeName: "창고 PC" }, createdAt: "2026-12-16T01:00:00.000Z", resolvedBy: null, resolvedAt: null, ...over });

  it("알림 하나를 확인하는 동안 다른 알림의 「확인」은 흐려지지 않고, 이어서 누르면 그것도 확인한다", async () => {
    const u = userEvent.setup();
    const done = new Set<number>();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    base({
      "GET /api/admin/approvals": () => ({ body: { approvals: [] } }),
      "GET /api/admin/notifications": () => ({ body: { notifications: [n(22), n(21), n(20)].filter((x) => !done.has(x.id)) } }),
      "POST /api/admin/notifications/22/resolve": () => (done.add(22), { body: { ok: true } }),
      "POST /api/admin/notifications/21/resolve": () => (done.add(21), { body: { ok: true } }),
    });
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", async (...a: Parameters<typeof fetch>) => {
      if (String(a[0]).includes("/resolve")) await gate;
      return answer(...a);
    });
    renderApp("/admin/alerts");
    const buttons = () => within(screen.getByRole("list", { name: "알림" })).getAllByRole("button", { name: /알림 확인$/ });
    await screen.findByRole("list", { name: "알림" });
    await u.click(buttons()[0]!);
    expect(buttons()[0]).toHaveAttribute("aria-busy", "true");
    expect(buttons()[1]).toBeEnabled();
    await u.click(buttons()[1]!);
    release();
    await waitFor(() => expect(buttons()).toHaveLength(1));
  });

  it("알림을 확인하면 다음 알림으로 가고, 처리할 탭으로 간다", async () => {
    const u = userEvent.setup();
    const done = new Set<number>();
    const all = [n(22, { kind: "pending_approval", detail: { approvalId: 11, type: "customer_add" } }), n(21, { kind: "idle_device", detail: { deviceId: 5, userId: null, nodeName: "창고 PC" } })];
    const store = { id: 5, kind: "shared", name: "창고 PC", status: "active", managers: [], nobody: false, browser: "크롬", os: "Windows", registeredAt: null, registeredByName: null, lastUsedAt: null, suspendedAt: null, suspendedByName: null, currentUser: null, current: false };
    const calls = base({
      "GET /api/admin/devices": () => ({ body: { devices: [store], invites: [] } }),
      "GET /api/admin/approvals": () => ({ body: { approvals: [approval({})] } }),
      "GET /api/admin/notifications": (url) => ({
        body: { notifications: url.searchParams.get("open") ? all.filter((x) => !done.has(x.id)) : all.map((x) => (done.has(x.id) ? { ...x, resolvedAt: "2026-12-16T02:00:00.000Z" } : x)) },
      }),
      "POST /api/admin/notifications/22/resolve": () => (done.add(22), { body: { ok: true } }),
    });
    const { router } = renderApp("/admin/alerts");
    expect(await screen.findByText(/창고 PC를 90일 넘게 쓰지 않았어요/)).toBeInTheDocument();
    // 누구의 무슨 요청인지는 기다리는 요청에서 찾아 붙인다
    const first = (await screen.findByText(/고객 등록 승인 요청이 왔어요\. 이사무 · 박구름/)).closest("li")!;
    expect(screen.getByRole("radio", { name: "확인 안 한 알림 2" })).toBeChecked();
    act(() => first.focus());
    await u.keyboard(" ");
    await waitFor(() => expect(calls.some((c) => c.url.pathname === "/api/admin/notifications/22/resolve")).toBe(true));
    await waitFor(() => expect(document.activeElement).toHaveTextContent("90일 넘게"));
    expect(screen.getByRole("radio", { name: "확인 안 한 알림 1" })).toBeChecked();

    await u.click(screen.getByRole("radio", { name: "모든 알림(최근 30일)" }));
    expect(await screen.findByText(/· 확인함/)).toBeInTheDocument();
    expect(screen.getByText("최근 30일 · 2건")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "PC로" }));
    // 목록이 아니라 그 PC를 바로 연다
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/devices/5"));
    expect(await screen.findByRole("complementary", { name: "창고 PC" })).toBeInTheDocument();
    // 뒤로 돌아오면 초점은 누르고 떠난 알림에
    await act(() => router.navigate(-1));
    await waitFor(() => expect(document.activeElement).toHaveTextContent("90일 넘게"));
  });

  it("승인 요청 알림에서는 그 요청을 바로 연다", async () => {
    const u = userEvent.setup();
    base({
      "GET /api/admin/approvals": () => ({ body: { approvals: [sea, approval({})] } }),
      "GET /api/admin/approvals/11": () => ({ body: { approval: approval({}) } }),
      "GET /api/admin/notifications": () => ({ body: { notifications: [n(22, { kind: "pending_approval", detail: { approvalId: 11, type: "customer_add" } })] } }),
    });
    const { router } = renderApp("/admin/alerts");
    await u.click(await screen.findByRole("button", { name: "승인 요청으로" }));
    expect(await screen.findByRole("complementary", { name: "고객 등록 요청" })).toHaveTextContent("박구름");
    expect(router.state.location.pathname).toBe("/admin/requests/11");
    await u.keyboard("{Escape}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin"));
  });

  it("30일 동안 알림이 없으면 그렇게 알린다", async () => {
    const u = userEvent.setup();
    base();
    renderApp("/admin/alerts");
    expect(await screen.findByText("확인할 알림이 없어요")).toBeInTheDocument();
    await u.click(screen.getByRole("radio", { name: "모든 알림(최근 30일)" }));
    expect(await screen.findByText("최근 30일 동안 알림이 없어요")).toBeInTheDocument();
  });
});

describe("프로그램 버전", () => {
  const info = (over: Partial<UpdateInfo> = {}): UpdateInfo => ({
    current: "0.1.0",
    latest: "0.2.0",
    newer: true,
    checkedAt: "2026-12-16T01:00:00.000Z",
    checkError: null,
    mode: "screen",
    run: null,
    running: false,
    ...over,
  });

  it("새 버전이 있으면 한 번 더 물은 뒤 업데이트를 시작한다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "GET /api/admin/update": () => ({ body: info() }),
      "POST /api/admin/update": () => ({
        status: 202,
        body: info({ running: true, run: { state: "queued", from: "0.1.0", to: "0.2.0", startedAt: "2026-12-16T02:00:00.000Z" } }),
      }),
    });
    renderApp("/admin/alerts");
    expect(await screen.findByText("새 버전 있음")).toBeInTheDocument();
    // 앱이 멈춘다는 안내는 묻는 창에만(#108)
    expect(screen.queryByText(/앱을 쓸 수 없어요/)).toBeNull();
    await u.click(screen.getByRole("button", { name: "0.2.0으로 업데이트" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveAccessibleDescription(/^업데이트하는 동안\(보통 몇 분\) 모든 PC에서 앱을 쓸 수 없어요\. 응대하는 고객이 없을 때 하세요\./);
    expect(calls.some((c) => c.init?.method === "POST" && c.url.pathname === "/api/admin/update")).toBe(false);
    await u.click(within(dialog).getByRole("button", { name: "업데이트 시작" }));
    expect(await screen.findByText(/0\.2\.0으로 업데이트하는 중이에요/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "0.2.0으로 업데이트" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "지금 확인" })).toBeDisabled();
    // 누른 단추가 사라졌으니 초점은 진행 안내로
    await waitFor(() => expect(document.activeElement).toHaveTextContent(/^0\.2\.0으로 업데이트하는 중이에요/));
  });

  it("시작하기 전에 쓰고 있는 PC와 적다 만 것, 기다리는 고객을 보이고, 그래도 시작할 수 있다", async () => {
    const u = userEvent.setup();
    const pcs = [
      { pc: "창구 2번 PC", staff: "이사무", unsaved: true },
      { pc: "상담실 PC", staff: "정도움", unsaved: null },
      { pc: "안쪽 PC", staff: "한보탬", unsaved: false },
      { pc: "문 앞 PC", staff: null, unsaved: true },
    ];
    const calls = base({
      "GET /api/admin/update": () => ({ body: info() }),
      "GET /api/admin/update/before": () => ({ body: { pcs, waiting: 3 } }),
      "POST /api/admin/update": () => ({ status: 202, body: info({ running: true, run: { state: "queued", from: "0.1.0", to: "0.2.0", startedAt: "2026-12-16T02:00:00.000Z" } }) }),
    });
    renderApp("/admin/alerts");
    await u.click(await screen.findByRole("button", { name: "0.2.0으로 업데이트" }));
    const d = await screen.findByRole("alertdialog");
    const rows = within(await within(d).findByRole("list", { name: "지금 쓰고 있는 PC" })).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual(["창구 2번 PC이사무적다 만 것 있음", "상담실 PC정도움적다 만 것 모름", "안쪽 PC한보탬적다 만 것 없음", "문 앞 PC잠긴 화면적다 만 것 있음"]);
    expect(d).toHaveTextContent("적다 만 것이 있는 PC가 있어요.");
    expect(d).toHaveTextContent("창구에서 기다리는 고객이 3명 있어요.");
    // 묻고 있는 화면은 서버가 빼게 번호를 함께 보낸다.
    expect(calls.find((c) => c.url.pathname === "/api/admin/update/before")!.url.searchParams.get("screen")).toMatch(/^[0-9a-f]{16}$/);
    await u.click(within(d).getByRole("button", { name: "업데이트 시작" }));
    expect(await screen.findByText(/0\.2\.0으로 업데이트하는 중이에요/)).toBeInTheDocument();
    expect(calls.filter((c) => c.init?.method === "POST").map((c) => JSON.parse(String(c.init!.body)))).toEqual([{ reload: false }]);
  });

  it("모든 PC 자동 새로고침은 물을 때마다 꺼짐에서 시작하고, 켜면 함께 보낸다. 쓰는 PC를 확인하지 못해도 시작할 수 있다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "GET /api/admin/update": () => ({ body: info() }),
      "GET /api/admin/update/before": () => ({ status: 500, body: { error: "X", message: "x" } }),
      "POST /api/admin/update": () => ({ status: 202, body: info({ running: true, run: { state: "queued", from: "0.1.0", to: "0.2.0", startedAt: "2026-12-16T02:00:00.000Z" } }) }),
    });
    renderApp("/admin/alerts");
    const ask = async () => {
      await u.click(await screen.findByRole("button", { name: "0.2.0으로 업데이트" }));
      return screen.findByRole("alertdialog");
    };
    const toggle = (d: HTMLElement) => within(d).getByRole("switch", { name: "끝나면 모든 PC 자동 새로고침" });
    let d = await ask();
    expect(await within(d).findByText(/확인하지 못했어요. 그래도 시작할 수 있어요/)).toBeInTheDocument();
    expect(toggle(d)).not.toBeChecked();
    await u.click(toggle(d));
    expect(toggle(d)).toBeChecked();
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    d = await ask();
    expect(toggle(d)).not.toBeChecked();
    await u.click(toggle(d));
    await u.click(within(d).getByRole("button", { name: "업데이트 시작" }));
    await screen.findByText(/0\.2\.0으로 업데이트하는 중이에요/);
    expect(calls.filter((c) => c.init?.method === "POST").map((c) => JSON.parse(String(c.init!.body)))).toEqual([{ reload: true }]);
  });

  it("업데이트하기 전에 바뀌는 점을 볼 수 있다", async () => {
    const u = userEvent.setup();
    base({ "GET /api/admin/update": () => ({ body: info({ notes: [{ version: "0.2.0", everyone: ["둘째 글"], managers: ["책임자 글"] }, { version: "0.1.5", everyone: ["건너뛴 글"], managers: [] }] }) }) });
    renderApp("/admin/alerts");
    await u.click(await screen.findByRole("button", { name: "바뀌는 점" }));
    const d = await screen.findByRole("dialog", { name: "0.2.0에서 바뀌는 점" });
    for (const text of ["둘째 글", "책임자 글", "건너뛴 글"]) expect(within(d).getByText(text)).toBeInTheDocument();
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("button", { name: "바뀌는 점" })).toHaveFocus());
  });

  it("바뀌는 점을 받지 못했어도 업데이트할 수 있다", async () => {
    base({ "GET /api/admin/update": () => ({ body: info({ notes: null }) }) });
    renderApp("/admin/alerts");
    expect(await screen.findByRole("button", { name: "0.2.0으로 업데이트" })).toBeEnabled();
    expect(screen.getByText(/바뀌는 점은 아직 받지 못했어요/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "바뀌는 점" })).toBeNull();
  });

  it("1.0.0 전 버전에만 베타라고 붙인다", async () => {
    base({ "GET /api/admin/update": () => ({ body: info({ latest: "1.0.0" }) }) });
    renderApp("/admin/alerts");
    expect(await screen.findByText("1.0.0")).toBeInTheDocument();
    expect(screen.getAllByText("베타")).toHaveLength(1);
    expect(screen.getByText("0.1.0").parentElement).toHaveTextContent("0.1.0베타");
  });

  it("설치 파일로 깐 메인 PC가 아니면 안내만 하고 버튼을 두지 않는다", async () => {
    base({ "GET /api/admin/update": () => ({ body: info({ mode: "unavailable" }) }) });
    renderApp("/admin/alerts");
    expect(await screen.findByText(/설치 파일\(\.exe\)로 깐 메인 PC가 아니라서/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "0.2.0으로 업데이트" })).not.toBeInTheDocument();
  });

  it("지금 확인을 누르면 서버에 다시 묻고, 실패한 업데이트 결과를 보여 준다", async () => {
    const u = userEvent.setup();
    const failed = { state: "done" as const, from: "0.1.0", to: "0.2.0", startedAt: "2026-12-16T01:00:00.000Z", ok: false, message: "새 버전이 켜지지 않아 되돌렸어요." };
    const calls = base({
      "GET /api/admin/update": () => ({ body: info({ latest: "0.1.0", newer: false, run: failed }) }),
      "POST /api/admin/update/check": () => ({ body: info({ latest: "0.1.0", newer: false, run: failed }) }),
    });
    renderApp("/admin/alerts");
    expect(await screen.findByRole("alert")).toHaveTextContent("업데이트를 하지 못했어요: 새 버전이 켜지지 않아 되돌렸어요.");
    expect(screen.getByText("최신이에요")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "지금 확인" }));
    await waitFor(() => expect(calls.some((c) => c.url.pathname === "/api/admin/update/check")).toBe(true));
    // 거듭 눌러도 같은 알림은 한 장
    expect(await screen.findByText("최신 버전이에요.")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "지금 확인" }));
    await waitFor(() => expect(calls.filter((c) => c.url.pathname === "/api/admin/update/check")).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "지금 확인" })).not.toHaveAttribute("aria-disabled", "true"));
    expect(screen.getAllByText("최신 버전이에요.")).toHaveLength(1);
  });

  it("업데이트를 모르는 서버(404)면 숨긴다", async () => {
    base();
    renderApp("/admin/alerts");
    expect(await screen.findByText("확인할 알림이 없어요")).toBeInTheDocument();
    expect(screen.queryByText("프로그램 버전")).not.toBeInTheDocument();
  });
});

describe("데이터 관리", () => {
  const prov: ProvisionRow = {
    id: 7,
    customerId: 3,
    customerName: "김하늘",
    customerBirth: "1950-01-02",
    providedAt: "2026-12-16T01:05:00.000Z",
    handledBy: "kim.manager@example.com",
    handlerName: "김관리",
    note: "",
    total: 5,
    lifelove: false,
    version: 1,
    items: [{ name: "쌀 10kg", category: "곡류", price: 5, quantity: 1 }],
  };

  function downloads() {
    URL.createObjectURL = vi.fn(() => "blob:test");
    URL.revokeObjectURL = vi.fn();
    return vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  }

  // 한국 시간으로 2월의 마지막 밤과 3월 1일 새벽. UTC로는 둘 다 2월이다.
  it.each([
    ["2월 29일", "2028-02-29T14:30:00Z", "올해 회계연도", ["2027. 3. 1.", "2028. 2. 29."], ["지난 회계연도", "2026. 3. 1.", "2027. 2. 28."]],
    ["3월 1일", "2028-02-29T15:30:00Z", "지난 회계연도", ["2027. 3. 1.", "2028. 2. 29."], ["올해 회계연도", "2028. 3. 1.", "2028. 3. 1."]],
  ] as const)("%s에는 작년 3월에 시작한 회계연도가 골라져 있고, 다른 회계연도로 바꿀 수 있다(#105)", async (_, now, picked, range, [other, from, to]) => {
    vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
    const u = userEvent.setup();
    base();
    renderApp("/admin/data");
    const pick = await screen.findByRole("radiogroup", { name: "기간 바로 고르기" });
    expect(within(pick).getAllByRole("radio").map((r) => r.closest("label")!.textContent)).toEqual(["오늘", "어제", "최근 7일", "이번 달", "지난 달", "1년", "올해 회계연도", "지난 회계연도"]);
    const dates = () => ["시작일", "끝일"].map((l) => (screen.getByLabelText(l) as HTMLInputElement).value);
    expect(within(pick).getByRole("radio", { name: picked })).toBeChecked();
    expect(dates()).toEqual(range);
    await u.click(within(pick).getByRole("radio", { name: other }));
    expect(dates()).toEqual([from, to]);
  });

  it("연 채 3월 1일이 되면 고른 날짜는 두고 이름 고르기만 비워, 새 회계연도를 다시 고를 수 있다", async () => {
    vi.useFakeTimers({ now: new Date("2027-02-28T14:59:00Z"), toFake: ["Date", "setInterval", "clearInterval"] });
    const u = userEvent.setup();
    base();
    renderApp("/admin/data");
    const pick = await screen.findByRole("radiogroup", { name: "기간 바로 고르기" });
    const dates = () => ["시작일", "끝일"].map((l) => (screen.getByLabelText(l) as HTMLInputElement).value);
    const year = within(pick).getByRole("radio", { name: "올해 회계연도" });
    expect(year).toBeChecked();
    act(() => void vi.advanceTimersByTime(120_000));
    expect(year).not.toBeChecked();
    expect(dates()).toEqual(["2026. 3. 1.", "2027. 2. 28."]);
    await u.click(year);
    expect(year).toBeChecked();
    expect(dates()).toEqual(["2027. 3. 1.", "2027. 3. 1."]);
  });

  it("자정이 막 지났을 때 누른 것도 새 날짜로 고른다", async () => {
    vi.useFakeTimers({ now: new Date("2027-02-28T14:59:45Z"), toFake: ["Date", "setInterval", "clearInterval"] });
    const u = userEvent.setup();
    base();
    renderApp("/admin/data");
    const pick = await screen.findByRole("radiogroup", { name: "기간 바로 고르기" });
    act(() => void vi.advanceTimersByTime(20_000));
    const last = within(pick).getByRole("radio", { name: "지난 회계연도" });
    await u.click(last);
    const dates = () => ["시작일", "끝일"].map((l) => (screen.getByLabelText(l) as HTMLInputElement).value);
    expect(dates()).toEqual(["2026. 3. 1.", "2027. 2. 28."]);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(last).toBeChecked();
  });

  it("처음 기간으로 제공 내역과 방문 기록을 엑셀로 받는다", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-18T03:00:00Z"), toFake: ["Date"] });
    const u = userEvent.setup();
    const click = downloads();
    const calls = base({
      "GET /api/stats/provisions/export": () => ({ body: { provisions: [prov] } }),
      "GET /api/admin/backup/visits": () => ({ body: { visits: [] } }),
    });
    renderApp("/admin/data");
    const from = (await screen.findByLabelText("시작일")) as HTMLInputElement;
    const to = screen.getByLabelText("끝일") as HTMLInputElement;
    expect([from.value, to.value]).toEqual(["2025. 3. 1.", "2026. 2. 28."]);
    await u.click(screen.getByRole("button", { name: "제공 내역 백업" }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    const exp = calls.find((c) => c.url.pathname === "/api/stats/provisions/export")!;
    expect([exp.url.searchParams.get("from"), exp.url.searchParams.get("to")]).toEqual(["2025-03-01", "2026-02-28"]);
    expect(exp.url.searchParams.get("dir")).toBe("asc");
    expect(await screen.findByText("제공 내역 1건을 엑셀로 내려받았어요.")).toBeInTheDocument();

    await u.click(screen.getByRole("button", { name: "방문 기록 백업" }));
    expect(await screen.findByText("이 기간에는 방문 기록이 없어요.")).toBeInTheDocument();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("시작일이 끝일보다 늦으면 받지 않는다", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-18T03:00:00Z"), toFake: ["Date"] });
    const u = userEvent.setup();
    base();
    renderApp("/admin/data");
    const from = await screen.findByLabelText("시작일");
    await u.clear(from);
    // 끝일(올해 2월 말일)보다 늦고 오늘보다는 이른 날
    await u.type(from, "2026. 3. 1.{Enter}");
    expect(await screen.findByText(/시작일이 끝일보다 늦을 수 없어요/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "제공 내역 백업" })).toBeDisabled();
    // 오류는 단추 옆 안내 자리에 나와 단추를 밀지 않는다
    expect(screen.queryByText("엑셀에는 이번 제공 비고 칸도 들어가요.")).toBeNull();
    expect(screen.getByRole("button", { name: "제공 내역 백업" }).compareDocumentPosition(screen.getByText(/시작일이 끝일보다 늦을 수 없어요/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  const customer = (id: number, name: string) => ({ id, name, birth: "1940-05-05", status: "중단", region1: "가나동", lastVisit: null, createdAt: "2020-01-01T00:00:00.000Z" });
  const some = oldData({
    counts: { ...zeroCounts, provisions: 4, visits: 6 },
    customers: { total: 3, first: [customer(31, "정바람"), customer(32, "한구슬"), customer(33, "문가온")], targets: [31, 32, 33].map((id) => ({ id, version: `v${id}` })) },
  });

  it("3년 지난 기록과 비활성 고객은 확인 문구를 적어야 함께 지울 수 있다(#45)", async () => {
    const u = userEvent.setup();
    let done = false;
    const calls = base({
      "GET /api/admin/cleanup/records": () => ({ body: done ? oldData() : some }),
      "POST /api/admin/cleanup/records": () => ((done = true), { body: { cutoff: "2023-12-16", deleted: { ...zeroCounts, provisions: 4, visits: 6 }, customers: { deleted: 2, skipped: 1 } } }),
    });
    renderApp("/admin/data");
    expect(await screen.findByText("2023. 12. 16. 이전 기록 10건 · 고객 3명")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "지울 고객" })).getAllByRole("listitem")).toHaveLength(3);
    const button = screen.getByRole("button", { name: "기록 정리" });
    expect(button).toBeDisabled();
    const phrase = screen.getByLabelText("확인 문구");
    expect(phrase).not.toHaveAttribute("placeholder");
    expect(phrase).toHaveAccessibleDescription("칸에 DELETE-DATA를 적어야 단추가 눌려요.");
    // 다르게 적으면 단추가 눌리지 않는다
    await u.type(phrase, "delete data{Enter}");
    expect(button).toBeDisabled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await u.clear(phrase);
    await u.type(phrase, "DELETE-DATA{Enter}");
    const ask = await screen.findByRole("alertdialog", { name: "2023. 12. 16. 이전 기록 10건과 고객 3명을 영구히 지울까요?" });
    expect(ask).toHaveTextContent("방문 기록 6건, 물품 제공 내역 4건, 모두 기록 10건과");
    expect(ask).toHaveTextContent("고객 3명(정바람, 한구슬 외 1명)이에요.");
    expect(within(ask).getByRole("button", { name: /취소/ })).toHaveFocus();
    await u.click(within(ask).getByRole("button", { name: "영구 삭제" }));
    await waitFor(() =>
      expect(sent(calls, "POST", "/api/admin/cleanup/records")).toEqual([
        { cutoff: "2023-12-16", confirm: "DELETE-DATA", customers: [31, 32, 33].map((id) => ({ id, version: `v${id}` })) },
      ]),
    );
    expect(await screen.findByText("정리했어요: 기록 10건, 고객 2명. 1명은 그사이 방문했거나 정보가 바뀌어 남겼어요.")).toBeInTheDocument();
    expect(await screen.findByText("2023. 12. 16. 이전 기록과 정리할 고객이 없어요.")).toBeInTheDocument();
  });

  it("그사이 날짜가 바뀌어 기준일이 달라지면 알리고 지우지 않으며, 확인 문구를 다시 적게 한다", async () => {
    const u = userEvent.setup();
    let changed = false;
    const calls = base({
      "GET /api/admin/cleanup/records": () => ({
        body: changed ? oldData({ cutoff: "2023-12-17", counts: { ...zeroCounts, visits: 3 } }) : oldData({ counts: { ...zeroCounts, visits: 2 } }),
      }),
      "POST /api/admin/cleanup/records": () => {
        changed = true;
        return { status: 409, body: { error: "CUTOFF_CHANGED", message: "날짜가 바뀌었어요. 새로 센 숫자를 보고 다시 하세요." } };
      },
    });
    renderApp("/admin/data");
    await u.type(await screen.findByLabelText("확인 문구"), "DELETE-DATA");
    await u.click(screen.getByRole("button", { name: "기록 정리" }));
    const ask = await screen.findByRole("alertdialog", { name: "2023. 12. 16. 이전 기록 2건을 영구히 지울까요?" });
    await u.click(within(ask).getByRole("button", { name: "영구 삭제" }));
    expect(await screen.findByText("정리하지 못했어요. 날짜가 바뀌었어요. 새로 센 숫자를 보고 다시 하세요.")).toBeInTheDocument();
    expect(await screen.findByText("2023. 12. 17. 이전 기록 3건")).toBeInTheDocument();
    expect(sent(calls, "POST", "/api/admin/cleanup/records")).toEqual([{ cutoff: "2023-12-16", confirm: "DELETE-DATA", customers: [] }]);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getByLabelText("확인 문구")).toHaveValue("");
    expect(screen.getByRole("button", { name: "기록 정리" })).toBeDisabled();
  });

  it("지울 기록과 고객을 종류마다 실제 줄로 본다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "GET /api/admin/cleanup/records": () => ({ body: oldData({ ...some, counts: { ...zeroCounts, provisions: 21, deletedRequests: 2 } }) }),
      "GET /api/admin/cleanup/rows": (url) => {
        const page = Number(url.searchParams.get("page"));
        if (url.searchParams.get("kind") === "customers") return { body: { cutoff: "2023-12-16", total: 3, page: 1, pageSize: 20, rows: some.customers.first } };
        if (url.searchParams.get("kind") !== "provisions") return { body: { cutoff: "2023-12-16", total: 0, page: 1, pageSize: 20, rows: [] } };
        const rows = Array.from({ length: page === 1 ? 20 : 1 }, (_, i) => ({ id: page * 100 + i, providedAt: "2023-12-01T01:00:00.000Z", customerName: `가상${page}-${i}`, handledBy: "김관리", total: 5, items: [{ name: "쌀 10kg", quantity: 1 }, { name: "두부", quantity: 1 }] }));
        return { body: { cutoff: "2023-12-16", total: 21, page, pageSize: 20, rows } };
      },
    });
    renderApp("/admin/data");
    await u.click(await screen.findByRole("button", { name: "자세히 보기" }));
    const dialog = await screen.findByRole("dialog", { name: "2023. 12. 16. 이전 기록 23건 · 고객 3명" });
    expect(dialog).toHaveTextContent("삭제 요청 기록 2건");
    const people = await within(dialog).findByRole("table", { name: "지울 고객" });
    expect(await within(people).findAllByText("등록 2020. 1. 1.")).toHaveLength(3);
    // 안내(↑↓ 줄 옮기기)대로 첫 줄부터. 줄에서 →로 다음 종류의 첫 줄로
    await waitFor(() => expect(within(people).getByText("정바람").closest("tr")).toHaveFocus());
    await u.keyboard("{ArrowRight}");
    const given = await within(dialog).findByRole("table", { name: "물품 제공 내역" });
    expect(await within(given).findByText("가상1-0")).toBeInTheDocument();
    await waitFor(() => expect(within(given).getByText("가상1-0").closest("tr")).toHaveFocus());
    await u.keyboard("{ArrowDown}");
    expect(within(given).getByText("가상1-1").closest("tr")).toHaveFocus();
    // 받아 둔 종류로 되돌아가도 첫 줄로
    await u.keyboard("{ArrowLeft}");
    await waitFor(() => expect(within(dialog).getByText("정바람").closest("tr")).toHaveFocus());
    await u.keyboard("{ArrowRight}");
    await waitFor(() => expect(within(dialog).getByText("가상1-0").closest("tr")).toHaveFocus());
    expect(within(dialog).getAllByText("쌀 10kg 외 1개")).toHaveLength(20);
    await u.click(within(dialog).getByRole("button", { name: "다음 쪽" }));
    expect(await within(dialog).findByText("가상2-0")).toBeInTheDocument();
    // 종류를 눌러 고르면 초점은 거기에
    await u.click(within(dialog).getByRole("radio", { name: "방문 기록 0" }));
    expect(await within(dialog).findByText("이 종류는 지울 것이 없어요.")).toBeInTheDocument();
    expect(within(dialog).getByRole("radio", { name: "방문 기록 0" })).toHaveFocus();
    // 줄이 없으면 ↓는 다음 종류로 넘어가지 않고, 있으면 안내대로 줄로 간다(F227)
    await u.keyboard("{ArrowDown}");
    expect(within(dialog).getByRole("radio", { name: "방문 기록 0" })).toBeChecked();
    await u.keyboard("{ArrowLeft}");
    expect(within(dialog).getByRole("radio", { name: /물품 제공 내역/ })).toHaveFocus();
    await within(dialog).findByText("가상1-0");
    await u.keyboard("{ArrowDown}");
    expect(within(dialog).getByText("가상1-0").closest("tr")).toHaveFocus();
    // 닫으면 연 단추로(F229)
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("button", { name: "자세히 보기" })).toHaveFocus());
    expect(calls.some((c) => c.init?.method === "POST")).toBe(false);
  });

  describe("매일 자동 백업(#106)", () => {
    const PATH = "/api/admin/backup/schedule";
    const card = () => screen.findByRole("region", { name: "매일 자동 백업" });

    it("시각과 마지막 결과를 보이고, 바꾸면 다음에 언제 하는지 알린다", async () => {
      const u = userEvent.setup();
      let at = "02:00";
      const calls = base({
        [`GET ${PATH}`]: () => ({ body: autoBackup({ at }) }),
        [`PUT ${PATH}`]: () => {
          at = "17:10";
          return { body: { ...autoBackup({ at }), next: null } };
        },
      });
      renderApp("/admin/data");
      const c = await card();
      const open = await within(c).findByRole("button", { name: "시각 바꾸기" });
      expect(c).toHaveTextContent("매일 02:00에 메인 PC가 백업해요.");
      expect(within(c).getByText("마지막 자동 백업 · 2025. 12. 18. 02:02 · 12.4 MB")).toBeInTheDocument();
      expect(within(c).getByText(/꺼져 있었으면 켠 뒤에 한 번 해요\./)).toHaveTextContent("최근 30일 치를 모두 두고");
      expect(screen.queryByText(/매일 밤/)).not.toBeInTheDocument();

      // 취소와 Esc는 저장하지 않고, 초점은 연 단추로 돌아온다.
      await u.click(open);
      const input = () => within(c).getByLabelText("백업할 시각");
      expect(input()).toHaveFocus();
      expect(within(c).getByRole("button", { name: "저장" })).toBeDisabled();
      fireEvent.change(input(), { target: { value: "17:10" } });
      await u.keyboard("{Escape}");
      expect(within(c).getByRole("button", { name: "시각 바꾸기" })).toHaveFocus();
      await u.keyboard("{Enter}");
      expect(input()).toHaveValue("02:00");
      await u.click(within(c).getByRole("button", { name: "취소" }));
      expect(within(c).getByRole("button", { name: "시각 바꾸기" })).toHaveFocus();
      expect(sent(calls, "PUT", PATH)).toEqual([]);

      await u.keyboard("{Enter}");
      fireEvent.change(input(), { target: { value: "" } });
      expect(within(c).getByRole("button", { name: "저장" })).toBeDisabled();
      fireEvent.change(input(), { target: { value: "17:10" } });
      await u.keyboard("{Enter}");
      expect(await screen.findByText("매일 17:10에 백업해요. 오늘은 10분 안에 한 번 해요.")).toBeInTheDocument();
      expect(sent(calls, "PUT", PATH)).toEqual([{ from: "02:00", at: "17:10" }]);
      expect(c).toHaveTextContent("매일 17:10에 메인 PC가 백업해요.");
      expect(within(c).getByRole("button", { name: "시각 바꾸기" })).toHaveFocus();
    });

    it("상태를 새로 받지 못하면 지난번에 본 것이라고 알리고, 다시 불러올 수 있다", async () => {
      const u = userEvent.setup();
      let down = false;
      base({ [`GET ${PATH}`]: () => (down ? { status: 500, body: { error: "SERVER_ERROR", message: "서버 오류가 났어요." } } : { body: autoBackup({ state: "running" }) }) });
      const { qc } = renderApp("/admin/data");
      const c = await card();
      await within(c).findByText("자동 백업을 하고 있어요. 메인 PC를 끄지 마세요.");
      expect(within(c).queryByRole("alert")).not.toBeInTheDocument();
      down = true;
      await act(() => qc.refetchQueries({ queryKey: ["admin", "backup", "schedule"] }));
      expect(await within(c).findByRole("alert")).toHaveTextContent("지금 상태를 불러오지 못했어요. 위는 지난번에 본 것이에요.");
      expect(within(c).getByText("자동 백업을 하고 있어요. 메인 PC를 끄지 마세요.")).toBeInTheDocument();
      down = false;
      await u.click(within(c).getByRole("button", { name: "다시 불러오기" }));
      await waitFor(() => expect(within(c).queryByRole("alert")).not.toBeInTheDocument());
    });

    it("그사이 다른 책임자가 바꿨으면 알리고 바뀐 시각을 보인다", async () => {
      const u = userEvent.setup();
      let at = "02:00";
      base({
        [`GET ${PATH}`]: () => ({ body: autoBackup({ at }) }),
        [`PUT ${PATH}`]: () => {
          at = "18:00";
          return { status: 409, body: { error: "STALE", message: "다른 책임자가 먼저 시각을 바꿨어요. 바뀐 시각을 보고 다시 하세요." } };
        },
      });
      renderApp("/admin/data");
      const c = await card();
      await u.click(await within(c).findByRole("button", { name: "시각 바꾸기" }));
      fireEvent.change(within(c).getByLabelText("백업할 시각"), { target: { value: "17:10" } });
      await u.click(within(c).getByRole("button", { name: "저장" }));
      expect(await screen.findByText("다른 책임자가 먼저 시각을 바꿨어요. 바뀐 시각을 보고 다시 하세요.")).toBeInTheDocument();
      await waitFor(() => expect(c).toHaveTextContent("매일 18:00에 메인 PC가 백업해요."));
    });

    it("저장하지 못하면 적던 시각을 그대로 둔다", async () => {
      const u = userEvent.setup();
      base({ [`PUT ${PATH}`]: () => ({ status: 500, body: { error: "SERVER_ERROR", message: "서버 오류가 났어요." } }) });
      renderApp("/admin/data");
      const c = await card();
      await u.click(await within(c).findByRole("button", { name: "시각 바꾸기" }));
      fireEvent.change(within(c).getByLabelText("백업할 시각"), { target: { value: "17:10" } });
      await u.click(within(c).getByRole("button", { name: "저장" }));
      expect(await screen.findByText(/시각을 바꾸지 못했어요\./)).toBeInTheDocument();
      expect(within(c).getByLabelText("백업할 시각")).toHaveValue("17:10");
    });

    it("자동 백업이 없는 서버에는 시각 대신 꺼져 있다고 하고 켜는 법을 알린다", async () => {
      base({ [`GET ${PATH}`]: () => ({ body: autoBackup({ at: null, state: "off", last: null }) }) });
      renderApp("/admin/data");
      const c = await card();
      expect(await within(c).findByText("메인 PC에 자동 백업이 설정되어 있지 않아요.")).toBeInTheDocument();
      expect(within(c).getByText(/BACKUP_DIR/)).toBeInTheDocument();
      expect(within(c).queryByRole("button")).not.toBeInTheDocument();
      expect(c).not.toHaveTextContent("에 메인 PC가 백업해요");
    });
  });

  it("전체 백업은 암호를 확인한 뒤 파일로 받는다", async () => {
    const u = userEvent.setup();
    const click = downloads();
    const calls = base({
      "POST /api/admin/backup/export": () => ({
        raw: new Response(new Uint8Array(2048), {
          status: 200,
          headers: { "Content-Type": "application/octet-stream", "Content-Disposition": 'attachment; filename="foodbank-pos-backup-20261216-1030.posbak"' },
        }),
      }),
    });
    renderApp("/admin/data");
    const pw = await screen.findByLabelText("암호 8자 이상");
    const submit = screen.getByRole("button", { name: "백업 파일 내려받기" });
    await u.type(pw, "short");
    await u.click(submit);
    expect(await screen.findByText("암호는 8자 이상으로 정하세요.")).toBeInTheDocument();
    expect(pw).toHaveFocus();
    await u.type(pw, "-enough");
    await u.type(screen.getByLabelText("암호 다시"), "different");
    await u.click(submit);
    expect(await screen.findByText("두 암호가 달라요.")).toBeInTheDocument();
    expect(screen.getByLabelText("암호 다시")).toHaveFocus();
    expect(sent(calls, "POST", "/api/admin/backup/export")).toEqual([]);

    await u.clear(screen.getByLabelText("암호 다시"));
    await u.type(screen.getByLabelText("암호 다시"), "short-enough");
    await u.click(submit);
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(sent(calls, "POST", "/api/admin/backup/export")).toEqual([{ password: "short-enough" }]);
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe("foodbank-pos-backup-20261216-1030.posbak");
    expect(await screen.findByText(/전체 백업 파일\(2KB\)을 내려받았어요/)).toBeInTheDocument();
  });

  it("전체 백업이 실패하면 서버가 준 안내를 보인다", async () => {
    const u = userEvent.setup();
    base({ "POST /api/admin/backup/export": () => ({ status: 503, body: { error: "BACKUP_UNAVAILABLE", message: "메인 PC에서 pg_dump를 찾지 못했어요." } }) });
    renderApp("/admin/data");
    await u.type(await screen.findByLabelText("암호 8자 이상"), "long-password");
    await u.type(screen.getByLabelText("암호 다시"), "long-password");
    await u.click(screen.getByRole("button", { name: "백업 파일 내려받기" }));
    expect(await screen.findByText("메인 PC에서 pg_dump를 찾지 못했어요.")).toBeInTheDocument();
  });
});

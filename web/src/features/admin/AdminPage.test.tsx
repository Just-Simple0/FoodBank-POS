import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminUser, Approval, AuditLog, UpdateInfo } from "../../api/admin";
import type { ProvisionRow } from "../../api/stats";
import { me } from "../../test/fixtures";
import { renderApp } from "../../test/render";

// 모두 지어낸 가짜 데이터.
afterEach(() => {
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

const user = (over: Partial<AdminUser>): AdminUser => ({
  id: 1,
  login: "kim.manager@example.com",
  displayName: "김관리",
  role: "manager",
  status: "active",
  approvedAt: "2026-11-01T00:00:00.000Z",
  createdAt: "2026-11-01T00:00:00.000Z",
  lastSeenAt: "2026-12-16T01:00:00.000Z",
  activeDevices: 1,
  mainPcOnly: false,
  sharedAccount: false,
  pin: { set: false, mustChange: false, locked: false },
  ...over,
});

const USERS = [
  user({}),
  user({ id: 2, login: "lee.staff@example.com", displayName: "이사무", role: "staff" }),
  user({ id: 3, login: "park.staff@example.com", displayName: "박사무", role: "staff" }),
  user({ id: 4, login: "new.person@example.com", displayName: null, role: "staff", status: "pending", approvedAt: null, activeDevices: 0 }),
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
  data: { user_id: 2, role: ["staff", "manager"], status: ["active", "active"] },
  source: "app",
  ...over,
});

const zeroCounts = { provisions: 0, visits: 0, approvals: 0, auditLogs: 0, loginEvents: 0, notifications: 0, deletedRequests: 0 };
const counters = { rolesChanged: 0, usersDisabled: 0, devicesRevoked: 0, usersApproved: 0 };

function base(extra: Record<string, Route> = {}) {
  return stub({
    "GET /api/me": () => ({ body: me() }),
    "GET /api/admin/notifications": () => ({ body: { notifications: [] } }),
    "GET /api/admin/summary": () => ({ body: { pendingUsers: 1, pendingApprovals: 2, openNotifications: 120 } }),
    "GET /api/admin/users": () => ({ body: { users: USERS } }),
    "GET /api/admin/counters": () => ({ body: { today: { ...counters, rolesChanged: 2 }, week: { ...counters, usersApproved: 5 } } }),
    "GET /api/admin/audit-logs": () => ({ body: { logs: [], next: null } }),
    "GET /api/admin/approvals": () => ({ body: { approvals: [] } }),
    "GET /api/admin/cleanup/records": () => ({ body: { cutoff: "2023-12-16", counts: zeroCounts, phrase: "DELETE-DATA" } }),
    "GET /api/admin/cleanup/customers": () => ({ body: { cutoff: "2023-12-16", total: 0, customers: [] } }),
    ...extra,
  });
}

const sent = (calls: ReturnType<typeof stub>, method: string, path: string) =>
  calls.filter((c) => (c.init?.method ?? "GET") === method && c.url.pathname === path).map((c) => (c.init?.body ? JSON.parse(String(c.init.body)) : undefined));

describe("관리 화면 탭", () => {
  it("탭마다 기다리는 건수를 보이고, 탭은 주소에 남는다", async () => {
    const u = userEvent.setup();
    base();
    const { router } = renderApp("/admin");
    const tabs = await screen.findByRole("tablist", { name: "관리 화면 고르기" });
    expect(await within(tabs).findByRole("tab", { name: "사용자 관리 대기 1건" })).toHaveAttribute("aria-selected", "true");
    expect(within(tabs).getByRole("tab", { name: "승인 요청 대기 2건" })).toBeInTheDocument();
    expect(within(tabs).getByRole("tab", { name: "알림 확인 안 한 알림 99+건" })).toBeInTheDocument();
    await u.click(within(tabs).getByRole("tab", { name: /승인 요청/ }));
    await u.keyboard("{Enter}");
    await waitFor(() => expect(router.state.location.search).toBe("?tab=approvals"));
    await u.click(within(tabs).getByRole("tab", { name: /사용자 관리/ }));
    await u.keyboard("{Enter}");
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("사무직은 들어오지 못한다", async () => {
    stub({
      "GET /api/me": () => ({ body: me({ user: { id: 2, login: "lee.staff@example.com", displayName: "이사무", role: "staff", status: "active", pinSet: false, mainPcOnly: false } }) }),
      "GET /api/admin/notifications": () => ({ body: { notifications: [] } }),
    });
    renderApp("/admin");
    expect(await screen.findByText(/관리직만/)).toBeInTheDocument();
    expect(screen.queryByRole("tablist", { name: "관리 화면 고르기" })).not.toBeInTheDocument();
  });
});

describe("사용자 관리", () => {
  it("변동 카드와 계정 목록, 승인 대기 계정은 고른 역할로 승인한다", async () => {
    const u = userEvent.setup();
    const calls = base({ "POST /api/admin/users/4/approve": () => ({ body: { user: user({ id: 4, status: "active" }) } }) });
    renderApp("/admin");
    const today = await screen.findByRole("heading", { name: "오늘 변동" });
    await waitFor(() => expect(within(today.parentElement!).getByText("역할 변경").nextSibling).toHaveTextContent("2"));
    const table = await screen.findByRole("table", { name: "계정 목록" });
    expect(await within(table).findByText("(나)")).toBeInTheDocument();
    // 승인 대기 계정은 고를 수 없다
    expect(within(table).queryByRole("checkbox", { name: "new.person@example.com 고르기" })).not.toBeInTheDocument();
    await u.selectOptions(within(table).getByRole("combobox", { name: "new.person@example.com 역할" }), "manager");
    await u.click(within(table).getByRole("button", { name: "승인" }));
    await waitFor(() => expect(sent(calls, "POST", "/api/admin/users/4/approve")).toEqual([{ role: "manager" }]));
    expect(await screen.findByText(/관리직으로 승인했어요/)).toBeInTheDocument();
  });

  it("역할을 고르면 저장 단추가 나오고, 본인을 사무직으로 내리면 한 번 더 묻는다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "PATCH /api/admin/users/2": () => ({ body: { user: user({ id: 2, role: "manager" }) } }),
      "PATCH /api/admin/users/1": () => ({ body: { user: user({ role: "staff" }) } }),
    });
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "계정 목록" });
    await u.selectOptions(await within(table).findByRole("combobox", { name: "이사무 역할" }), "manager");
    await u.click(within(table).getByRole("button", { name: "저장" }));
    await waitFor(() => expect(sent(calls, "PATCH", "/api/admin/users/2")).toEqual([{ role: "manager" }]));

    await u.selectOptions(within(table).getByRole("combobox", { name: "김관리 역할" }), "staff");
    await u.click(within(table).getByRole("button", { name: "저장" }));
    const ask = await screen.findByRole("alertdialog", { name: "본인 역할 바꾸기" });
    expect(sent(calls, "PATCH", "/api/admin/users/1")).toEqual([]);
    await u.click(within(ask).getByRole("button", { name: "본인 역할 바꾸기" }));
    await waitFor(() => expect(sent(calls, "PATCH", "/api/admin/users/1")).toEqual([{ role: "staff" }]));
  });

  it("고른 계정을 한꺼번에 사용 중지하고(본인은 맨 뒤), 처리 못 한 계정에서 멈춘다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "PATCH /api/admin/users/2": () => ({ body: { user: user({ id: 2, status: "disabled" }) } }),
      "PATCH /api/admin/users/3": () => ({ status: 409, body: { error: "CONFLICT", message: "그사이 다른 사람이 바꿨어요." } }),
    });
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "계정 목록" });
    await within(table).findByText("박사무");
    await u.click(within(table).getByRole("checkbox", { name: "보이는 계정 모두 고르기" }));
    const bar = screen.getByRole("region", { name: "고른 계정 한꺼번에 바꾸기" });
    expect(bar).toHaveTextContent("3명 고름");
    await u.click(within(bar).getByRole("button", { name: "사용 중지" }));
    const ask = await screen.findByRole("alertdialog", { name: "3명 사용 중지 (본인 포함)" });
    await u.click(within(ask).getByRole("button", { name: "그래도 사용 중지" }));
    // 멈춘 이유는 확인 창 안에 뜨고, 창은 열려 있다
    expect(await within(ask).findByRole("alert")).toHaveTextContent("1명 처리한 뒤 멈췄어요. 박사무: 그사이 다른 사람이 바꿨어요.");
    expect(sent(calls, "PATCH", "/api/admin/users/2")).toEqual([{ status: "disabled" }]);
    // 멈춘 뒤 다음 계정(본인)은 건드리지 않는다
    expect(sent(calls, "PATCH", "/api/admin/users/1")).toEqual([]);
  });

  it("이미 그 상태인 계정은 건너뛰고, 모두 그렇다면 알려만 준다", async () => {
    const u = userEvent.setup();
    const calls = base();
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "계정 목록" });
    await u.click(await within(table).findByRole("checkbox", { name: "이사무 고르기" }));
    await u.click(within(table).getByRole("checkbox", { name: "박사무 고르기" }));
    const bar = screen.getByRole("region", { name: "고른 계정 한꺼번에 바꾸기" });
    await u.click(within(bar).getByRole("button", { name: "사용 재개" }));
    expect(await screen.findByText("고른 계정은 모두 이미 사용 중 상태예요.")).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    // 찾기 조건을 바꾸면 고른 것이 풀린다
    await u.type(screen.getByRole("searchbox", { name: "이름이나 로그인으로 찾기" }), "박");
    expect(screen.queryByRole("region", { name: "고른 계정 한꺼번에 바꾸기" })).not.toBeInTheDocument();
    expect(calls.some((c) => c.init?.method === "PATCH")).toBe(false);
  });

  it("기기 창에서 기기를 해제한다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "GET /api/admin/users/2/devices": () => ({
        body: {
          devices: [
            { id: 5, name: "office-desk-2", os: "windows", status: "active", firstSeen: "2026-11-01T00:00:00.000Z", lastSeen: "2026-12-16T01:00:00.000Z", revokedAt: null, blocked: false },
          ],
        },
      }),
      "POST /api/admin/devices/5/revoke": () => ({ body: { device: {} } }),
    });
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "계정 목록" });
    await u.click(await within(table).findByRole("button", { name: "이사무 기기 보기 (등록 1대)" }));
    const dialog = await screen.findByRole("dialog", { name: "이사무의 기기" });
    await u.click(await within(dialog).findByRole("button", { name: "office-desk-2 해제" }));
    const ask = await screen.findByRole("alertdialog", { name: "office-desk-2 해제" });
    await u.click(within(ask).getByRole("button", { name: "기기 해제" }));
    await waitFor(() => expect(calls.some((c) => c.init?.method === "POST" && c.url.pathname === "/api/admin/devices/5/revoke")).toBe(true));
  });
});

describe("메인 PC와 PIN", () => {
  it("메인 PC 전용 직원을 이름과 임시 PIN으로 추가하고, 같은 이름이면 그 칸에 알린다", async () => {
    const u = userEvent.setup();
    let taken = true;
    const calls = base({
      "POST /api/admin/users": () =>
        taken
          ? ((taken = false), { status: 409, body: { error: "NAME_TAKEN", message: "같은 이름의 계정이 이미 있어요. 구별되게 적어 주세요." } })
          : { status: 201, body: { user: user({ id: 9, login: null, mainPcOnly: true, displayName: "박전용", role: "staff" }) } },
    });
    renderApp("/admin");
    await screen.findByRole("table", { name: "계정 목록" });
    await u.click(screen.getByRole("button", { name: "메인 PC 전용 직원 추가" }));
    const dialog = await screen.findByRole("dialog", { name: "메인 PC 전용 직원 추가" });
    await u.click(within(dialog).getByRole("button", { name: "추가" }));
    expect(within(dialog).getByText("이름을 적으세요.")).toBeInTheDocument();
    expect(sent(calls, "POST", "/api/admin/users")).toEqual([]);

    await u.type(within(dialog).getByLabelText("이름"), " 박전용 ");
    await u.type(within(dialog).getByLabelText("임시 PIN"), "333333");
    await u.click(within(dialog).getByRole("button", { name: "추가" }));
    expect(await within(dialog).findByText("같은 이름의 계정이 이미 있어요. 구별되게 적어 주세요.")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("이름")).toHaveFocus();
    await u.click(within(dialog).getByRole("button", { name: "추가" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "메인 PC 전용 직원 추가" })).not.toBeInTheDocument());
    expect(sent(calls, "POST", "/api/admin/users")).toEqual([
      { name: "박전용", role: "staff", pin: "333333" },
      { name: "박전용", role: "staff", pin: "333333" },
    ]);
  });

  it("PIN 상태를 보이고, 임시 PIN을 주거나 잠금을 푼다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "GET /api/admin/users": () => ({
        body: {
          users: [
            user({}),
            user({ id: 2, login: "lee.staff@example.com", displayName: "이사무", role: "staff", pin: { set: true, mustChange: false, locked: true } }),
            user({ id: 9, login: null, mainPcOnly: true, displayName: "박전용", role: "staff", activeDevices: 0, pin: { set: true, mustChange: true, locked: false } }),
          ],
        },
      }),
      "POST /api/admin/users/2/pin/unlock": () => ({ body: { ok: true } }),
      "POST /api/admin/users/9/pin": () => ({ body: { ok: true } }),
    });
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "계정 목록" });
    const lee = (await within(table).findByText("이사무")).closest("tr")!;
    expect(within(lee).getByText("잠김")).toBeInTheDocument();
    const park = within(table).getByText("박전용").closest("tr")!;
    expect(within(park).getByText("메인 PC 전용")).toBeInTheDocument();
    expect(within(park).getByText("임시 PIN", { selector: "span" })).toBeInTheDocument();
    expect(within(park).queryByRole("button", { name: /기기 보기/ })).not.toBeInTheDocument();

    await u.click(within(lee).getByRole("button", { name: "잠금 풀기" }));
    await waitFor(() => expect(sent(calls, "POST", "/api/admin/users/2/pin/unlock")).toHaveLength(1));

    await u.click(within(park).getByRole("button", { name: "박전용에게 임시 PIN 주기" }));
    const dialog = await screen.findByRole("dialog", { name: "박전용에게 임시 PIN 주기" });
    await u.click(within(dialog).getByRole("button", { name: "무작위로" }));
    const value = (within(dialog).getByLabelText("임시 PIN") as HTMLInputElement).value;
    expect(value).toMatch(/^\d{6}$/);
    await u.click(within(dialog).getByRole("button", { name: "임시 PIN 주기" }));
    await waitFor(() => expect(sent(calls, "POST", "/api/admin/users/9/pin")).toEqual([{ pin: value }]));
  });

  it("기기 창에서 메인 PC의 사무실 계정을 공용 계정으로 정한다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "GET /api/admin/users/2/devices": () => ({
        body: {
          devices: [
            { id: 5, name: "office-main", os: "windows", status: "active", firstSeen: "2026-11-01T00:00:00.000Z", lastSeen: "2026-12-16T01:00:00.000Z", revokedAt: null, blocked: false },
          ],
        },
      }),
      "POST /api/admin/users/2/shared": () => ({ body: { user: {} } }),
    });
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "계정 목록" });
    await u.click(await within(table).findByRole("button", { name: "이사무 기기 보기 (등록 1대)" }));
    const dialog = await screen.findByRole("dialog", { name: "이사무의 기기" });
    await u.click(within(within(dialog).getByRole("region", { name: "공용 계정" })).getByRole("button", { name: "공용 계정으로 정하기" }));
    const ask = await screen.findByRole("alertdialog", { name: "이사무을(를) 공용 계정으로 정할까요?" });
    await u.click(within(ask).getByRole("button", { name: "공용 계정으로 정하기" }));
    await waitFor(() => expect(sent(calls, "POST", "/api/admin/users/2/shared")).toEqual([{ shared: true }]));
  });

  it("공용 계정은 표시하고, 역할은 바꿀 수 없고 PIN 칸은 비운다", async () => {
    base({ "GET /api/admin/users": () => ({ body: { users: [user({ id: 2, displayName: "사무실 공용", login: "office@example.com", sharedAccount: true })] } }) });
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "계정 목록" });
    expect(await within(table).findByText("공용 계정")).toBeInTheDocument();
    expect(within(table).getByRole("combobox", { name: "사무실 공용 역할" })).toBeDisabled();
    expect(within(table).queryByRole("button", { name: "사무실 공용에게 임시 PIN 주기" })).toBeNull();
  });

  it("역할을 한꺼번에 관리직으로 바꿀 때 공용 계정은 빼고 알린다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "GET /api/admin/users": () => ({
        body: {
          users: [
            user({ id: 2, displayName: "사무실 공용", login: "office@example.com", role: "staff", sharedAccount: true }),
            user({ id: 4, displayName: "박사무", login: "park.staff@example.com", role: "staff" }),
          ],
        },
      }),
      "PATCH /api/admin/users/4": () => ({ body: { user: user({ id: 4, displayName: "박사무", login: "park.staff@example.com", role: "manager" }) } }),
    });
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "계정 목록" });
    await u.click(await within(table).findByRole("checkbox", { name: "사무실 공용 고르기" }));
    await u.click(within(table).getByRole("checkbox", { name: "박사무 고르기" }));
    const bar = screen.getByRole("region", { name: "고른 계정 한꺼번에 바꾸기" });
    await u.selectOptions(within(bar).getByLabelText("역할"), "manager");
    await u.click(within(bar).getByRole("button", { name: "역할 적용" }));
    expect(await screen.findByText("공용 계정 1개는 사무직으로만 둘 수 있어 뺐어요.")).toBeInTheDocument();
    await waitFor(() => expect(sent(calls, "PATCH", "/api/admin/users/4")).toEqual([{ role: "manager" }]));
    expect(sent(calls, "PATCH", "/api/admin/users/2")).toEqual([]);
  });

  it("내 계정과 관리직 계정에는 공용 계정 버튼이 없다", async () => {
    const u = userEvent.setup();
    base({
      "GET /api/admin/users": () => ({ body: { users: [user({}), user({ id: 3, login: "choi.manager@example.com", displayName: "최관리" })] } }),
      "GET /api/admin/users/1/devices": () => ({ body: { devices: [] } }),
      "GET /api/admin/users/3/devices": () => ({ body: { devices: [] } }),
    });
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "계정 목록" });
    for (const name of ["김관리", "최관리"]) {
      await u.click(await within(table).findByRole("button", { name: `${name} 기기 보기 (등록 1대)` }));
      const dialog = await screen.findByRole("dialog", { name: `${name}의 기기` });
      expect(within(dialog).queryByRole("button", { name: "공용 계정으로 정하기" })).toBeNull();
      if (name === "최관리") expect(within(dialog).getByText(/관리직 계정은 공용 계정이 될 수 없어요/)).toBeInTheDocument();
      await u.click(within(dialog).getAllByRole("button", { name: "닫기" }).at(-1)!);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
  });
});

describe("감사 로그", () => {
  it("조건으로 찾고, 더 보기는 마지막 기록 앞부터 받는다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "GET /api/admin/audit-logs": (url) =>
        url.searchParams.get("before") ? { body: { logs: [log(3, { type: "user_approved", data: { user_id: 4, role: "staff" } })], next: null } } : { body: { logs: [log(9)], next: 9 } },
    });
    renderApp("/admin");
    const table = await screen.findByRole("table", { name: "감사 로그" });
    expect(await within(table).findByText("역할 사무직 → 관리직")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "50개 더 보기" }));
    expect(await within(table).findByText("계정 승인")).toBeInTheDocument();
    expect(calls.at(-1)!.url.searchParams.get("before")).toBe("9");

    const form = screen.getByRole("search", { name: "감사 로그 찾기" });
    await u.selectOptions(within(form).getByRole("combobox", { name: "종류" }), "accounts");
    await u.selectOptions(within(form).getByRole("combobox", { name: "검색 대상" }), "target");
    await u.type(within(form).getByRole("searchbox", { name: "이름이나 로그인" }), " 이사무 ");
    await u.click(within(form).getByRole("button", { name: "조회" }));
    await waitFor(() => {
      const last = calls.filter((c) => c.url.pathname === "/api/admin/audit-logs").at(-1)!;
      expect(Object.fromEntries(last.url.searchParams)).toEqual({ group: "accounts", q: "이사무", who: "target" });
    });
  });
});

describe("승인 요청", () => {
  it("요청을 보고 승인하며, 같은 고객이 있으면 다시 묻고 그래도 승인한다", async () => {
    const u = userEvent.setup();
    let tries = 0;
    const calls = base({
      "GET /api/admin/approvals": (url) => ({ body: { approvals: url.searchParams.get("status") === "pending" ? [approval({})] : [] } }),
      "POST /api/admin/approvals/11/approve": () =>
        ++tries === 1 ? { status: 409, body: { error: "DUPLICATE", message: "같은 고객이 있어요." } } : { body: { approval: approval({ status: "approved" }) } },
    });
    renderApp("/admin?tab=approvals");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    expect(await within(table).findByText("박구름 (1948. 3. 12.)")).toBeInTheDocument();
    expect(within(table).getByText("새 고객 · 지원")).toBeInTheDocument();
    expect(within(table).getByText("이사무")).toBeInTheDocument();
    await u.click(within(table).getByRole("button", { name: "고객 등록(박구름 (1948. 3. 12.)) 승인" }));
    await u.click(within(await screen.findByRole("alertdialog", { name: "승인 확인" })).getByRole("button", { name: "승인" }));
    const again = await screen.findByRole("alertdialog", { name: "같은 고객이 이미 있어요" });
    await u.click(within(again).getByRole("button", { name: "그래도 승인" }));
    await waitFor(() => expect(sent(calls, "POST", "/api/admin/approvals/11/approve")).toEqual([{ allowDuplicate: false }, { allowDuplicate: true }]));
    expect(await screen.findByText("승인했어요.")).toBeInTheDocument();
  });

  it("고른 요청을 하나씩 거부하다 실패하면 멈춘다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "GET /api/admin/approvals": () => ({
        body: {
          approvals: [
            approval({}),
            approval({ id: 12, type: "customer_delete", targetId: 3, payload: { version: "1", name: "김하늘", birth: "1950-01-02" }, target: { name: "김하늘", birth: "1950-01-02" } }),
            approval({ id: 13, payload: { customer: { name: "최바다", birth: null, status: "지원" } } }),
          ],
        },
      }),
      "POST /api/admin/approvals/11/reject": () => ({ body: { approval: approval({ status: "rejected" }) } }),
      "POST /api/admin/approvals/12/reject": () => ({ status: 409, body: { error: "APPROVAL_DECIDED", message: "이미 처리된 요청이에요." } }),
    });
    renderApp("/admin?tab=approvals");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await within(table).findByText("최바다");
    await u.click(within(table).getByRole("checkbox", { name: "요청 모두 고르기" }));
    await u.click(screen.getByRole("button", { name: "고른 요청 거부" }));
    const ask = await screen.findByRole("alertdialog", { name: "일괄 거부" });
    await u.click(within(ask).getByRole("button", { name: "3건 거부" }));
    expect(await screen.findByText(/1건 처리한 뒤 멈췄어요\. 고객 삭제\(김하늘 \(1950\. 1\. 2\.\)\): 이미 처리된 요청이에요\. 다시 누르면 남은 것부터 이어 해요\./)).toBeInTheDocument();
    expect(calls.some((c) => c.url.pathname === "/api/admin/approvals/13/reject")).toBe(false);
  });

  it("멈춘 일괄 처리는 다시 누르면 처리한 요청은 건너뛰고 남은 것부터 한다", async () => {
    const u = userEvent.setup();
    let fail = true;
    const calls = base({
      "GET /api/admin/approvals": () => ({ body: { approvals: [approval({}), approval({ id: 12, payload: { customer: { name: "최바다", birth: null, status: "지원" } } })] } }),
      "POST /api/admin/approvals/11/reject": () => ({ body: { approval: approval({ status: "rejected" }) } }),
      "POST /api/admin/approvals/12/reject": () => (fail ? { status: 503, body: { error: "DB_UNAVAILABLE", message: "잠시 뒤 다시 해 주세요." } } : { body: { approval: approval({ id: 12, status: "rejected" }) } }),
    });
    renderApp("/admin?tab=approvals");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await within(table).findByText("최바다");
    await u.click(within(table).getByRole("checkbox", { name: "요청 모두 고르기" }));
    await u.click(screen.getByRole("button", { name: "고른 요청 거부" }));
    const ask = await screen.findByRole("alertdialog", { name: "일괄 거부" });
    await u.click(within(ask).getByRole("button", { name: "2건 거부" }));
    expect(await within(ask).findByRole("alert")).toHaveTextContent("1건 처리한 뒤 멈췄어요.");
    fail = false;
    await u.click(within(ask).getByRole("button", { name: "2건 거부" }));
    await waitFor(() => expect(sent(calls, "POST", "/api/admin/approvals/12/reject")).toHaveLength(2));
    expect(sent(calls, "POST", "/api/admin/approvals/11/reject")).toHaveLength(1);
  });

  it("고객 수정 요청은 승인 창에 바뀌는 칸을 모두 보인다", async () => {
    const u = userEvent.setup();
    const changes = Object.fromEntries(
      ["name", "address", "phonePrimary", "note", "region1", "category"].map((k) => [k, { from: `예전 ${k}`, to: `새 ${k}` }]),
    );
    base({
      "GET /api/admin/approvals": () => ({
        body: { approvals: [approval({ type: "customer_update", targetId: 3, payload: { version: "1" }, changes, target: { name: "김하늘", birth: null } })] },
      }),
    });
    renderApp("/admin?tab=approvals");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await u.click(await within(table).findByRole("button", { name: "고객 수정(김하늘) 승인" }));
    const ask = await screen.findByRole("alertdialog", { name: "승인 확인" });
    expect(ask).toHaveTextContent("이름: 예전 name → 새 name");
    expect(ask).toHaveTextContent("이용자분류: 예전 category → 새 category");
  });

  it("일괄 승인 창에도 고객 수정 요청마다 바뀌는 칸을 모두 보인다", async () => {
    const u = userEvent.setup();
    const changes = Object.fromEntries(["name", "address", "phonePrimary", "note", "region1", "category"].map((k) => [k, { from: `예전 ${k}`, to: `새 ${k}` }]));
    base({
      "GET /api/admin/approvals": () => ({
        body: { approvals: [approval({}), approval({ id: 12, type: "customer_update", targetId: 3, payload: { version: "1" }, changes, target: { name: "김하늘", birth: null } })] },
      }),
    });
    renderApp("/admin?tab=approvals");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await within(table).findByText("김하늘");
    await u.click(within(table).getByRole("checkbox", { name: "요청 모두 고르기" }));
    await u.click(screen.getByRole("button", { name: "고른 요청 승인" }));
    const box = within(await screen.findByRole("alertdialog", { name: "일괄 승인" })).getByLabelText("바뀌는 내용");
    expect(box).toHaveTextContent("고객 수정(김하늘)");
    expect(box).toHaveTextContent("이용자분류: 예전 category → 새 category");
    expect(box).not.toHaveTextContent("박구름");
  });

  it("목록을 불러오지 못하면 알리고 다시 불러온다", async () => {
    const u = userEvent.setup();
    let ok = false;
    base({
      "GET /api/admin/approvals": () => (ok ? { body: { approvals: [approval({})] } } : { status: 500, body: { error: "INTERNAL", message: "서버 오류" } }),
    });
    renderApp("/admin?tab=approvals");
    expect(await screen.findByText("승인 요청을(를) 불러오지 못했어요.")).toBeInTheDocument();
    ok = true;
    await u.click(screen.getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByText("박구름 (1948. 3. 12.)")).toBeInTheDocument();
  });

  it("처리한 요청은 상태를 바꿔 보고, 누가 언제 처리했는지 보인다", async () => {
    const u = userEvent.setup();
    base({
      "GET /api/admin/approvals": (url) => ({
        body: {
          approvals:
            url.searchParams.get("status") === "rejected"
              ? [approval({ status: "rejected", decidedBy: "kim.manager@example.com", decidedByName: "김관리", decidedAt: "2026-12-16T02:00:00.000Z", note: "이미 등록된 분이에요." })]
              : [],
        },
      }),
    });
    renderApp("/admin?tab=approvals");
    expect(await screen.findByText("기다리는 승인 요청이 없어요.")).toBeInTheDocument();
    await u.selectOptions(screen.getByRole("combobox", { name: "상태" }), "rejected");
    const table = screen.getByRole("table", { name: "승인 요청" });
    expect(await within(table).findByText(/김관리 · /)).toBeInTheDocument();
    expect(within(table).getByText("사유: 이미 등록된 분이에요.")).toBeInTheDocument();
    expect(within(table).queryByRole("button", { name: /승인$/ })).not.toBeInTheDocument();
  });

  it("거부할 때 적은 사유를 보내고, 일괄 거부는 고른 요청 모두에 같은 사유를 보낸다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "GET /api/admin/approvals": () => ({ body: { approvals: [approval({}), approval({ id: 12, payload: { customer: { name: "최바다", birth: null, status: "지원" } } })] } }),
      "POST /api/admin/approvals/11/reject": () => ({ body: { approval: approval({ status: "rejected" }) } }),
      "POST /api/admin/approvals/12/reject": () => ({ body: { approval: approval({ id: 12, status: "rejected" }) } }),
    });
    renderApp("/admin?tab=approvals");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await within(table).findByText("최바다");

    await u.click(within(table).getByRole("button", { name: /박구름.*거부$/ }));
    let ask = await screen.findByRole("alertdialog", { name: "거부 확인" });
    await u.type(within(ask).getByRole("textbox", { name: /거부 사유/ }), "  이미 등록된 분이에요. ");
    await u.click(within(ask).getByRole("button", { name: "거부" }));
    await waitFor(() => expect(sent(calls, "POST", "/api/admin/approvals/11/reject")).toEqual([{ note: "이미 등록된 분이에요." }]));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

    // 다음 창은 빈 사유로 열린다. 적지 않아도 거부된다.
    await u.click(within(table).getByRole("button", { name: /최바다.*거부$/ }));
    ask = await screen.findByRole("alertdialog", { name: "거부 확인" });
    expect(within(ask).getByRole("textbox", { name: /거부 사유/ })).toHaveValue("");
    await u.click(within(ask).getByRole("button", { name: "거부" }));
    await waitFor(() => expect(sent(calls, "POST", "/api/admin/approvals/12/reject")).toEqual([{ note: "" }]));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

    await u.click(within(table).getByRole("checkbox", { name: "요청 모두 고르기" }));
    await u.click(screen.getByRole("button", { name: "고른 요청 거부" }));
    ask = await screen.findByRole("alertdialog", { name: "일괄 거부" });
    await u.type(within(ask).getByRole("textbox", { name: /거부 사유/ }), "서류 확인 필요");
    await u.click(within(ask).getByRole("button", { name: "2건 거부" }));
    await waitFor(() => expect(sent(calls, "POST", "/api/admin/approvals/12/reject")).toHaveLength(2));
    expect(sent(calls, "POST", "/api/admin/approvals/11/reject").at(-1)).toEqual({ note: "서류 확인 필요" });
    expect(sent(calls, "POST", "/api/admin/approvals/12/reject").at(-1)).toEqual({ note: "서류 확인 필요" });
  });

  it("승인 확인 창에는 거부 사유 칸이 없다", async () => {
    const u = userEvent.setup();
    base({ "GET /api/admin/approvals": () => ({ body: { approvals: [approval({})] } }) });
    renderApp("/admin?tab=approvals");
    const table = await screen.findByRole("table", { name: "승인 요청" });
    await u.click(await within(table).findByRole("button", { name: /박구름.*승인$/ }));
    const ask = await screen.findByRole("alertdialog", { name: "승인 확인" });
    expect(within(ask).queryByRole("textbox")).not.toBeInTheDocument();
  });
});

describe("알림", () => {
  it("알림을 확인하고, 처리할 탭으로 간다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "GET /api/admin/notifications": () => ({
        body: { notifications: [{ id: 21, kind: "pending_user", detail: { user_id: 4 }, createdAt: "2026-12-16T01:00:00.000Z", resolvedBy: null, resolvedAt: null }] },
      }),
      "POST /api/admin/notifications/21/resolve": () => ({ body: { ok: true } }),
    });
    const { router } = renderApp("/admin?tab=notifications");
    expect(await screen.findByText(/new\.person@example\.com이\(가\) 처음 접속해/)).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: /알림 확인$/ }));
    await waitFor(() => expect(calls.some((c) => c.url.pathname === "/api/admin/notifications/21/resolve")).toBe(true));
    await u.click(screen.getByRole("button", { name: "사용자 관리로" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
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
    renderApp("/admin?tab=notifications");
    expect(await screen.findByText("새 버전 있음")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "0.2.0으로 업데이트" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(calls.some((c) => c.init?.method === "POST" && c.url.pathname === "/api/admin/update")).toBe(false);
    await u.click(within(dialog).getByRole("button", { name: "업데이트 시작" }));
    expect(await screen.findByText(/0\.2\.0으로 업데이트하는 중이에요/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "0.2.0으로 업데이트" })).toBeDisabled();
  });

  it("설치 파일로 깐 메인 PC가 아니면 안내만 하고 버튼을 두지 않는다", async () => {
    base({ "GET /api/admin/update": () => ({ body: info({ mode: "unavailable" }) }) });
    renderApp("/admin?tab=notifications");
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
    renderApp("/admin?tab=notifications");
    expect(await screen.findByRole("alert")).toHaveTextContent("업데이트를 하지 못했어요: 새 버전이 켜지지 않아 되돌렸어요.");
    expect(screen.getByText("최신이에요")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "지금 확인" }));
    await waitFor(() => expect(calls.some((c) => c.url.pathname === "/api/admin/update/check")).toBe(true));
  });

  it("업데이트를 모르는 서버(404)면 숨긴다", async () => {
    base();
    renderApp("/admin?tab=notifications");
    expect(await screen.findByText("확인할 알림이 없어요.")).toBeInTheDocument();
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

  it("기본 기간으로 제공 내역과 방문 기록을 엑셀로 받는다", async () => {
    const u = userEvent.setup();
    const click = downloads();
    const calls = base({
      "GET /api/stats/provisions/export": () => ({ body: { provisions: [prov] } }),
      "GET /api/admin/backup/visits": () => ({ body: { visits: [] } }),
    });
    renderApp("/admin?tab=data");
    const from = (await screen.findByLabelText("시작일")) as HTMLInputElement;
    const to = screen.getByLabelText("끝일") as HTMLInputElement;
    expect(from.value).toMatch(/^\d{4}-03-01$/);
    expect(to.value).toMatch(/^\d{4}-02-2[89]$/);
    await u.click(screen.getByRole("button", { name: "제공 내역 백업" }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    const exp = calls.find((c) => c.url.pathname === "/api/stats/provisions/export")!;
    expect(exp.url.searchParams.get("from")).toBe(from.value);
    expect(exp.url.searchParams.get("to")).toBe(to.value);
    expect(exp.url.searchParams.get("dir")).toBe("asc");
    expect(await screen.findByText("제공 내역 1건을 엑셀로 내려받았어요.")).toBeInTheDocument();

    await u.click(screen.getByRole("button", { name: "방문 기록 백업" }));
    expect(await screen.findByText("이 기간에는 방문 기록이 없어요.")).toBeInTheDocument();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("시작일이 끝일보다 늦으면 받지 않는다", async () => {
    const u = userEvent.setup();
    base();
    renderApp("/admin?tab=data");
    const from = await screen.findByLabelText("시작일");
    await u.clear(from);
    await u.type(from, "2030-01-01");
    expect(await screen.findByText(/시작일이 끝일보다 늦을 수 없어요/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "제공 내역 백업" })).toBeDisabled();
  });

  it("3년 지난 기록은 확인 문구를 적어야 지울 수 있다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "GET /api/admin/cleanup/records": () => ({ body: { cutoff: "2023-12-16", counts: { ...zeroCounts, provisions: 4, visits: 6 }, phrase: "DELETE-DATA" } }),
      "POST /api/admin/cleanup/records": () => ({ body: { cutoff: "2023-12-16", deleted: { ...zeroCounts, provisions: 4, visits: 6 } } }),
    });
    renderApp("/admin?tab=data");
    expect(await screen.findByText("10")).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "기록 정리" });
    expect(button).toBeDisabled();
    await u.type(screen.getByLabelText("확인 문구 DELETE-DATA 입력"), "DELETE-DATA");
    await u.click(button);
    await u.click(within(await screen.findByRole("alertdialog", { name: "3년 지난 기록 정리" })).getByRole("button", { name: "영구 삭제" }));
    await waitFor(() => expect(sent(calls, "POST", "/api/admin/cleanup/records")).toEqual([{ cutoff: "2023-12-16", confirm: "DELETE-DATA" }]));
    expect(await screen.findByText(/정리했어요: 제공 4건, 방문 6건 등 모두 10건/)).toBeInTheDocument();
  });

  it("그사이 날짜가 바뀌어 기준일이 달라지면 창 안에 알리고 지우지 않는다", async () => {
    const u = userEvent.setup();
    let changed = false;
    const calls = base({
      "GET /api/admin/cleanup/records": () => ({
        body: changed
          ? { cutoff: "2023-12-17", counts: { ...zeroCounts, visits: 3 }, phrase: "DELETE-DATA" }
          : { cutoff: "2023-12-16", counts: { ...zeroCounts, visits: 2 }, phrase: "DELETE-DATA" },
      }),
      "POST /api/admin/cleanup/records": () => {
        changed = true;
        return { status: 409, body: { error: "CUTOFF_CHANGED", message: "날짜가 바뀌었어요. 새로 센 숫자를 보고 다시 하세요." } };
      },
    });
    renderApp("/admin?tab=data");
    await u.type(await screen.findByLabelText("확인 문구 DELETE-DATA 입력"), "DELETE-DATA");
    await u.click(screen.getByRole("button", { name: "기록 정리" }));
    const ask = await screen.findByRole("alertdialog", { name: "3년 지난 기록 정리" });
    await u.click(within(ask).getByRole("button", { name: "영구 삭제" }));
    expect(await within(ask).findByRole("alert")).toHaveTextContent("날짜가 바뀌었어요. 새로 센 숫자를 보고 다시 하세요.");
    // 뒤에서 새로 센 숫자가 와도 창은 처음 물은 기준일·건수를 그대로 보인다.
    expect(await screen.findByText("2023. 12. 17.")).toBeInTheDocument();
    expect(ask).toHaveTextContent("2023. 12. 16. 이전 기록 2건을 영구히 지워요.");
    expect(sent(calls, "POST", "/api/admin/cleanup/records")).toEqual([{ cutoff: "2023-12-16", confirm: "DELETE-DATA" }]);
    // 기준일이 바뀌었으니 적어 둔 확인 문구는 지워져, 새 건수를 보고 다시 적어야 한다.
    await u.click(within(ask).getByRole("button", { name: "취소" }));
    expect(screen.getByLabelText("확인 문구 DELETE-DATA 입력")).toHaveValue("");
    expect(screen.getByRole("button", { name: "기록 정리" })).toBeDisabled();
  });

  it("오래된 비활성 고객을 골라 지운다", async () => {
    const u = userEvent.setup();
    const calls = base({
      "GET /api/admin/cleanup/customers": () => ({
        body: {
          cutoff: "2023-12-16",
          total: 2,
          customers: [
            { id: 31, version: "v31", name: "정바람", birth: "1940-05-05", status: "중단", lastVisit: "2022-01-03", createdAt: "2020-01-01T00:00:00.000Z" },
            { id: 32, version: "v32", name: "한구슬", birth: null, status: "사망", lastVisit: null, createdAt: "2020-01-01T00:00:00.000Z" },
          ],
        },
      }),
      "POST /api/admin/cleanup/customers": () => ({ body: { deleted: 1, skipped: 0 } }),
    });
    renderApp("/admin?tab=data");
    const table = await screen.findByRole("table", { name: "오래된 비활성 고객" });
    expect(within(table).getByText("기록 없음")).toBeInTheDocument();
    await u.click(within(table).getByRole("checkbox", { name: "한구슬 고르기" }));
    await u.click(screen.getByRole("button", { name: "고른 1명 삭제" }));
    const ask = await screen.findByRole("alertdialog", { name: "고객 삭제" });
    expect(ask).toHaveTextContent("한구슬을(를) 지워요.");
    await u.click(within(ask).getByRole("button", { name: "삭제" }));
    await waitFor(() => expect(sent(calls, "POST", "/api/admin/cleanup/customers")).toEqual([{ cutoff: "2023-12-16", customers: [{ id: 32, version: "v32" }] }]));
    expect(await screen.findByText("1명을 지웠어요.")).toBeInTheDocument();
  });

  it("고른 뒤 목록이 새로 와 정보가 바뀐 고객은 고르기가 풀리고, 고를 때의 판으로 보낸다", async () => {
    const u = userEvent.setup();
    let round = 0;
    const row = (id: number, version: string, name: string) => ({ id, version, name, birth: null, status: "중단", lastVisit: null, createdAt: "2020-01-01T00:00:00.000Z" });
    const calls = base({
      "GET /api/admin/cleanup/customers": () => ({
        body: { cutoff: "2023-12-16", total: 2, customers: [row(31, round > 0 ? "v31-new" : "v31", "정바람"), row(32, "v32", "한구슬")] },
      }),
      "POST /api/admin/cleanup/customers": () => ({ body: { deleted: 1, skipped: 0 } }),
    });
    const { qc } = renderApp("/admin?tab=data");
    const table = await screen.findByRole("table", { name: "오래된 비활성 고객" });
    await u.click(within(table).getByRole("checkbox", { name: "고객 모두 고르기" }));
    expect(screen.getByRole("button", { name: "고른 2명 삭제" })).toBeInTheDocument();
    round = 1;
    await qc.invalidateQueries();
    expect(await screen.findByText(/고른 뒤 정보가 바뀌었거나 명단에서 빠진 1명은 고르기를 풀었어요/)).toBeInTheDocument();
    expect(within(table).getByRole("checkbox", { name: "정바람 고르기" })).not.toBeChecked();
    await u.click(screen.getByRole("button", { name: "고른 1명 삭제" }));
    await u.click(within(await screen.findByRole("alertdialog", { name: "고객 삭제" })).getByRole("button", { name: "삭제" }));
    await waitFor(() => expect(sent(calls, "POST", "/api/admin/cleanup/customers")).toEqual([{ cutoff: "2023-12-16", customers: [{ id: 32, version: "v32" }] }]));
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
    renderApp("/admin?tab=data");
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
    renderApp("/admin?tab=data");
    await u.type(await screen.findByLabelText("암호 8자 이상"), "long-password");
    await u.type(screen.getByLabelText("암호 다시"), "long-password");
    await u.click(screen.getByRole("button", { name: "백업 파일 내려받기" }));
    expect(await screen.findByText("메인 PC에서 pg_dump를 찾지 못했어요.")).toBeInTheDocument();
  });
});

import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActiveMe } from "../api/me";
import type { CustomerDetail, CustomerPage, CustomerView } from "../api/customers";
import { enterAs, lockNow, office, OFFICE_STAFF } from "../test/office";
import { stubAnimate } from "../test/motion";
import { renderApp } from "../test/render";
import { markPinLocked, resetPinLocal } from "./pinLocal";

// 잠갔다 돌아오기(app/desk.ts). 모두 지어낸 가짜 데이터.
afterEach(() => {
  resetPinLocal();
  toast.dismiss();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const cust = (over: Partial<CustomerView> = {}): CustomerView => ({
  id: 7,
  name: "김하늘",
  birth: "1948-03-12",
  gender: "여",
  region1: "가나동",
  address: "",
  phonePrimary: "01000000001",
  phoneSecondary: null,
  note: "휠체어",
  lastVisit: "2026-12-02",
  ...over,
});
const page = (customers: CustomerView[]): CustomerPage => ({ customers, total: customers.length, page: 1, pageSize: 50 });
const detail = (over: Partial<CustomerDetail> = {}): CustomerDetail => ({ ...cust(), status: "지원", userType: "차상위계층", category: "", version: "v1", ...over });
const list = (names = ["김하늘", "이바다"]) => ({ body: page(names.map((name, i) => cust({ id: 7 + i, name }))) });
const CUSTOMERS = {
  "GET /api/customers": () => list(),
  [`GET /api/customers?q=${encodeURIComponent("김")}`]: () => list(["김하늘"]),
  "GET /api/customers/7": () => ({ body: { customer: detail() } }),
  "GET /api/customers/8": () => ({ body: { customer: detail({ id: 8, name: "이바다" }) } }),
};
const panel = () => screen.findByRole("complementary", { name: "고객 정보" });
const door = () => screen.findByRole("heading", { name: "누가 쓰나요?" });

describe("같은 PC에서 같은 직원이 다시 들어오면", () => {
  it("보던 주소, 찾던 글자, 열어 둔 판, 적다 만 칸, 넘겨 둔 자리, 커서까지 그대로다", async () => {
    const u = userEvent.setup();
    office(CUSTOMERS);
    const { router } = renderApp("/customers");
    await u.type(await screen.findByRole("searchbox", { name: "고객 찾기" }), "김");
    await waitFor(() => expect(router.state.location.search).toContain("q="));
    await u.click(await screen.findByText("김하늘"));
    const name = await within(await panel()).findByRole("textbox", { name: "이름" });
    await u.clear(name);
    await u.type(name, "김하늘빛");
    (name as HTMLInputElement).setSelectionRange(1, 3);
    const before = router.state.location;
    const table = screen.getByRole("table", { name: "고객 목록" });
    table.parentElement!.scrollTop = 320;

    await lockNow(u);
    await enterAs(u, "이사무");

    expect(router.state.location).toBe(before);
    expect(screen.getByRole("searchbox", { name: "고객 찾기" })).toHaveValue("김");
    // 새로 그린 것이 아니라 그 칸 그대로다.
    expect(within(await panel()).getByRole("textbox", { name: "이름" })).toBe(name);
    expect(name).toHaveValue("김하늘빛");
    expect(name).toHaveFocus();
    expect([(name as HTMLInputElement).selectionStart, (name as HTMLInputElement).selectionEnd]).toEqual([1, 3]);
    expect(screen.getByRole("table", { name: "고객 목록" }).parentElement!.scrollTop).toBe(320);
    expect(document.title).toBe("고객 · FoodBank POS");
  });

  it("잠긴 동안 문서 어디에도 앞 화면의 글, 적던 값, 알림이 남지 않는다", async () => {
    const u = userEvent.setup();
    const { restore } = stubAnimate();
    office({ ...CUSTOMERS, "PATCH /api/customers/7": () => ({ status: 500, body: { error: "INTERNAL", message: "김하늘 고객을 저장하지 못했어요." } }) });
    renderApp("/customers/7");
    const note = await within(await panel()).findByRole("textbox", { name: /비고/ });
    await u.clear(note);
    await u.type(note, "보청기");
    await u.keyboard("{Control>}{Enter}{/Control}");
    await screen.findByText("김하늘 고객을 저장하지 못했어요.");

    await lockNow(u);
    const seen = () => document.documentElement.outerHTML + [...document.querySelectorAll<HTMLInputElement>("input, textarea")].map((e) => e.value).join() + document.title;
    for (const secret of ["김하늘", "이바다", "보청기", "가나동", "저장하지 못했어요"]) expect(seen()).not.toContain(secret);
    expect(document.querySelector(".desk")).toBeNull();

    await enterAs(u, "이사무");
    expect(note).toHaveValue("보청기");
    // 닫지 않은 오류는 다시 보인다.
    expect(await screen.findByText("김하늘 고객을 저장하지 못했어요.")).toBeInTheDocument();
    restore();
  });

  it("열어 둔 확인 창도 그대로 있고, 닫으면 창을 열었던 자리로 돌아간다", async () => {
    const u = userEvent.setup();
    office(CUSTOMERS);
    renderApp("/customers/7");
    const p = await panel();
    await within(p).findByRole("textbox", { name: "이름" });
    const button = within(p).getByRole("button", { name: /고객 지우기|삭제 요청/ });
    await u.click(button);
    const ask = await screen.findByRole("alertdialog");
    const focused = document.activeElement;
    expect(ask).toContainElement(focused as HTMLElement);

    // 창이 떠 있으면 잠금 단추는 눌리지 않는다. 손대지 않아 저절로 잠긴 때다.
    act(() => markPinLocked(31));
    await door();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    // 창이 막아 두었던 바깥(누르기, 화면 읽기)도 풀려 직원을 고를 수 있다.
    expect(document.body.style.pointerEvents).not.toBe("none");
    expect(await screen.findByRole("button", { name: /이사무/ })).toBeInTheDocument();

    await enterAs(u, "이사무");
    expect(screen.getByRole("alertdialog")).toBe(ask);
    expect(focused).toHaveFocus();
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("자료는 새로 받아 보이고, 적던 칸은 덮어쓰지 않는다", async () => {
    const u = userEvent.setup();
    let after = false;
    const { count } = office({
      ...CUSTOMERS,
      "GET /api/customers": () => list(after ? ["김하늘", "이바다", "박새로"] : undefined),
      "GET /api/customers/7": () => ({ body: { customer: after ? detail({ version: "v2", phonePrimary: "01000000009" }) : detail() } }),
    });
    renderApp("/customers/7");
    const name = await within(await panel()).findByRole("textbox", { name: "이름" });
    await u.type(name, "빛");
    await lockNow(u);
    after = true;
    const before = count("GET /api/customers/7");
    await new Promise((r) => setTimeout(r, 30));
    expect(count("GET /api/customers/7")).toBe(before);
    await enterAs(u, "이사무");
    expect(await screen.findByText("박새로")).toBeInTheDocument();
    await waitFor(() => expect(count("GET /api/customers/7")).toBe(before + 1));
    expect(name).toHaveValue("김하늘빛");
  });

  it("저장을 누르고 바로 잠그면 저장은 되고, 결과는 돌아온 뒤에 알린다", async () => {
    const u = userEvent.setup();
    let answer = () => {};
    const { count } = office({
      ...CUSTOMERS,
      "PATCH /api/customers/7": () => new Promise((resolve) => (answer = () => resolve({ body: { result: "applied", customer: detail({ note: "보청기", version: "v2" }) } }))),
    });
    renderApp("/customers/7");
    const note = await within(await panel()).findByRole("textbox", { name: /비고/ });
    await u.clear(note);
    await u.type(note, "보청기");
    await u.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(count("PATCH /api/customers/7")).toBe(1));
    await lockNow(u);
    act(() => answer());
    await new Promise((r) => setTimeout(r, 50));
    expect(document.body).not.toHaveTextContent("김하늘");
    expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(0);

    // 다음 직원의 화면에도 앞사람의 결과가 뜨지 않는다.
    await enterAs(u, "정도움");
    await new Promise((r) => setTimeout(r, 50));
    expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(0);
    await lockNow(u);
    await enterAs(u, "이사무");
    await waitFor(() => expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(1));
    expect(count("PATCH /api/customers/7")).toBe(1);
  });

  it("떼어 둔 동안 단축키와 자동 새로 고침이 돌지 않는다", async () => {
    const u = userEvent.setup();
    const { count } = office(CUSTOMERS);
    const { router, qc } = renderApp("/customers/7");
    await within(await panel()).findByRole("textbox", { name: "이름" });
    await lockNow(u);
    const { location } = router.state;
    const before = count("GET /api/customers");
    // Esc는 판을 닫고 Ctrl+K는 찾기를 여는 키다.
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey: true });
    window.dispatchEvent(new Event("focus"));
    await qc.invalidateQueries();
    await new Promise((r) => setTimeout(r, 30));
    expect(router.state.location).toBe(location);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(count("GET /api/customers")).toBe(before);
    const beforeUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(false);
  });

  it("잠금 단추로 잠갔으면 커서는 그 단추가 아니라 앞서 쓰던 칸에 있다", async () => {
    const u = userEvent.setup();
    office(CUSTOMERS);
    renderApp("/customers");
    const search = await screen.findByRole("searchbox", { name: "고객 찾기" });
    await waitFor(() => expect(search).toHaveFocus());
    await lockNow(u);
    await enterAs(u, "이사무");
    expect(search).toHaveFocus();
  });
});

describe("적다 만 것", () => {
  const relock = async (u: ReturnType<typeof userEvent.setup>, name: string, session: number) => {
    act(() => markPinLocked(session));
    await door();
    await enterAs(u, name);
  };

  it("고치던 채 다른 곳으로 가려다 받은 물음. 돌아와서 「버리고」를 누르면 가던 곳으로 간다", async () => {
    const u = userEvent.setup();
    const { pc } = office(CUSTOMERS);
    const { router } = renderApp("/customers/7");
    const name = await within(await panel()).findByRole("textbox", { name: "이름" });
    await u.type(name, "빛");
    await u.click(screen.getByRole("link", { name: "상품" }));
    const go = await within(await panel()).findByRole("button", { name: /버리고/ });
    const focused = document.activeElement;
    await relock(u, "이사무", pc.me.pin!.id);
    expect(go).toBeInTheDocument();
    expect(focused).toHaveFocus();
    expect(router.state.location.pathname).toBe("/customers/7");
    await u.click(go);
    await waitFor(() => expect(router.state.location.pathname).toBe("/products"));
  });

  it("직원에게 알려 주려고 띄운 임시 PIN", async () => {
    const u = userEvent.setup();
    const user = { id: 4, displayName: "정도움", role: "staff", status: "active", approvedAt: null, createdAt: "2026-12-01T00:00:00.000Z", lastLoginAt: null, lastLoginDevice: null, state: "active", pin: { set: true, mustChange: false, locked: false }, managerDevices: [] };
    const { pc } = office({ "GET /api/admin/users": () => ({ body: { users: [user] } }), "POST /api/admin/users/4/pin": () => ({ body: { ok: true } }) }, 3);
    renderApp("/admin/users/4");
    const p = await screen.findByRole("complementary", { name: /정도움|사용자/ });
    await u.click(await within(p).findByRole("button", { name: /임시 PIN/ }));
    const dialog = await screen.findByRole("dialog");
    await u.type(within(dialog).getByRole("textbox"), "573920{Enter}");
    expect(await within(dialog).findByLabelText("임시 PIN 5 7 3 9 2 0")).toHaveTextContent("573920");
    act(() => markPinLocked(pc.me.pin!.id));
    await door();
    await new Promise((r) => setTimeout(r, 20));
    expect(document.documentElement.outerHTML).not.toContain("573920");
    await enterAs(u, "박관리");
    expect(within(dialog).getByLabelText("임시 PIN 5 7 3 9 2 0")).toHaveTextContent("573920");
  });
});

describe("책임자가 만든 등록 링크", () => {
  it("만들고 5분 뒤 잠겨도, 다시 들어오면 판과 링크와 번호가 그대로고 남은 시간만 줄어 있다. 잠긴 동안에는 어디에도 없다", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const u = userEvent.setup();
    const url = "https://main-pc.example.ts.net/register#abcTOKEN";
    const made = () => ({ id: 5, kind: "shared", name: "창구 2번 PC", managers: [], reregister: false, deviceId: null, createdByName: "박관리", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString() });
    let invites: ReturnType<typeof made>[] = [];
    const { count } = office(
      {
        "GET /api/admin/users": () => ({ body: { users: [] } }),
        "GET /api/admin/devices": () => ({ body: { devices: [], invites } }),
        "POST /api/admin/device-invites": () => ((invites = [made()]), { status: 201, body: { invite: invites[0], url, code: "48271593" } }),
      },
      3,
    );
    renderApp("/admin/devices/new");
    await u.click(await screen.findByRole("radio", { name: /여러 직원/ }));
    await u.type(await screen.findByLabelText("이름"), "창구 2번 PC{Control>}{Enter}{/Control}");
    const panel = await screen.findByRole("complementary", { name: "창구 2번 PC 등록" });
    const link = within(panel).getByLabelText("등록 링크");
    expect(panel).toHaveTextContent("4827 1593");

    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000 + 1_000));
    await door();
    const at = count("GET /api/admin/devices");
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(count("GET /api/admin/devices")).toBe(at);
    expect(document.documentElement.outerHTML + window.location.href).not.toMatch(/4827|TOKEN|창구 2번/);

    await enterAs(u, "박관리");
    expect(screen.getByRole("complementary", { name: "창구 2번 PC 등록" })).toBe(panel);
    expect(link).toHaveValue(url);
    expect(panel).toHaveTextContent("4827 1593");
    expect(panel).toHaveTextContent(/4분 \d+초/);
    expect(count("POST /api/admin/device-invites")).toBe(1);
  });
});

describe("창을 닫으려 할 때", () => {
  const asks = () => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };

  it("적다 만 것이 있는 채 잠기면, 치워 둔 동안에도 브라우저가 묻게 한다", async () => {
    const u = userEvent.setup();
    office(CUSTOMERS);
    renderApp("/customers/7");
    const name = await within(await panel()).findByRole("textbox", { name: "이름" });
    await u.type(name, "빛");
    await lockNow(u);
    expect(asks()).toBe(true);
    await enterAs(u, "정도움");
    expect(asks()).toBe(true);
    await lockNow(u);
    await enterAs(u, "이사무");
    expect(asks()).toBe(true);
    // 고친 것을 되돌리면 더 묻지 않고, 잠가도 묻지 않는다.
    await u.type(name, "{Backspace}");
    expect(name).toHaveValue("김하늘");
    await waitFor(() => expect(asks()).toBe(false));
    await lockNow(u);
    expect(asks()).toBe(false);
  });

  it("치워 둔 화면을 버리면 더 묻지 않는다", async () => {
    const u = userEvent.setup();
    const { pc } = office(CUSTOMERS);
    const { meClient } = renderApp("/customers/7");
    await u.type(await within(await panel()).findByRole("textbox", { name: "이름" }), "빛");
    await lockNow(u);
    expect(asks()).toBe(true);
    pc.staff = OFFICE_STAFF.filter((s) => s.id !== 2);
    await act(() => meClient.refetchQueries({ queryKey: ["pin", "staff"] }));
    await waitFor(() => expect(asks()).toBe(false));
  });
});

describe("백업을 받는 사이 잠그면", () => {
  it.each([
    ["다 받았다는", () => new Response(new Uint8Array(2048), { status: 200, headers: { "Content-Disposition": 'attachment; filename="a.posbak"' } }), /전체 백업 파일\(2KB\)을 내려받았어요/],
    ["실패했다는", () => new Response(JSON.stringify({ error: "BACKUP_FAILED", message: "백업을 만들지 못했어요." }), { status: 503 }), /백업을 만들지 못했어요\./],
  ])("%s 알림은 다음 직원에게 보이지 않고, 그 직원이 돌아온 뒤에 뜬다", async (_, answer, text) => {
    const u = userEvent.setup();
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    office({ "GET /api/admin/cleanup/records": () => ({ status: 503, body: {} }) }, 3);
    let done!: (r: Response) => void;
    const send = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (url === "/api/admin/backup/export" ? new Promise<Response>((r) => (done = r)) : send(url, init)));
    renderApp("/admin/data");
    await u.type(await screen.findByLabelText("암호 8자 이상"), "long-password");
    await u.type(screen.getByLabelText("암호 다시"), "long-password");
    await u.click(screen.getByRole("button", { name: "백업 파일 내려받기" }));
    await waitFor(() => expect(done).toBeDefined());
    await lockNow(u);
    await enterAs(u, "정도움");
    await act(async () => {
      done(answer());
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.queryByText(text)).not.toBeInTheDocument();
    await lockNow(u);
    expect(screen.queryByText(text)).not.toBeInTheDocument();
    await enterAs(u, "박관리");
    expect(await screen.findByText(text)).toBeInTheDocument();
  });
});

describe("그 밖에는 오늘에서 시작한다", () => {
  it("다른 직원이 들어오면 오늘. 앞 직원이 돌아오면 그 사람이 보던 화면이고, 받아 둔 자료도 섞이지 않는다", async () => {
    const u = userEvent.setup();
    const { count } = office(CUSTOMERS);
    const { desks } = renderApp("/customers/7");
    const name = await within(await panel()).findByRole("textbox", { name: "이름" });
    await u.type(name, "빛");
    await lockNow(u);

    await enterAs(u, "정도움");
    expect(desks).toHaveLength(2);
    expect(desks[1]!.router.state.location.pathname).toBe("/");
    expect(await screen.findByRole("heading", { level: 1, name: "오늘" })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("김하늘");
    expect(desks[1]!.qc.getQueryCache().getAll().some((q) => q.queryKey[0] === "customers")).toBe(false);
    const lists = count("GET /api/customers");
    await u.click(screen.getByRole("link", { name: "고객" }));
    await screen.findByRole("table", { name: "고객 목록" });
    await waitFor(() => expect(count("GET /api/customers")).toBe(lists + 1));

    await lockNow(u);
    await enterAs(u, "이사무");
    expect(desks).toHaveLength(2);
    expect(desks[0]!.router.state.location.pathname).toBe("/customers/7");
    expect(name).toHaveValue("김하늘빛");
    expect(name).toHaveFocus();
    await lockNow(u);
    await enterAs(u, "정도움");
    expect(desks[1]!.router.state.location.pathname).toBe("/customers");
    expect(screen.queryByRole("complementary", { name: "고객 정보" })).not.toBeInTheDocument();
  });

  it("깊은 주소로 열어도 PIN으로 막 들어온 것이면 오늘로 간다", async () => {
    const u = userEvent.setup();
    office(CUSTOMERS, null);
    const { desks } = renderApp("/customers/7");
    await door();
    await enterAs(u, "이사무");
    expect(desks[0]!.router.state.location.pathname).toBe("/");
    expect(await screen.findByRole("heading", { level: 1, name: "오늘" })).toBeInTheDocument();
  });

  it("이미 들어와 있는 세션에서 새 탭이나 새로 고침으로 열면 그 주소 그대로다", async () => {
    office(CUSTOMERS);
    renderApp("/customers/7");
    expect(await panel()).toBeInTheDocument();
  });

  it("다른 탭에서 잠그고 다시 들어와도, 이 탭의 화면은 그 직원의 것으로 돌아온다", async () => {
    const { pc } = office(CUSTOMERS);
    const { meClient } = renderApp("/customers/7");
    const name = await within(await panel()).findByRole("textbox", { name: "이름" });
    fireEvent.change(name, { target: { value: "김하늘빛" } });
    act(() => markPinLocked(pc.me.pin!.id));
    await door();
    pc.me = pc.as(2);
    await act(() => meClient.refetchQueries({ queryKey: ["me"], exact: true }));
    expect(await screen.findByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
    expect(name).toBeInTheDocument();
    expect(name).toHaveValue("김하늘빛");
  });
});

describe("치워 둔 화면을 버리는 때", () => {
  const typed = async (u: ReturnType<typeof userEvent.setup>) => {
    const name = await within(await panel()).findByRole("textbox", { name: "이름" });
    await u.type(name, "빛");
    await lockNow(u);
  };

  it("하루가 바뀌면 같은 직원이라도 오늘에서 시작한다", async () => {
    const u = userEvent.setup();
    office(CUSTOMERS);
    const { desks } = renderApp("/customers/7");
    await typed(u);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 24 * 3_600_000);
    const RealDate = Date;
    vi.stubGlobal(
      "Date",
      class extends RealDate {
        constructor(...a: unknown[]) {
          if (a.length) super(...(a as [number]));
          else super(now + 24 * 3_600_000);
        }
      },
    );
    await enterAs(u, "이사무");
    expect(desks).toHaveLength(2);
    expect(desks[1]!.router.state.location.pathname).toBe("/");
  });

  it("사용이 중지돼 고를 수 없게 된 직원의 것은 버린다", async () => {
    const u = userEvent.setup();
    const { pc } = office(CUSTOMERS);
    const { desks, meClient } = renderApp("/customers/7");
    await typed(u);
    pc.staff = OFFICE_STAFF.filter((s) => s.id !== 2);
    await act(() => meClient.refetchQueries({ queryKey: ["pin", "staff"] }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /이사무/ })).not.toBeInTheDocument());
    pc.staff = OFFICE_STAFF;
    await act(() => meClient.refetchQueries({ queryKey: ["pin", "staff"] }));
    await enterAs(u, "이사무");
    expect(desks).toHaveLength(2);
    expect(desks[1]!.router.state.location.pathname).toBe("/");
  });

  it("역할이 바뀌었으면 버린다", async () => {
    const u = userEvent.setup();
    const { pc } = office(CUSTOMERS);
    const { desks } = renderApp("/customers/7");
    await typed(u);
    pc.staff = OFFICE_STAFF.map((s) => (s.id === 2 ? { ...s, role: "manager" as const } : s));
    await enterAs(u, "이사무");
    expect(desks).toHaveLength(2);
  });

  it("이름이 바뀐 직원은 보던 화면 그대로이고 새 이름으로 보인다", async () => {
    const u = userEvent.setup();
    const { pc } = office(CUSTOMERS);
    const { desks } = renderApp("/customers/7");
    // 고르는 목록은 화면을 잠글 때 새로 받는다.
    pc.staff = OFFICE_STAFF.map((s) => (s.id === 2 ? { ...s, name: "이새봄" } : s));
    await typed(u);
    await enterAs(u, "이새봄");
    expect(desks).toHaveLength(1);
    expect(within(await panel()).getByRole("textbox", { name: "이름" })).toHaveValue("김하늘빛");
    expect(screen.getByRole("link", { name: /^내 정보: 이새봄/ })).toBeInTheDocument();
  });

  it("잠근 뒤에 만든 직원의 화면을, 잠그기 전에 받아 둔 목록에 없다고 버리지 않는다", async () => {
    const u = userEvent.setup();
    const { pc, count } = office(CUSTOMERS);
    pc.staff = OFFICE_STAFF.filter((s) => s.id !== 4);
    const { desks, meClient } = renderApp("/customers");
    await screen.findByRole("table", { name: "고객 목록" });
    await waitFor(() => expect(count("GET /api/pin/staff")).toBe(1));
    // 다른 탭에서 새 직원으로 들어왔다.
    pc.staff = OFFICE_STAFF;
    act(() => markPinLocked(pc.me.pin!.id));
    await door();
    pc.me = pc.as(4);
    await act(() => meClient.refetchQueries({ queryKey: ["me"], exact: true }));
    await screen.findByRole("link", { name: /^내 정보: 정도움/ });
    await lockNow(u);
    await enterAs(u, "정도움");
    expect(desks).toHaveLength(2);
  });

  it("중지했다 재연결한 PC는, 그사이 이 탭이 묻지 않았어도 새로 시작한다", async () => {
    const u = userEvent.setup();
    const { pc } = office(CUSTOMERS);
    const { desks } = renderApp("/customers/7");
    await typed(u);
    pc.epoch = 1;
    await enterAs(u, "이사무");
    expect(desks).toHaveLength(2);
    expect(desks[1]!.router.state.location.pathname).toBe("/");
    expect(document.body).not.toHaveTextContent("김하늘");
  });

  it("쓰는 중에 역할만 바뀌면 보던 화면을 그대로 둔다", async () => {
    const { pc } = office(CUSTOMERS);
    const { desks, meClient } = renderApp("/customers/7");
    const name = await within(await panel()).findByRole("textbox", { name: "이름" });
    fireEvent.change(name, { target: { value: "김하늘빛" } });
    pc.me = { ...pc.me, user: { ...pc.me.user!, role: "manager" } } as ActiveMe;
    await act(() => meClient.refetchQueries({ queryKey: ["me"], exact: true }));
    expect(await screen.findByRole("link", { name: /관리/ })).toBeInTheDocument();
    expect(desks).toHaveLength(1);
    expect(name).toBeInTheDocument();
    expect(name).toHaveValue("김하늘빛");
  });

  it("마지막에 쓴 네 사람까지만 둔다", async () => {
    const u = userEvent.setup();
    office(CUSTOMERS);
    const { desks } = renderApp("/customers");
    await screen.findByRole("table", { name: "고객 목록" });
    for (const name of ["박관리", "정도움", "한보탬", "오나눔"]) {
      await lockNow(u);
      await enterAs(u, name);
    }
    expect(desks).toHaveLength(5);
    await lockNow(u);
    await enterAs(u, "박관리");
    expect(desks).toHaveLength(5);
    await lockNow(u);
    await enterAs(u, "이사무");
    expect(desks).toHaveLength(6);
  });
});

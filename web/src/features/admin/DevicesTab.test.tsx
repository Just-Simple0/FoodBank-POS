import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Invite, Pc, PublicAddress } from "../../api/admin";
import { mockFetch } from "../../test/fetchMock";
import { me } from "../../test/fixtures";
import { renderApp } from "../../test/render";

// 모두 지어낸 가짜 데이터.
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pc = (over: Partial<Pc>): Pc => ({
  id: 2, kind: "shared", name: "창구 1번 PC", status: "active", managers: [], nobody: false, browser: "크롬", os: "Windows",
  registeredAt: "2026-12-03T01:00:00.000Z", registeredByName: "김관리", lastUsedAt: "2026-12-22T08:40:00.000Z",
  suspendedAt: null, suspendedByName: null, currentUser: null, current: false,
  ...over,
});
const main = pc({ id: 1, kind: "main", name: "메인 PC", browser: null, os: null, registeredAt: null, registeredByName: null, currentUser: { id: 2, name: "이사무" } });
const mine = pc({ id: 3, name: "상담실 PC", current: true, currentUser: { id: 1, name: "김관리" } });
const counter = pc({ currentUser: { id: 3, name: "박담당" } });
const jung = { id: 5, name: "정관리", blocked: false };
const laptop = pc({ id: 7, kind: "managers", name: "정관리 노트북", managers: [jung] });

const invite = (over: Partial<Invite> = {}): Invite => ({
  id: 5, kind: "shared", name: "창구 2번 PC", managers: [], reregister: false, deviceId: null, createdByName: "김관리",
  createdAt: new Date(Date.now()).toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString(), numberUsable: true, ...over,
});
const URL_ = "https://main-pc.example.ts.net/register#abcTOKEN";

/** 서버 흉내: 목록을 바꾸면 다음에 받을 때 바뀐다. */
function server(devices: Pc[] = [laptop, main, counter, mine], invites: Invite[] = [], who = me(), address: PublicAddress = { state: "on", url: "https://main-pc.example.ts.net/", changedAt: null }) {
  const db = { devices, invites };
  const change = (id: number, over: Partial<Pc>) => {
    db.devices = db.devices.map((d) => (d.id === id ? { ...d, ...over } : d));
    return { body: { device: db.devices.find((d) => d.id === id) } };
  };
  let seq = 5;
  const routes: Parameters<typeof mockFetch>[0] = {
    "GET /api/me": () => ({ body: who }),
    "GET /api/admin/summary": () => ({ body: { pendingApprovals: 0, openNotifications: 0 } }),
    "GET /api/admin/users": () => ({ body: { users: [
      { id: 1, displayName: "김관리", role: "manager", status: "active", state: "active", createdAt: "", lastLoginAt: null, lastLoginDevice: null, managerDevices: [], pin: { set: true, mustChange: false, locked: false } },
      { id: 5, displayName: "정관리", role: "manager", status: "active", state: "active", createdAt: "", lastLoginAt: null, lastLoginDevice: null, managerDevices: [], pin: { set: true, mustChange: false, locked: false } },
      { id: 2, displayName: "이사무", role: "staff", status: "active", state: "active", createdAt: "", lastLoginAt: null, lastLoginDevice: null, managerDevices: [], pin: { set: true, mustChange: false, locked: false } },
    ] } }),
    "GET /api/admin/devices": () => ({ body: { devices: db.devices, invites: db.invites } }),
    "GET /api/admin/public-address": () => ({ body: address }),
    "POST /api/admin/devices/2/suspend": () => change(2, { status: "suspended", currentUser: null }),
    "POST /api/admin/devices/2/resume": () => change(2, { status: "active" }),
    "POST /api/admin/devices/2/delete": () => ((db.devices = db.devices.filter((d) => d.id !== 2)), { body: { ok: true } }),
    "POST /api/admin/device-invites": (init) => {
      const b = JSON.parse(String(init?.body)) as { kind: Invite["kind"]; name: string; managerIds?: number[]; deviceId?: number };
      const again = db.devices.find((d) => d.id === b.deviceId);
      if (!again && db.devices.some((d) => d.name === b.name)) return { status: 409, body: { error: "NAME_TAKEN", message: "이미 있는 이름이에요. 다르게 적어 주세요." } };
      const made = again
        ? invite({ id: seq++, kind: again.kind as Invite["kind"], name: again.name, managers: again.managers, reregister: true, deviceId: again.id })
        : invite({ id: seq++, kind: b.kind, name: b.name, managers: (b.managerIds ?? []).map((id) => ({ id, name: id === 5 ? "정관리" : "김관리" })) });
      db.invites = [made];
      return { status: 201, body: { invite: made, url: URL_, code: "48271593" } };
    },
    "POST /api/admin/device-invites/5/cancel": () => ((db.invites = []), { body: { ok: true } }),
    "PATCH /api/admin/devices/2": (init) => {
      const b = JSON.parse(String(init?.body)) as { name?: string; kind?: Pc["kind"]; managerIds?: number[]; was?: { kind: Pc["kind"]; managerIds: number[] } };
      if (b.name === "상담실 PC") return { status: 409, body: { error: "NAME_TAKEN", message: "이미 있는 이름이에요. 다르게 적어 주세요." } };
      if (b.name) return change(2, { name: b.name });
      const now = db.devices.find((d) => d.id === 2)!;
      if (b.was?.kind !== now.kind || String(b.was.managerIds) !== String(now.managers.map((m) => m.id))) return { status: 409, body: { error: "DEVICE_CHANGED", message: "그사이 다른 책임자가 쓰는 사람을 바꿨어요. 확인하고 다시 골라 주세요." } };
      return change(2, { kind: b.kind, managers: (b.managerIds ?? []).map((id) => ({ id, name: id === 5 ? "정관리" : "김관리", blocked: false })), currentUser: null });
    },
  };
  const { calls } = mockFetch(routes);
  return { db, calls, posts: () => calls.filter((c) => c.init?.method !== "GET" && c.url !== "/api/pin/activity").map((c) => [`${c.init?.method} ${c.url}`, JSON.parse(String(c.init?.body))]) };
}
/** 목록을 다시 받는 때(4초)를 한 번 지난다. 보낸 요청이 끝날 때까지 기다려, 다음 때와 겹치지 않게 한다. */
const poll = () => act(() => vi.advanceTimersByTimeAsync(4_100).then(() => undefined));
const table = () => screen.findByRole("table", { name: "PC 목록" });
const names = (t: HTMLElement) => within(t).getAllByRole("row").slice(1).map((r) => r.querySelector("b")?.textContent);

describe("PC 목록", () => {
  it("메인 PC, 여러 직원, 책임자만 순서로 종류·상태·마지막 사용을 보이고, 메인 PC와 이 PC에는 중지가 없다", async () => {
    server([laptop, main, pc({ id: 9, name: "입구 PC", status: "suspended" }), pc({ id: 10, name: "새 PC", lastUsedAt: null }), counter, mine, pc({ id: 11, kind: "managers", name: "최전임 노트북", managers: [{ id: 8, name: "최전임", blocked: true }], nobody: true }), pc({ id: 14, kind: "managers", name: "책상 PC", managers: [{ id: 1, name: "김관리", blocked: false }, jung] })]);
    renderApp("/admin/devices");
    const t = await table();
    await within(t).findByText("상담실 PC");
    expect(names(t)).toEqual(["메인 PC", "상담실 PC", "새 PC", "입구 PC", "창구 1번 PC", "정관리 노트북", "책상 PC", "최전임 노트북"]);
    expect(within(t).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["이름", "종류", "상태", "마지막 사용", "할 일"]);
    const cells = Object.fromEntries(within(t).getAllByRole("row").slice(1).map((row) => {
      const [name, ...rest] = [...row.querySelectorAll("td")].map((c) => c.textContent!.trim());
      return [name, rest.slice(0, 3)];
    }));
    expect(cells).toEqual({
      "메인 PC": ["메인 PC", "사용 중", "이사무 쓰는 중"],
      "상담실 PC (이 PC)": ["여러 직원", "사용 중", "김관리 쓰는 중"],
      "새 PC": ["여러 직원", "사용 중", "아직 안 썼어요"],
      "입구 PC": ["여러 직원", "중지", "12. 22. 17:40"],
      "창구 1번 PC": ["여러 직원", "사용 중", "박담당 쓰는 중"],
      "정관리 노트북": ["책임자만 · 정관리", "사용 중", "12. 22. 17:40"],
      "책상 PC": ["책임자만 · 김관리 외 1명", "사용 중", "12. 22. 17:40"],
      "최전임 노트북": ["책임자만 · 최전임", "쓸 사람 없음", "12. 22. 17:40"],
    });
    expect(within(t).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["새 PC 중지", "입구 PC 재연결", "창구 1번 PC 중지", "정관리 노트북 중지", "책상 PC 중지", "최전임 노트북 중지"]);
    expect(screen.getByText("8대")).toBeInTheDocument();
  });

  it("중지는 쓰는 직원을 알리며 묻고(처음 커서는 취소), 재연결은 바로 한다", async () => {
    const u = userEvent.setup();
    const s = server();
    renderApp("/admin/devices");
    await u.click(await screen.findByRole("button", { name: "창구 1번 PC 중지" }));
    const ask = await screen.findByRole("alertdialog", { name: "창구 1번 PC 중지" });
    expect(ask).toHaveTextContent("지금 박담당님이 쓰고 있어요. 화면이 바로 닫혀요.");
    expect(ask).toHaveTextContent("재연결할 때까지 이 PC에서 앱을 쓸 수 없어요.");
    expect(within(ask).getByRole("button", { name: /취소/ })).toHaveFocus();
    expect(s.posts()).toEqual([]);
    await u.click(within(ask).getByRole("button", { name: "중지" }));
    expect(await screen.findByText("창구 1번 PC를 중지했어요.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await u.click(await screen.findByRole("button", { name: "창구 1번 PC 재연결" }));
    expect(await screen.findByText("창구 1번 PC를 재연결했어요.")).toBeInTheDocument();
    expect(s.posts().map((p) => p[0])).toEqual(["POST /api/admin/devices/2/suspend", "POST /api/admin/devices/2/resume"]);
  });

  it("줄을 열면 판에서 이름을 바꾸고(겹치면 칸 아래에 알림), 지우면 판이 닫힌다", async () => {
    const u = userEvent.setup();
    const s = server();
    const { router } = renderApp("/admin/devices");
    await u.click(await within(await table()).findByText("창구 1번 PC"));
    const panel = await screen.findByRole("complementary", { name: "창구 1번 PC" });
    expect(router.state.location.pathname).toBe("/admin/devices/2");
    expect(panel).toHaveTextContent("여러 직원이 쓰는 PC · Windows · 크롬");
    expect(panel).toHaveTextContent("등록2026. 12. 3. · 김관리");
    const name = within(panel).getByLabelText("이름");
    const save = within(panel).getByRole("button", { name: "이름 저장" });
    expect(save).toBeDisabled();
    await u.clear(name);
    await u.type(name, "상담실 PC{Enter}");
    expect(await within(panel).findByText("이미 있는 이름이에요. 다르게 적어 주세요.")).toBeInTheDocument();
    await u.clear(name);
    await u.type(name, "  창구  9번 PC ");
    await u.click(save);
    expect(await screen.findByText("이름을 바꿨어요.")).toBeInTheDocument();
    expect(await screen.findByRole("complementary", { name: "창구 9번 PC" })).toBeInTheDocument();
    await u.click(within(panel).getByRole("button", { name: "삭제" }));
    const ask = await screen.findByRole("alertdialog", { name: "창구 9번 PC 삭제" });
    expect(ask).toHaveTextContent("목록에서 사라져요. 다시 쓰려면 새로 등록해야 해요.");
    await u.click(within(ask).getByRole("button", { name: "삭제" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/devices"));
    await waitFor(async () => expect(names(await table())).toEqual(["메인 PC", "상담실 PC", "정관리 노트북"]));
    expect(s.posts().map((p) => p[0])).toEqual(["PATCH /api/admin/devices/2", "PATCH /api/admin/devices/2", "POST /api/admin/devices/2/delete"]);
  });

  it("메인 PC와 이 PC는 까닭을 적고, 없는 PC 주소면 그렇게 알린다", async () => {
    server();
    renderApp("/admin/devices/3");
    const panel = await screen.findByRole("complementary", { name: "상담실 PC" });
    expect(panel).toHaveTextContent("지금 쓰는 PC라 중지하거나 삭제할 수 없어요.");
    expect(within(panel).queryByRole("button", { name: "삭제" })).toBeNull();
    cleanup();
    server();
    renderApp("/admin/devices/99");
    expect(await screen.findByText("PC를 찾지 못했어요")).toBeInTheDocument();
  });
});

describe("등록 링크 만들기", () => {
  it("이름을 적어 만들면 링크와 번호가 나오고, 그 PC가 등록되면 저절로 바뀐다", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"], shouldAdvanceTime: true });
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const s = server();
    renderApp("/admin/devices");
    const open = await screen.findByRole("button", { name: "PC 등록 링크 만들기" });
    await u.click(open);
    let panel = await screen.findByRole("complementary", { name: "PC 등록 링크 만들기" });
    // 종류는 미리 골라 두지 않는다. 고르기 전에는 만들 수 없다
    for (const radio of within(panel).getAllByRole("radio")) expect(radio).not.toBeChecked();
    expect(within(panel).getByRole("button", { name: /링크 만들기/ })).toBeDisabled();
    await u.type(within(panel).getByLabelText("이름"), "상담실 PC{Control>}{Enter}{/Control}");
    expect(s.posts()).toEqual([]);
    await u.clear(within(panel).getByLabelText("이름"));
    await u.click(within(panel).getByRole("radio", { name: "여러 직원" }));
    await u.keyboard("{Control>}{Enter}{/Control}");
    expect(within(panel).getByText("이름을 적으세요.")).toBeInTheDocument();
    expect(within(panel).getByLabelText("이름")).toHaveFocus();
    await u.type(within(panel).getByLabelText("이름"), "상담실 PC");
    await u.keyboard("{Control>}{Enter}{/Control}");
    expect(await within(panel).findByText("이미 있는 이름이에요. 다르게 적어 주세요.")).toBeInTheDocument();
    await u.clear(within(panel).getByLabelText("이름"));
    await u.type(within(panel).getByLabelText("이름"), "창구 2번 PC");
    await u.keyboard("{Control>}{Enter}{/Control}");

    panel = await screen.findByRole("complementary", { name: "창구 2번 PC 등록" });
    expect(within(panel).getByLabelText("등록 링크")).toHaveValue(URL_);
    expect(panel).toHaveTextContent("4827 1593");
    expect(panel).toHaveTextContent("main-pc.example.ts.net");
    expect(panel).toHaveTextContent(/10분|9분 59초/);
    const copy = within(panel).getByRole("button", { name: "링크 복사" });
    expect(copy).toHaveFocus();
    await u.click(copy);
    expect(await navigator.clipboard.readText()).toBe(URL_);
    expect(copy).toHaveTextContent("복사했어요");
    // 목록에는 기다리는 줄이 맨 위에. 열리지는 않는다
    expect(names(await table())[0]).toBe("창구 2번 PC");
    expect(within(await table()).getByText("등록 기다림")).toBeInTheDocument();

    s.db.invites = [];
    s.db.devices = [...s.db.devices, pc({ id: 12, name: "창구 2번 PC", lastUsedAt: null, registeredAt: new Date(Date.now()).toISOString() })];
    await poll();
    expect(await within(await screen.findByRole("complementary", { name: "창구 2번 PC 등록" })).findByText("등록됐어요")).toBeInTheDocument();
    expect(within(await table()).getByRole("row", { name: /창구 2번 PC .*방금 등록/ })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("4827 1593");
    // 하나 더: 빈 칸부터
    await u.click(screen.getByRole("button", { name: "하나 더 만들기" }));
    expect(within(await screen.findByRole("complementary", { name: "PC 등록 링크 만들기" })).getByLabelText("이름")).toHaveValue("");
    expect(s.posts().map((p) => p[1])).toEqual([{ kind: "shared", name: "상담실 PC" }, { kind: "shared", name: "창구 2번 PC" }]);
  });

  it("책임자만 쓰는 PC는 쓸 책임자를 한 명 이상 고른다. 판을 닫으면 링크를 다시 볼 수 없고, 등록되면 짧게 알린다", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"], shouldAdvanceTime: true });
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const s = server();
    renderApp("/admin/devices/new");
    await u.click(await screen.findByRole("radio", { name: "책임자만" }));
    const group = screen.getByRole("group", { name: "쓸 책임자" });
    await within(group).findByRole("checkbox", { name: "정관리" });
    expect(within(group).getAllByRole("checkbox")).toHaveLength(2);
    for (const box of within(group).getAllByRole("checkbox")) expect(box).not.toBeChecked();
    await u.type(screen.getByLabelText("이름"), "정관리 태블릿");
    await u.click(screen.getByRole("button", { name: /링크 만들기/ }));
    expect(screen.getByText("책임자를 한 명 이상 고르세요.")).toBeInTheDocument();
    expect(within(group).getByRole("checkbox", { name: "김관리 (나)" })).toHaveFocus();
    expect(s.posts()).toEqual([]);
    await u.click(within(group).getByRole("checkbox", { name: "정관리" }));
    await u.click(screen.getByRole("button", { name: /링크 만들기/ }));
    const panel = await screen.findByRole("complementary", { name: "정관리 태블릿 등록" });
    expect(panel).toHaveTextContent("책임자만 · 정관리");
    expect(s.posts()[0]![1]).toEqual({ kind: "managers", name: "정관리 태블릿", managerIds: [5] });
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("complementary", { name: /등록/ })).toBeNull());
    expect(document.body).not.toHaveTextContent("4827 1593");
    await waitFor(() => expect(screen.getByRole("button", { name: "PC 등록 링크 만들기" })).toHaveFocus());

    s.db.invites = [];
    s.db.devices = [...s.db.devices, pc({ id: 13, kind: "managers", name: "정관리 태블릿", managers: [jung] })];
    await poll();
    expect(await screen.findByText("정관리 태블릿이 등록됐어요.")).toBeInTheDocument();
  });

  it("틀린 번호가 여러 번 와서 번호가 막히면 번호 대신 알리고, 링크는 그대로 보인다", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"], shouldAdvanceTime: true });
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const s = server();
    renderApp("/admin/devices/new");
    await u.click(await screen.findByRole("radio", { name: "여러 직원" }));
    await u.type(screen.getByLabelText("이름"), "창구 2번 PC");
    await u.click(screen.getByRole("button", { name: /링크 만들기/ }));
    const panel = await screen.findByRole("complementary", { name: "창구 2번 PC 등록" });
    await within(panel).findByText("4827 1593");
    s.db.invites = s.db.invites.map((i) => ({ ...i, numberUsable: false }));
    await poll();
    expect(await within(panel).findByText(/이 번호는 이제 쓸 수 없어요/)).toBeInTheDocument();
    expect(panel).not.toHaveTextContent("4827 1593");
    expect(within(panel).getByRole("textbox", { name: "등록 링크" })).toHaveValue(URL_);
  });

  it("시간이 지나면 같은 이름으로 다시 만들 수 있다", async () => {
    const u = userEvent.setup();
    // 링크가 끝나기 전에 화면이 잠기지 않게.
    const s = server(undefined, undefined, me({ pin: { id: 17, mustChange: false, idleMs: 3_600_000 } }));
    renderApp("/admin/devices/new");
    await u.click(await screen.findByRole("radio", { name: "여러 직원" }));
    await u.type(await screen.findByLabelText("이름"), "창구 2번 PC");
    const real = Date.now;
    await u.keyboard("{Control>}{Enter}{/Control}");
    const panel = await screen.findByRole("complementary", { name: "창구 2번 PC 등록" });
    await within(panel).findByText("4827 1593");
    s.db.invites = [];
    vi.spyOn(Date, "now").mockImplementation(() => real() + 601_000);
    expect(await screen.findByText("시간이 지나 쓸 수 없는 링크예요")).toBeInTheDocument();
    vi.mocked(Date.now).mockRestore();
    await u.click(screen.getByRole("button", { name: /다시 만들기/ }));
    expect(await screen.findByText("4827 1593")).toBeInTheDocument();
    expect(s.posts().map((p) => p[1])).toEqual([{ kind: "shared", name: "창구 2번 PC" }, { kind: "shared", name: "창구 2번 PC" }]);
  });

  it("기다리는 줄에서 등록을 취소한다", async () => {
    const u = userEvent.setup();
    const s = server(undefined, [invite()]);
    const { router } = renderApp("/admin/devices");
    expect(await screen.findByText("4대 · 등록 기다림 1대")).toBeInTheDocument();
    await u.click(within(await table()).getByText("창구 2번 PC"));
    expect(router.state.location.pathname).toBe("/admin/devices");
    await u.click(screen.getByRole("button", { name: "창구 2번 PC 등록 취소" }));
    expect(await screen.findByText("창구 2번 PC 등록을 취소했어요.")).toBeInTheDocument();
    expect(s.posts().map((p) => p[0])).toEqual(["POST /api/admin/device-invites/5/cancel"]);
    await waitFor(() => expect(screen.getByRole("button", { name: "PC 등록 링크 만들기" })).toHaveFocus());
  });
});

describe("쓰는 사람 바꾸기", () => {
  const boxes = (panel: HTMLElement) => within(panel).getByRole("group", { name: "쓸 책임자" });

  it("고른 뒤 저장해야 바뀌고, 쓰던 사람이 빠지면 화면이 닫힌다고 먼저 알린다. 저장하지 않고 닫으면 묻는다", async () => {
    const u = userEvent.setup();
    const s = server();
    const { router } = renderApp("/admin/devices/2");
    const panel = await screen.findByRole("complementary", { name: "창구 1번 PC" });
    expect(within(panel).getByRole("radio", { name: "여러 직원" })).toBeChecked();
    expect(within(panel).queryByRole("button", { name: "쓰는 사람 저장" })).toBeNull();
    await u.click(within(panel).getByRole("radio", { name: "책임자만" }));
    expect(panel).toHaveTextContent("저장하면 지금 쓰는 박담당님의 화면이 바로 닫혀요.");
    await u.click(within(panel).getByRole("button", { name: "쓰는 사람 저장" }));
    expect(within(panel).getByText("책임자를 한 명 이상 고르세요.")).toBeInTheDocument();
    await u.click(await within(boxes(panel)).findByRole("checkbox", { name: "정관리" }));
    await u.keyboard("{Escape}");
    expect(await within(panel).findByRole("group", { name: "고친 내용을 버릴까요?" })).toBeInTheDocument();
    await u.click(within(panel).getByRole("button", { name: /계속 고치기/ }));
    await u.click(within(panel).getByRole("button", { name: "쓰는 사람 저장" }));
    expect(await screen.findByText("쓰는 사람을 바꿨어요.")).toBeInTheDocument();
    await waitFor(() => expect(within(panel).queryByRole("button", { name: "쓰는 사람 저장" })).toBeNull());
    expect(panel).toHaveTextContent("책임자만 쓰는 PC · Windows · 크롬");
    expect(s.posts()).toEqual([["PATCH /api/admin/devices/2", { kind: "managers", managerIds: [5], was: { kind: "shared", managerIds: [] } }]]);
    await u.keyboard("{Escape}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/devices"));
  });

  it.each<[string, boolean, Partial<Pc>]>([
    ["명단을 바꾸고 화면도 새로워진 뒤", true, { managers: [jung, { id: 9, name: "한새로", blocked: false }] }],
    ["화면이 아직 모르는 사이 명단을", false, { managers: [jung, { id: 9, name: "한새로", blocked: false }] }],
    ["여러 직원용으로 바꾸고 화면도 새로워진 뒤", true, { kind: "shared", managers: [] }],
  ])("고르기 시작한 뒤 다른 책임자가 바꿨으면 덮어쓰지 않고, 바뀐 것을 보여 다시 고르게 한다: %s", async (_, polled, change) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"], shouldAdvanceTime: true });
    try {
      const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const s = server([main, mine, pc({ kind: "managers", managers: [jung] })]);
      renderApp("/admin/devices/2");
      const panel = await screen.findByRole("complementary", { name: "창구 1번 PC" });
      const save = { name: "쓰는 사람 저장" };
      await u.click(await within(boxes(panel)).findByRole("checkbox", { name: /김관리/ }));
      s.db.devices = s.db.devices.map((d) => (d.id === 2 ? { ...d, ...change } : d));
      if (polled) {
        act(() => void vi.advanceTimersByTime(60_100));
        await waitFor(async () => expect(within(await table()).getByText("창구 1번 PC").closest("tr")).toHaveTextContent(change.kind ? "여러 직원" : "정관리 외 1명"));
      }
      await u.click(within(panel).getByRole("button", save));
      // 앞 경우의 알림이 아직 남아 있을 수 있다.
      expect((await screen.findAllByText(/그사이 다른 책임자가 쓰는 사람을 바꿨어요/)).length).toBeGreaterThan(0);
      expect(s.posts()).toEqual([["PATCH /api/admin/devices/2", { kind: "managers", managerIds: [5, 1], was: { kind: "managers", managerIds: [5] } }]]);
      // 화면은 지금 것으로 돌아오고, 이어서 고르면 그것을 바탕으로 저장한다.
      await waitFor(() => expect(within(panel).queryByRole("button", save)).toBeNull());
      if (change.kind) return expect(within(panel).getByRole("radio", { name: "여러 직원" })).toBeChecked();
      await u.click(within(boxes(panel)).getByRole("checkbox", { name: /김관리/ }));
      await u.click(within(panel).getByRole("button", save));
      await waitFor(() => expect(within(panel).queryByRole("button", save)).toBeNull());
      expect(s.posts()[1]).toEqual(["PATCH /api/admin/devices/2", { kind: "managers", managerIds: [5, 9, 1], was: { kind: "managers", managerIds: [5, 9] } }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("고르다 처음대로 되돌렸으면, 그 뒤에 바뀐 것을 고친 것으로 여기지 않는다", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"], shouldAdvanceTime: true });
    try {
      const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const s = server([main, mine, pc({ kind: "managers", managers: [jung] })]);
      renderApp("/admin/devices/2");
      const panel = await screen.findByRole("complementary", { name: "창구 1번 PC" });
      const kim = await within(boxes(panel)).findByRole("checkbox", { name: /김관리/ });
      await u.click(kim);
      await u.click(kim);
      s.db.devices = s.db.devices.map((d) => (d.id === 2 ? { ...d, kind: "shared" as const, managers: [] } : d));
      act(() => void vi.advanceTimersByTime(60_100));
      await waitFor(() => expect(within(panel).getByRole("radio", { name: "여러 직원" })).toBeChecked());
      expect(within(panel).queryByRole("button", { name: "쓰는 사람 저장" })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("고르던 것과 똑같이 다른 책임자가 저장했으면 끝난 것이고, 다음에 고치는 것은 지금 것에서 시작한다", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"], shouldAdvanceTime: true });
    try {
      const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const s = server([main, mine, pc({ kind: "managers", managers: [jung] })]);
      renderApp("/admin/devices/2");
      const panel = await screen.findByRole("complementary", { name: "창구 1번 PC" });
      const kim = () => within(boxes(panel)).getByRole("checkbox", { name: /김관리/ });
      const save = () => within(panel).queryByRole("button", { name: "쓰는 사람 저장" });
      await within(boxes(panel)).findByRole("checkbox", { name: /김관리/ });
      await u.click(kim());
      expect(save()).toBeInTheDocument();
      s.db.devices = s.db.devices.map((d) => (d.id === 2 ? { ...d, managers: [jung, { id: 1, name: "김관리", blocked: false }] } : d));
      act(() => void vi.advanceTimersByTime(60_100));
      await waitFor(() => expect(save()).toBeNull());
      // 처음 모습으로 되돌리는 것도 고친 것이다.
      await u.click(kim());
      expect(kim()).not.toBeChecked();
      await u.click(save()!);
      await waitFor(() => expect(save()).toBeNull());
      expect(s.posts()).toEqual([["PATCH /api/admin/devices/2", { kind: "managers", managerIds: [5], was: { kind: "managers", managerIds: [5, 1] } }]]);
      expect(kim()).not.toBeChecked();
    } finally {
      vi.useRealTimers();
    }
  });

  it("지금 쓰는 PC에서는 본인이 골라진 채이고 뺄 수 없다. 메인 PC에는 고르기가 없다", async () => {
    const u = userEvent.setup();
    server();
    renderApp("/admin/devices/3");
    const panel = await screen.findByRole("complementary", { name: "상담실 PC" });
    await u.click(within(panel).getByRole("radio", { name: "책임자만" }));
    const me = within(boxes(panel)).getByRole("checkbox", { name: "김관리 (나)" });
    expect(me).toBeChecked();
    expect(me).toBeDisabled();
    expect(panel).not.toHaveTextContent("바로 닫혀요");
    cleanup();
    server();
    renderApp("/admin/devices/1");
    const first = await screen.findByRole("complementary", { name: "메인 PC" });
    expect(within(first).queryByRole("radio")).toBeNull();
    expect(within(first).queryByRole("button", { name: "다시 등록" })).toBeNull();
  });

  it("못 들어오게 된 책임자도 명단에 보인다", async () => {
    server([main, pc({ id: 2, kind: "managers", managers: [jung, { id: 8, name: "최전임", blocked: true }] })]);
    renderApp("/admin/devices/2");
    const panel = await screen.findByRole("complementary", { name: "창구 1번 PC" });
    expect(await within(boxes(panel)).findByRole("checkbox", { name: "최전임 못 들어옴" })).toBeChecked();
  });
});

describe("다시 등록", () => {
  it("이름과 쓰는 사람은 그대로 새 링크를 만들고, 쓰이면 저절로 바뀐다. 닫으면 그 PC의 판으로", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"], shouldAdvanceTime: true });
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const s = server();
    const { router } = renderApp("/admin/devices/2");
    await u.click(await screen.findByRole("button", { name: "다시 등록" }));
    let panel = await screen.findByRole("complementary", { name: "창구 1번 PC 다시 등록" });
    expect(panel).toHaveTextContent("4827 1593");
    expect(panel).toHaveTextContent("그때까지 지금 등록은 그대로예요.");
    expect(s.posts()).toEqual([["POST /api/admin/device-invites", { deviceId: 2 }]]);
    // 목록에는 새 줄이 아니라 그 PC의 상태로
    const row = within(await table()).getByRole("row", { name: /창구 1번 PC/ });
    expect(within(row).getByText("다시 등록 기다림")).toBeInTheDocument();
    expect(names(await table())).toHaveLength(4);
    await poll();
    expect(screen.queryByText("등록됐어요")).toBeNull();

    s.db.invites = [];
    s.db.devices = s.db.devices.map((d) => (d.id === 2 ? { ...d, registeredAt: new Date(Date.now()).toISOString(), lastUsedAt: null, currentUser: null } : d));
    await poll();
    panel = await screen.findByRole("complementary", { name: "창구 1번 PC 다시 등록" });
    expect(await within(panel).findByText("등록됐어요")).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "하나 더 만들기" })).toBeNull();
    await u.keyboard("{Escape}");
    expect(await screen.findByRole("complementary", { name: "창구 1번 PC" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/admin/devices/2");
    expect(document.body).not.toHaveTextContent("4827 1593");
  });

  it("판을 닫았다 열면 기다리는 중이라고 보이고 취소할 수 있다. 그사이 등록되면 짧게 알린다", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"], shouldAdvanceTime: true });
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const wait = invite({ name: "창구 1번 PC", reregister: true, deviceId: 2 });
    const s = server(undefined, [wait]);
    renderApp("/admin/devices/2");
    const panel = await screen.findByRole("complementary", { name: "창구 1번 PC" });
    expect(panel).toHaveTextContent("다시 등록 기다림");
    await u.click(within(panel).getByRole("button", { name: "취소" }));
    expect(await screen.findByText("창구 1번 PC 다시 등록을 취소했어요.")).toBeInTheDocument();
    await waitFor(() => expect(within(panel).getByRole("button", { name: "다시 등록" })).toBeInTheDocument());
    cleanup();

    const s2 = server(undefined, [wait]);
    renderApp("/admin/devices");
    await within(await table()).findByText("다시 등록 기다림");
    s2.db.invites = [];
    s2.db.devices = s2.db.devices.map((d) => (d.id === 2 ? { ...d, registeredAt: new Date(Date.now()).toISOString() } : d));
    await poll();
    expect(await screen.findByText("창구 1번 PC가 다시 등록됐어요.")).toBeInTheDocument();
    expect(s.posts().map((p) => p[0])).toEqual(["POST /api/admin/device-invites/5/cancel"]);
  });

  it("들어올 책임자가 없으면 쓰는 사람부터 고르게 다시 등록을 막는다", async () => {
    server([main, pc({ id: 2, kind: "managers", managers: [], nobody: true })]);
    renderApp("/admin/devices/2");
    const panel = await screen.findByRole("complementary", { name: "창구 1번 PC" });
    expect(panel).toHaveTextContent("상태쓸 사람 없음");
    expect(within(panel).getByRole("button", { name: "다시 등록" })).toBeDisabled();
  });
});

describe("앱 주소 한 줄", () => {
  const show = async (address: PublicAddress, devices?: Pc[]) => {
    server(devices, [], undefined, address);
    renderApp("/admin/devices");
    await table();
  };
  it("열려 있으면 주소와 복사 단추를 보인다", async () => {
    const u = userEvent.setup();
    await show({ state: "on", url: "https://main-pc.example.ts.net/", changedAt: null });
    expect(await screen.findByText("main-pc.example.ts.net")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "주소 복사" }));
    expect(await screen.findByText("앱 주소를 복사했어요.")).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe("https://main-pc.example.ts.net/");
    expect(screen.queryByText(/주소가 바뀌었어요/)).toBeNull();
  });
  it("주소가 바뀌기 전에 등록한 PC만 세어 다시 등록하라고 알린다. 메인 PC는 세지 않는다", async () => {
    const after = pc({ id: 9, name: "새 PC", registeredAt: "2026-12-28T01:00:00.000Z" });
    await show({ state: "on", url: "https://new.example.ts.net/", changedAt: "2026-12-20T00:00:00.000Z", previousUrl: "https://old.example.ts.net/" }, [main, counter, laptop, after]);
    expect(await screen.findByText("주소가 바뀌었어요. 2대를 다시 등록하세요.")).toBeInTheDocument();
  });
  it("꺼 두었거나 막혔으면 까닭을, 메인 PC 전용 포트가 열렸으면 경고를 보인다", async () => {
    await show({ state: "off", url: null, changedAt: null });
    expect(await screen.findByText(/지금은 메인 PC에서만 쓸 수 있어요/)).toBeInTheDocument();
    cleanup();
    await show({ state: "conflict", url: null, changedAt: null, message: "443을 다른 설정이 쓰고 있어요." });
    expect(await screen.findByText("443을 다른 설정이 쓰고 있어요.", { exact: false })).toBeInTheDocument();
    cleanup();
    await show({ state: "on", url: "https://main-pc.example.ts.net/", changedAt: null, localPortExposed: true });
    expect(await screen.findByRole("alert")).toHaveTextContent("메인 PC 전용 주소가 인터넷에 열려 있어요");
  });
});

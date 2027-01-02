import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TODAY_CARDS, type Dashboard, type PendingRequest, type TodaySettings } from "../../api/dashboard";
import { formatDay, todayKst } from "../../lib/format";
import { me } from "../../test/fixtures";
import { stubAnimate } from "../../test/motion";
import { renderApp } from "../../test/render";
import { addDays } from "../stats/periods";
import { neighbor } from "./useCardMove";

// 모두 지어낸 가짜 데이터.
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Reply = { status?: number; body?: unknown };
type Handler = (body: unknown) => Reply | Promise<Reply>;

const staffMe = me({ user: { id: 2, displayName: "이담당", role: "staff", status: "active" } });

function stub(dashboard: Handler, over: Record<string, Handler> = {}) {
  const calls: { key: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1");
      const key = `${init?.method ?? "GET"} ${url.pathname}`;
      const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ key, body });
      const routes: Record<string, Handler> = {
        "GET /api/me": () => ({ body: me() }),
        "GET /api/dashboard": dashboard,
        "GET /api/admin/summary": () => ({ body: { pendingApprovals: 0, openNotifications: 0 } }),
        "GET /api/me/notifications": () => ({ body: { count: 0, recent: [] } }),
        "GET /api/stats/overview": () => ({ status: 500, body: { error: "X", message: "x" } }),
        "GET /api/products": () => ({ status: 500, body: { error: "X", message: "x" } }),
        "GET /api/products/categories": () => ({ body: { categories: [] } }),
        ...over,
      };
      const r = await routes[key]?.(body);
      if (!r) return new Response(JSON.stringify({ error: "NOT_FOUND", message: "없는 주소예요." }), { status: 404 });
      return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  return calls;
}

const days = ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14", "2026-12-16"];
const dash = (over: Partial<Dashboard> = {}): Dashboard => ({
  refDay: "2026-12-16",
  prevDay: "2026-12-14",
  holidaysUnknown: false,
  visits: days.map((day, i) => ({ day, visitors: i })),
  visitors: 12,
  prevVisitors: 10,
  items: 30,
  prevItems: 40,
  topItems: [
    { name: "쌀 10kg", qty: 10 },
    { name: "두부", qty: 5 },
    { name: "라면", qty: 3 },
  ],
  recentProducts: [
    { id: 3, name: "참치캔", updatedAt: "2026-12-15T15:30:00.000Z" },
    { id: 1, name: "식용유", updatedAt: "2026-12-01T01:00:00.000Z" },
  ],
  settings: { order: [...TODAY_CARDS], extras: [] },
  extras: {},
  requests: { count: 0, oldest: [] },
  notices: { count: 0, recent: [] },
  autoBackup: { at: "02:00", state: "none", last: null, fail: null, missed: null },
  ...over,
});
/** 저장하면 기억하는 서버. */
function server(first: Partial<TodaySettings> = {}, over: Partial<Dashboard> = {}) {
  const state = { settings: { order: [...TODAY_CARDS], extras: [], ...first } as TodaySettings };
  const put: Handler = (b) => {
    state.settings = { ...state.settings, ...(b as Partial<TodaySettings>) };
    return { body: { settings: state.settings } };
  };
  return { state, dashboard: () => ({ body: dash({ ...over, settings: state.settings }) }), put };
}
const cards = () => [...document.querySelectorAll("[data-slot] h2")].map((h) => h.textContent);
const card = (name: string) => screen.findByRole("region", { name });
const DEFAULT_NAMES = ["이용 고객 수", "오늘 제공된 물품", "승인 요청", "최근 상품 내역", "임박 기준일", "알림"];

describe("오늘 화면", () => {
  it("이용 고객 수·제공 물품·최근 상품을 보여 주고, 카드를 누르면 그 화면으로 간다", async () => {
    const user = userEvent.setup();
    const calls = stub(() => ({ body: dash() }));
    const { router } = renderApp("/");
    const visits = await screen.findByRole("region", { name: "이용 고객 수" });
    expect(await within(visits).findByText("12")).toBeInTheDocument();
    expect(within(visits).getByText("이전 대비 2명(20%) 늘었어요").parentElement).toHaveClass("text-pine");
    // 그래프의 숫자는 같은 자리의 표로도 본다(누르면 카드 링크가 아니라 표로 바뀐다). 단추는 그대로라 초점이 남는다.
    expect(within(visits).queryByRole("table")).not.toBeInTheDocument();
    await user.click(within(visits).getByRole("button", { name: "표로 보기" }));
    expect(within(visits).getByRole("table", { name: "최근 영업일 방문 인원" })).toBeVisible();
    expect(within(visits).getByRole("button", { name: "그래프로 보기" })).toHaveFocus();
    expect(within(visits).getByRole("row", { name: "12월 16일 (수) 9명" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");

    const items = screen.getByRole("region", { name: "오늘 제공된 물품" });
    expect(within(items).getByText("30")).toBeInTheDocument();
    expect(within(items).getByText("이전 대비 10개(25%) 줄었어요").parentElement).toHaveClass("text-red");
    const top = within(items).getAllByRole("listitem");
    expect(top.map((li) => li.textContent)).toEqual(["1위쌀 10kg10개", "2위두부5개", "3위라면3개"]);

    const recent = screen.getByRole("region", { name: "최근 상품 내역" });
    // 시각은 한국 시간 날짜로(12-15 15:30 UTC는 12-16)
    expect(within(recent).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["참치캔12. 16.", "식용유12. 1."]);
    expect(screen.getByText(/기준일 12월 16일 \(수\), 견준 날 12월 14일 \(월\)/)).toBeInTheDocument();

    await user.click(within(visits).getByRole("link", { name: "이용 고객 수" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
    await router.navigate("/");
    // 다른 화면에서 돌아오면 숫자를 다시 읽는다(제공·상품 수정 뒤 옛 숫자가 남지 않게).
    await waitFor(() => expect(calls.filter((c) => c.key === "GET /api/dashboard")).toHaveLength(2));
    await user.click(await screen.findByRole("link", { name: "최근 상품 내역" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/products"));
  });

  it("기록이 없으면 안내 문구를 보인다", async () => {
    stub(() => ({ body: dash({ visits: days.map((day) => ({ day, visitors: 0 })), visitors: 0, prevVisitors: 0, items: 0, prevItems: 0, topItems: [], recentProducts: [] }) }));
    renderApp("/");
    expect(await screen.findByText("표시할 방문 기록이 없어요.")).toBeInTheDocument();
    expect(screen.getByText(/기준일에 제공한 물품이 없어요/)).toBeInTheDocument();
    expect(screen.getByText(/최근 추가하거나 고친 상품이 없어요/)).toBeInTheDocument();
    expect(screen.getAllByText("변동 없음")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "표로 보기" })).not.toBeInTheDocument();
    expect(screen.getByText("기다리는 승인 요청이 없어요.")).toBeInTheDocument();
    expect(screen.getByText("확인할 알림이 없어요.")).toBeInTheDocument();
  });

  it("공휴일을 못 받으면 알리고, 불러오지 못하면 다시 불러올 수 있다", async () => {
    let fail = true;
    const user = userEvent.setup();
    stub(() => (fail ? { status: 500, body: { error: "INTERNAL", message: "x" } } : { body: dash({ holidaysUnknown: true }) }));
    renderApp("/");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("오늘 기록을 불러오지 못했어요");
    fail = false;
    await user.click(within(alert).getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByText(/공휴일 목록을 받아오지 못해/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("앞 영업일이 0이면 %는 빼고 견준다", async () => {
    stub(() => ({ body: dash({ prevVisitors: 0 }) }));
    renderApp("/");
    expect(await screen.findByText("이전 대비 12명 늘었어요")).toBeInTheDocument();
  });

  it("숫자를 받은 뒤 다시 읽기에 실패하면 앞의 숫자를 두고 아래에서 알린다", async () => {
    let fail = false;
    stub(() => (fail ? { status: 500, body: { error: "INTERNAL", message: "x" } } : { body: dash() }));
    const { qc } = renderApp("/");
    await screen.findByText("이전 대비 2명(20%) 늘었어요");
    fail = true;
    await qc.refetchQueries({ queryKey: ["dashboard"] });
    expect(await screen.findByRole("alert")).toHaveTextContent("오늘 기록을 불러오지 못했어요.");
    expect(screen.getByText("이전 대비 2명(20%) 늘었어요")).toBeInTheDocument();
  });

  it("임박 기준일은 오늘에서 20일·30일 뒤이고, 날짜 계산기는 숨겨 둔다", async () => {
    stub(() => ({ body: dash() }));
    renderApp("/");
    const today = todayKst();
    const card = await screen.findByRole("region", { name: "임박 기준일" });
    expect(within(card).getByText(new RegExp(formatDay(today)))).toBeInTheDocument();
    expect(within(card).getByText(new RegExp(formatDay(addDays(today, 20))))).toBeInTheDocument();
    expect(within(card).getByText(new RegExp(formatDay(addDays(today, 30))))).toBeInTheDocument();
    // 며칠 뒤인지는 줄마다 한 번만(#108)
    expect([...card.querySelectorAll("dt")].map((x) => x.textContent)).toEqual(["오늘", "제과류 · 음료수+20일", "식료품 · 생필품+30일"]);
    expect(card.querySelector("p")).toBeNull();
    // 날짜 계산기(#28로 숨김): 살리면 아래 줄을 지운다.
    expect(within(card).queryByRole("button")).not.toBeInTheDocument();
  });

  // 날짜 계산기(#28로 숨김): DashboardPage.tsx 맨 위 설명대로 계산기를 살리면 it.skip을 it으로 바꾼다.
  // 계산 자체는 ExpiryDialog.test.tsx가 숨긴 동안에도 본다.
  it.skip("날짜 계산기를 임박 기준일 카드에서 열고, 닫으면 연 버튼으로 초점이 돌아온다", async () => {
    const user = userEvent.setup();
    stub(() => ({ body: dash() }));
    renderApp("/");
    const card = await screen.findByRole("region", { name: "임박 기준일" });
    expect(within(card).getByText(/누르면 다른 날로 계산할 수 있어요/)).toBeInTheDocument();
    const opener = within(card).getByRole("button", { name: "임박 기준일" });
    await user.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "날짜 계산기" });
    expect(within(dialog).getByLabelText("기준 날짜")).toHaveValue(todayKst());
    await user.click(within(dialog).getAllByRole("button", { name: "닫기" })[0]!);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // 닫으면 연 버튼으로 초점이 돌아온다(Esc로 닫아도).
    await waitFor(() => expect(opener).toHaveFocus());
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog", { name: "날짜 계산기" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(opener).toHaveFocus());
  });
});

describe("요청 카드와 알림 카드(#48)", () => {
  const req = (id: number, over: Partial<PendingRequest>): PendingRequest => ({ id, type: "customer_add", requestedAt: "2026-12-18T05:20:00Z", target: null, targetHidden: false, rowCount: null, more: 0, ...over });

  it("책임자: 처리할 요청 세 건과 확인 안 한 알림, 마지막 자동 백업. 누르면 관리 탭으로", async () => {
    const user = userEvent.setup();
    stub(() => ({
      body: dash({
        requests: {
          count: 1100,
          oldest: [
            req(1, { type: "customer_delete", requestedBy: "정다솜", target: "유바다" }),
            req(2, { type: "customer_bulk_upload", requestedBy: "이수아", rowCount: 1200 }),
            req(3, { type: "customer_update", requestedBy: "최도윤" }),
          ],
        },
        notices: {
          count: 15,
          recent: [
            { id: 9, kind: "idle_device", detail: { deviceId: 5, userId: null, nodeName: "창고 PC" }, createdAt: "2026-12-18T00:00:00Z", who: null },
            { id: 8, kind: "pin_locked", detail: { user_id: 8 }, createdAt: "2026-12-17T00:00:00Z", who: "최도윤" },
          ],
        },
        autoBackup: { at: "02:00", state: "ok", last: { at: "2025-12-17T17:00:00Z", size: 48 * 1024 * 1024 }, fail: null, missed: null },
      }),
    }));
    const { router } = renderApp("/");
    const r = await card("승인 요청");
    expect(await within(r).findByText("1,100")).toBeInTheDocument();
    expect(within(r).getByText("처리할 요청")).toBeInTheDocument();
    expect(within(r).getAllByRole("listitem").map((x) => x.textContent)).toEqual([
      "12. 18. 14:20고객 삭제정다솜 · 유바다",
      "12. 18. 14:20고객 엑셀 올리기이수아 · 1,200줄",
      "12. 18. 14:20고객 수정최도윤 · 지워진 고객",
    ]);
    const n = await card("알림");
    expect(within(n).getByText("15")).toBeInTheDocument();
    expect(within(n).getByText("창고 PC를 90일 넘게 쓰지 않았어요. 필요 없으면 삭제하세요.")).toBeInTheDocument();
    expect(within(n).getByText(/^최도윤/)).toBeInTheDocument();
    expect(within(n).getByText("마지막 자동 백업 · 2025. 12. 18. 02:00 · 48 MB")).toBeInTheDocument();
    await user.click(within(r).getByRole("link", { name: "승인 요청" }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/admin/));
  });

  it("백업이 실패했으면 다음 할 일까지, 기록이 없거나 꺼져 있으면 그렇다고 한다", async () => {
    const none = { at: "02:00", last: null, fail: null, missed: null };
    let autoBackup: Dashboard["autoBackup"] = { ...none, state: "failed", fail: { at: "2025-12-17T17:00:00Z", reason: "folder_missing" } };
    stub(() => ({ body: dash({ autoBackup }) }));
    const { qc } = renderApp("/");
    const n = await card("알림");
    expect(await within(n).findByText(/2025\. 12\. 18\. 02:00 자동 백업이 실패했어요\. 백업 폴더를 찾지 못했어요\.\s외장 디스크가 꽂혀 있는지 확인하세요\./)).toBeInTheDocument();
    autoBackup = { ...none, state: "none" };
    await qc.refetchQueries({ queryKey: ["dashboard"] });
    expect(await within(n).findByText("자동 백업 기록이 아직 없어요.")).toBeInTheDocument();
    autoBackup = { ...none, at: null, state: "off" };
    await qc.refetchQueries({ queryKey: ["dashboard"] });
    expect(await within(n).findByText("메인 PC에 자동 백업이 설정되어 있지 않아요.")).toBeInTheDocument();
  });

  it("담당자: 내 요청과 승인·거부 소식. 백업 줄은 없고 누르면 내 정보로", async () => {
    const user = userEvent.setup();
    const d = dash({ requests: { count: 5, oldest: [req(1, { target: "문가을", more: 2 }), req(2, { type: "customer_update", targetHidden: true })] } });
    delete d.notices;
    delete d.autoBackup;
    const calls = stub(() => ({ body: d }), {
      "GET /api/me": () => ({ body: staffMe }),
      "GET /api/me/notifications": () => ({
        body: {
          count: 2,
          recent: [
            { id: 1, approvalId: 11, result: "approved", type: "customer_update", hasNote: false, createdAt: "2026-12-17T01:00:00Z", target: "노은별", targetHidden: false, rowCount: null },
            { id: 2, approvalId: 12, result: "rejected", type: "customer_bulk_upload", hasNote: true, createdAt: "2026-12-16T01:00:00Z", target: null, targetHidden: false, rowCount: 3 },
          ],
        },
      }),
    });
    const { router } = renderApp("/");
    const r = await card("내 요청");
    expect(await within(r).findByText("책임자 확인 기다림")).toBeInTheDocument();
    expect(within(r).getAllByRole("listitem").map((x) => x.textContent)).toEqual(["12. 18. 14:20고객 등록문가을 외 2명", "12. 18. 14:20고객 수정지금 볼 수 없는 고객"]);
    const n = await card("알림");
    expect(within(n).getAllByRole("listitem").map((x) => x.textContent)).toEqual([
      "승인고객 수정(노은별) 요청이 승인됐어요.12. 17.",
      "거부고객 엑셀 올리기 요청이 거부됐어요. 사유를 확인하세요.12. 16.",
    ]);
    expect(within(n).queryByText(/백업/)).not.toBeInTheDocument();
    expect(calls.some((c) => c.key.includes("/api/admin/"))).toBe(false);
    await user.click(within(n).getByRole("link", { name: "알림" }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/me/));
  });

  it("담당자 소식만 못 불러오면 그 카드에서만 다시 불러온다", async () => {
    let fail = true;
    const user = userEvent.setup();
    const d = dash();
    delete d.notices;
    stub(() => ({ body: d }), {
      "GET /api/me": () => ({ body: staffMe }),
      "GET /api/me/notifications": () => (fail ? { status: 500, body: { error: "X", message: "x" } } : { body: { count: 0, recent: [] } }),
    });
    const { router, qc } = renderApp("/");
    const n = await card("알림");
    const again = await within(n).findByRole("button", { name: "다시 불러오기" });
    fail = false;
    await user.click(again);
    expect(await within(n).findByText("확인할 알림이 없어요.")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
    // 0건이던 뒤에 새로 읽지 못하면 "없어요"로 두지 않는다
    fail = true;
    await act(() => qc.refetchQueries({ queryKey: ["me", "notifications"] }));
    expect(await within(n).findByRole("button", { name: "다시 불러오기" })).toBeInTheDocument();
    expect(within(n).queryByText("확인할 알림이 없어요.")).not.toBeInTheDocument();
  });
});

describe("오늘 설정(#49)", () => {
  const extras: Dashboard["extras"] = {
    month: { month: "2026-12", visitors: 612, supportCustomers: 900 },
    idle: { count: 23, names: ["강하늬", "노은별", "표나래"] },
    life: { quarter: "2026-Q4", customers: 41 },
  };

  it("처음엔 여섯 카드만 기본 자리에. 창에서 켜고 Ctrl+Enter로 저장하면 맨 아래에 붙는다", async () => {
    const user = userEvent.setup();
    const s = server({}, { extras });
    const calls = stub(s.dashboard, { "PUT /api/me/today": s.put });
    const { router } = renderApp("/");
    await screen.findByText("이전 대비 2명(20%) 늘었어요");
    expect(cards()).toEqual(DEFAULT_NAMES);
    const open = screen.getByRole("button", { name: "오늘 설정" });
    await user.click(open);
    const dialog = await screen.findByRole("dialog", { name: "오늘 설정" });
    expect(dialog).toHaveAccessibleDescription("내 오늘 화면에 더 보일 카드를 골라요.");
    expect(within(dialog).getByText(/이용 고객 수 · 오늘 제공된 물품 · 승인 요청 ·/, { selector: "p" })).toBeInTheDocument();
    const sw = within(dialog).getAllByRole("switch");
    expect(sw.map((x) => x.getAttribute("aria-checked"))).toEqual(["false", "false", "false"]);
    expect(sw[0]).toHaveFocus();
    await user.keyboard(" ");
    await user.click(sw[1]!);
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(await screen.findByText("오늘 설정을 저장했어요.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(open).toHaveFocus());
    expect(calls.filter((c) => c.key === "PUT /api/me/today").map((c) => c.body)).toEqual([{ extras: ["month", "idle"] }]);
    expect(cards()).toEqual([...DEFAULT_NAMES, "이번 달 방문", "오래 안 온 지원 고객"]);
    expect(within(await card("이번 달 방문")).getByText("방문률 68%")).toBeInTheDocument();
    expect(screen.getByText("12월에 온 고객 · 지원 고객 900명 가운데")).toBeInTheDocument();
    const idle = await card("오래 안 온 지원 고객");
    expect(within(idle).getByText("강하늬 · 노은별 · 표나래 외 20명")).toBeInTheDocument();
    expect(within(idle).queryByRole("link")).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
  });

  it("담당자 창에는 '내 요청'이고, 취소·Esc는 저장하지 않으며 다시 열면 지금 설정에서 시작한다", async () => {
    const user = userEvent.setup();
    const s = server({ extras: ["life"] }, { extras });
    const calls = stub(s.dashboard, { "GET /api/me": () => ({ body: staffMe }) });
    renderApp("/");
    const life = await card("이번 분기 생명사랑");
    expect(await within(life).findByText("4분기")).toBeInTheDocument();
    expect(within(life).queryByText(/생명사랑을 받은 고객/)).toBeNull();
    expect(within(life).getByRole("link")).toHaveAttribute("href", "/records/life");
    await user.click(screen.getByRole("button", { name: "오늘 설정" }));
    let dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/· 내 요청 ·/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("switch", { name: /생명사랑/ }));
    await user.click(within(dialog).getByRole("button", { name: "처음 자리로" }));
    expect(within(dialog).getByText("저장하면 처음 자리로 돌아가요.")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "오늘 설정" }));
    dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("switch", { name: /생명사랑/ })).toBeChecked();
    expect(within(dialog).queryByText(/저장하면 처음 자리로/)).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    expect(calls.some((c) => c.key.startsWith("PUT"))).toBe(false);
  });

  it("저장하는 동안 두 번 눌러도 한 번만 보내고, 실패하면 창과 고른 것이 그대로 남는다", async () => {
    const user = userEvent.setup();
    let answer!: (r: Reply) => void;
    const s = server();
    const calls = stub(s.dashboard, { "PUT /api/me/today": () => new Promise<Reply>((r) => (answer = r)) });
    renderApp("/");
    await screen.findByText("이전 대비 2명(20%) 늘었어요");
    await user.click(screen.getByRole("button", { name: "오늘 설정" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("switch", { name: /이번 달 방문/ }));
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await user.keyboard("{Control>}{Enter}{/Control}{Escape}");
    expect(calls.filter((c) => c.key.startsWith("PUT"))).toHaveLength(1);
    answer({ status: 500, body: { error: "INTERNAL", message: "처리하지 못했어요." } });
    expect(await screen.findByText("처리하지 못했어요.")).toBeInTheDocument();
    expect(within(dialog).getByRole("switch", { name: /이번 달 방문/ })).toBeChecked();
  });

  it("처음 자리로: 저장하면 기본 배치와 처음 순서로 돌아간다", async () => {
    const user = userEvent.setup();
    const s = server({ order: ["noti", "give", "req", "recent", "exp", "visit"], extras: ["life", "month"] }, { extras });
    const calls = stub(s.dashboard, { "PUT /api/me/today": s.put });
    renderApp("/");
    await card("이번 달 방문");
    expect(cards()).toEqual(["알림", "오늘 제공된 물품", "승인 요청", "최근 상품 내역", "임박 기준일", "이용 고객 수", "이번 분기 생명사랑", "이번 달 방문"]);
    await user.click(screen.getByRole("button", { name: "오늘 설정" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "처음 자리로" }));
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() => expect(cards()).toEqual([...DEFAULT_NAMES, "이번 달 방문", "이번 분기 생명사랑"]));
    expect(calls.find((c) => c.key.startsWith("PUT"))!.body).toEqual({ order: [...TODAY_CARDS], extras: ["month", "life"] });
  });
});

it("켜 둔 카드가 있으면 다른 탭에 갔다 올 때의 스켈레톤에도 그 줄이 있다", async () => {
  stub(server({ extras: ["month", "idle", "life"] }).dashboard);
  const { restore } = stubAnimate();
  try {
    const { router } = renderApp("/");
    await card("이번 달 방문");
    await act(() => router.navigate("/products"));
    await act(() => router.navigate("/"));
    const grids = document.querySelector("[data-curtain] .\\@container")!.firstElementChild!.children;
    expect([...grids].map((g) => g.children.length)).toEqual([6, 3]);
  } finally {
    restore();
  }
});

describe("카드 자리 옮기기(#49)", () => {
  /** jsdom은 자리를 재지 않으므로 여섯 카드는 3×2, 더 볼 카드는 그 아래 한 줄로 둔다(한 칸 100×100). */
  function layout() {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const slot = this.closest<HTMLElement>("[data-slot]");
      if (!slot) return new DOMRect(0, 0, 0, 0);
      const i = [...slot.parentElement!.children].indexOf(slot);
      const extra = ["month", "idle", "life"].includes(slot.dataset.slot!);
      return new DOMRect((i % 3) * 100, extra ? 200 : Math.floor(i / 3) * 100, 100, 100);
    });
  }
  const grip = (r: HTMLElement) => r.querySelector<HTMLElement>("[data-grip]")!;
  const at = (x: number, y: number) => ({ clientX: x, clientY: y, pointerId: 1, isPrimary: true, button: 0 });

  it("손잡이로 끌면 원래 자리와 놓을 자리가 보이고, 놓으면 두 카드가 자리를 바꿔 저장된다. 탭으로 가지 않는다", async () => {
    layout();
    const s = server();
    const calls = stub(s.dashboard, { "PUT /api/me/today": s.put });
    const { router } = renderApp("/");
    await screen.findByText("이전 대비 2명(20%) 늘었어요");
    const noti = await card("알림");
    const g = grip(noti);
    fireEvent.pointerDown(g, at(210, 110));
    fireEvent.pointerMove(g, at(211, 111));
    expect(screen.queryByText("원래 자리")).not.toBeInTheDocument();
    fireEvent.pointerMove(g, at(220, 150));
    expect(screen.getByText("원래 자리")).toBeInTheDocument();
    expect(noti.style.translate).toBe("10px 40px");
    expect(screen.queryByText("놓으면 이 카드와 자리를 바꿔요")).not.toBeInTheDocument();
    fireEvent.pointerMove(g, at(250, 50));
    expect(screen.getByText("놓으면 이 카드와 자리를 바꿔요").closest("[data-slot]")).toHaveAttribute("data-slot", "req");
    fireEvent.pointerUp(g, at(250, 50));
    fireEvent.click(g);
    expect(screen.queryByText("원래 자리")).not.toBeInTheDocument();
    expect(noti.style.translate).toBe("");
    // 저장을 기다리지 않고 바로 바뀐다
    expect(cards()).toEqual(["이용 고객 수", "오늘 제공된 물품", "알림", "최근 상품 내역", "임박 기준일", "승인 요청"]);
    expect(await screen.findByText("카드 자리를 바꿨어요.")).toBeInTheDocument();
    expect(calls.filter((c) => c.key.startsWith("PUT")).map((c) => c.body)).toEqual([{ order: ["visit", "give", "noti", "recent", "exp", "req"] }]);
    expect(router.state.location.pathname).toBe("/");
  });

  it("카드를 덮은 링크는 브라우저가 끌지 않는다. 링크 끌기가 시작되면 옮기던 카드가 취소된다", async () => {
    stub(server().dashboard);
    renderApp("/");
    await screen.findByText("이전 대비 2명(20%) 늘었어요");
    const links = [...document.querySelectorAll<HTMLAnchorElement>("[data-slot] a")];
    expect(links.length).toBeGreaterThan(3);
    expect(links.filter((a) => a.draggable)).toEqual([]);
  });

  it("화면 밖에 걸친 채 놓은 카드가 들어올 때까지 본문이 넘친 쪽을 자른다. 그사이 다시 끌어도 풀리지 않는다", async () => {
    layout();
    const s = server();
    stub(s.dashboard, { "PUT /api/me/today": s.put });
    const { played, restore } = stubAnimate();
    try {
      renderApp("/");
      const g = grip(await card("알림"));
      await screen.findByText("이전 대비 2명(20%) 늘었어요");
      const main = document.querySelector("main")!;
      // 처음 그릴 때의 움직임은 끝난 것으로.
      for (const p of [...played]) p.finish();
      expect(main.style.overflow).toBe("");
      const landing = () => played.filter((p) => Array.isArray(p.frames) && p.frames.some((f) => f.translate === "0px 0px"));
      const lift = () => {
        fireEvent.pointerDown(g, at(210, 110));
        fireEvent.pointerMove(g, at(250, 190));
      };
      lift();
      expect(main.style.overflow).toBe("clip");
      fireEvent.pointerUp(g, at(250, 190));
      expect(main.style.overflow).toBe("clip");
      lift();
      landing()[0]!.finish();
      expect(main.style.overflow).toBe("clip");
      fireEvent.pointerUp(g, at(250, 190));
      landing()[1]!.finish();
      expect(main.style.overflow).toBe("");
    } finally {
      restore();
    }
  });

  it("Esc·화면 밖·다른 줄·창 전환에서는 옮기지 않는다", async () => {
    layout();
    const s = server({ extras: ["month", "idle"] });
    const calls = stub(s.dashboard, { "PUT /api/me/today": s.put });
    renderApp("/");
    const month = await card("이번 달 방문");
    await screen.findByText("이전 대비 2명(20%) 늘었어요");
    const before = cards();
    const g = grip(await card("알림"));
    const start = () => {
      fireEvent.pointerDown(g, at(210, 110));
      fireEvent.pointerMove(g, at(50, 50));
      expect(screen.getByText("놓으면 이 카드와 자리를 바꿔요")).toBeInTheDocument();
    };
    start();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByText("원래 자리")).not.toBeInTheDocument();
    fireEvent.pointerUp(g, at(50, 50));
    start();
    fireEvent.pointerUp(g, at(-20, 50));
    start();
    fireEvent.blur(window);
    fireEvent.pointerUp(g, at(50, 50));
    // 위 카드를 아래 줄로, 아래 카드를 위로
    start();
    fireEvent.pointerMove(g, at(50, 250));
    expect(screen.queryByText("놓으면 이 카드와 자리를 바꿔요")).not.toBeInTheDocument();
    fireEvent.pointerUp(g, at(50, 250));
    fireEvent.pointerDown(grip(month), at(10, 210));
    fireEvent.pointerMove(grip(month), at(50, 50));
    expect(screen.queryByText("놓으면 이 카드와 자리를 바꿔요")).not.toBeInTheDocument();
    fireEvent.pointerUp(grip(month), at(50, 50));
    expect(cards()).toEqual(before);
    expect(calls.some((c) => c.key.startsWith("PUT"))).toBe(false);
  });

  it("카드를 고른 채 Alt+화살표로 그 방향 카드와 바꾸고, 초점은 옮긴 카드에 남는다", async () => {
    const user = userEvent.setup();
    const s = server({ extras: ["month", "idle"] });
    const calls = stub(s.dashboard, { "PUT /api/me/today": s.put });
    const { router } = renderApp("/");
    await screen.findByText("이전 대비 2명(20%) 늘었어요");
    const recent = within(await card("최근 상품 내역")).getByRole("link");
    recent.focus();
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    expect(cards().slice(0, 6)).toEqual(["이용 고객 수", "오늘 제공된 물품", "승인 요청", "임박 기준일", "최근 상품 내역", "알림"]);
    expect(recent).toHaveFocus();
    // 잇따라 눌러도 순서대로 저장된다
    await user.keyboard("{Alt>}{ArrowUp}{ArrowLeft}{/Alt}");
    expect(cards().slice(0, 6)).toEqual(["최근 상품 내역", "이용 고객 수", "승인 요청", "임박 기준일", "오늘 제공된 물품", "알림"]);
    expect(recent).toHaveFocus();
    // 더 갈 자리가 없으면 그대로(뒤로 가기도 막는다)
    expect(fireEvent.keyDown(recent, { key: "ArrowLeft", altKey: true })).toBe(false);
    expect(fireEvent.keyDown(recent, { key: "ArrowUp", altKey: true })).toBe(false);
    await waitFor(() => expect(calls.filter((c) => c.key.startsWith("PUT"))).toHaveLength(3));
    await waitFor(() => expect(s.state.settings.order).toEqual(["recent", "visit", "req", "exp", "give", "noti"]));
    // 갈 곳 없는 카드도 고를 수 있고, 아래 줄은 아래 줄끼리만
    const idle = await card("오래 안 온 지원 고객");
    idle.focus();
    await user.keyboard("{Alt>}{ArrowUp}{ArrowLeft}{/Alt}");
    await waitFor(() => expect(s.state.settings.extras).toEqual(["idle", "month"]));
    expect(idle).toHaveFocus();
    expect(cards().slice(6)).toEqual(["오래 안 온 지원 고객", "이번 달 방문"]);
    expect(router.state.location.pathname).toBe("/");
  });

  it("저장하지 못하면 원래 자리로 돌아가고 알린다", async () => {
    const user = userEvent.setup();
    const s = server();
    stub(s.dashboard, { "PUT /api/me/today": () => ({ status: 500, body: { error: "INTERNAL", message: "지금은 저장할 수 없어요." } }) });
    renderApp("/");
    await screen.findByText("이전 대비 2명(20%) 늘었어요");
    (await card("임박 기준일")).focus();
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    expect(await screen.findByText("지금은 저장할 수 없어요.")).toBeInTheDocument();
    await waitFor(() => expect(cards()).toEqual(DEFAULT_NAMES));
  });

  it("좁은 창에서 두 칸이면 두 칸에 맞춰 움직인다", () => {
    expect(neighbor(1, 6, 2, "ArrowDown")).toBe(3);
    expect(neighbor(1, 6, 2, "ArrowRight")).toBeNull();
    expect(neighbor(5, 6, 3, "ArrowUp")).toBe(2);
    expect(neighbor(0, 2, 2, "ArrowDown")).toBeNull();
    expect(neighbor(0, 1, 1, "ArrowRight")).toBeNull();
  });
});

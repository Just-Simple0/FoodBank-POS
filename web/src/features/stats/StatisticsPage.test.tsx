import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Candidate, Handler, LifeRow, Overview, ProvisionRow, SwapTarget, VisitRow } from "../../api/stats";
import { formatDateTime, todayKst } from "../../lib/format";
import { me } from "../../test/fixtures";
import { stubGlow } from "../../test/motion";
import { renderApp } from "../../test/render";
import { swapWhen } from "./CandidateSearch";
import { REQUESTED } from "./messages";
import { addDays, visitRange } from "./periods";

// 모두 지어낸 가짜 데이터.
let glow: ReturnType<typeof stubGlow> | null = null;
afterEach(() => {
  glow?.restore();
  glow = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Reply = { status?: number; body?: unknown };
type Route = (url: URL, init: RequestInit | undefined) => Reply | undefined | Promise<Reply | undefined>;

/** 주소의 경로로 고르는 가짜 응답(검색 조건은 url.searchParams로 본다). */
function stub(routes: Record<string, Route>) {
  const calls: { url: URL; init: RequestInit | undefined }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1");
      calls.push({ url, init });
      const r = await routes[`${init?.method ?? "GET"} ${url.pathname}`]?.(url, init);
      if (!r) return new Response(JSON.stringify({ error: "NOT_FOUND", message: "없는 주소예요." }), { status: 404 });
      return new Response(r.body === undefined ? "" : JSON.stringify(r.body), { status: r.status ?? 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  return calls;
}

const staffMe = () => me({ user: { id: 2, displayName: "이사무", role: "staff", status: "active" } });

const overview = (over: Partial<Overview> = {}): Overview => ({
  refDay: "2026-12-16",
  prevDay: "2026-12-15",
  holidaysUnknown: false,
  daily: { visitors: 12, prevVisitors: 10, items: 30, prevItems: 40 },
  month: { month: "2026-12", visitors: 50 },
  supportCustomers: 200,
  ...over,
});

const prov = (over: Partial<ProvisionRow> = {}): ProvisionRow => ({
  id: 7,
  customerId: 3,
  customerName: "김하늘",
  customerBirth: "1950-01-02",
  providedAt: "2026-12-16T01:05:00.000Z",
  handledBy: "kim.manager@example.com",
  handlerName: "김관리",
  note: "",
  total: 6.5,
  lifelove: true,
  version: 1,
  items: [
    { name: "쌀 10kg", category: "곡류", price: 5, quantity: 1 },
    { name: "두부", category: "", price: 1.5, quantity: 1 },
  ],
  ...over,
});

const visit = (over: Partial<VisitRow> = {}): VisitRow => ({ key: "c3", customerId: 3, name: "김하늘", birth: "1950-01-02", dates: ["2026-11-02", "2026-12-16"], ...over });
const life = (over: Partial<LifeRow> = {}): LifeRow => ({
  id: 7,
  customerId: 3,
  name: "김하늘",
  birth: "1950-01-02",
  gender: "여",
  providedAt: "2026-12-16T01:05:00.000Z",
  version: 1,
  ...over,
});

const cand = (over: Partial<Candidate> = {}): Candidate => ({ id: 9, name: "이바다", birth: "1960-03-04", gender: "남", phone: "01000000001", receivedOn: null, swaps: [], ...over });

const HANDLERS: Handler[] = [
  { login: "kim.manager@example.com", name: "김관리" },
  { login: "park@example.com", name: "박도움" },
  { login: "main-pc:12", name: "이수아" },
];

function base(who = me(), extra: Record<string, Route> = {}) {
  return stub({
    "GET /api/me": () => ({ body: who }),
    "GET /api/admin/notifications": () => ({ body: { notifications: [] } }),
    "GET /api/stats/overview": () => ({ body: overview() }),
    "GET /api/stats/provisions": () => ({ body: { provisions: [prov()], total: 1, page: 1, pageSize: 20 } }),
    "GET /api/stats/provisions/7": () => ({ body: { provision: prov(), customer: { id: 3, gender: "여", phone: "01000002817" } } }),
    "GET /api/stats/provisions/7/candidates": () => ({ body: { customers: [cand()] } }),
    "GET /api/stats/handlers": () => ({ body: { handlers: HANDLERS } }),
    "GET /api/stats/visits/day": () => ({ body: { provisions: [prov({ note: "문 앞까지 들어 드림" })] } }),
    "GET /api/stats/visits": () => ({ body: { visits: [visit()], total: 1, page: 1, pageSize: 20 } }),
    "GET /api/stats/lifelove": () => ({ body: { lifelove: [life({ userType: "독거노인", category: "기초수급" })], total: 1, page: 1, pageSize: 20 } }),
    "GET /api/stats/month": (u) => ({ body: { month: u.searchParams.get("month"), days: [{ day: `${u.searchParams.get("month")}-01`, visitors: 3 }], total: 3 } }),
    ...extra,
  });
}

const lastCall = (calls: ReturnType<typeof stub>, path: string) => [...calls].reverse().find((c) => c.url.pathname === path);

const row = (name: RegExp | string) => screen.findByRole("row", { name });
const search = () => screen.getByRole("searchbox", { name: "기록 검색하기" });
const body = (calls: ReturnType<typeof stub>, path: string) => JSON.parse(String(lastCall(calls, path)!.init!.body));
const confirmRequired = { status: 409, body: { error: "CONFIRM_REQUIRED", message: "확인이 필요한 내용이 있어요.", details: { violations: [], lifeloveRepeat: { quarter: "2026-Q4" } } } };

const CHANGE = "고객 변경하기";

/** 김하늘의 제공 내역 판을 연다. */
async function openPanel(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByText("김하늘"));
  return screen.findByRole("complementary", { name: "김하늘 고객 제공 내역 고치기" });
}
/** 고객 찾기 칸. 아직 닫혀 있으면 「고객 변경하기」로 연다. */
async function customerBox(user: ReturnType<typeof userEvent.setup>, panel: HTMLElement) {
  const open = within(panel).queryByRole("button", { name: CHANGE });
  if (open) await user.click(open);
  const box = within(panel).getByRole("combobox", { name: "고객" });
  expect(box).toHaveFocus();
  return box;
}
/** 판에서 바꿀 고객으로 이바다를 고른다. */
async function pickNew(user: ReturnType<typeof userEvent.setup>, panel: HTMLElement) {
  await user.type(await customerBox(user, panel), "이바");
  await within(panel).findByRole("option", { name: /이바다/ });
  await user.keyboard("{Enter}");
  expect(within(panel).getByText("바꿀 고객")).toBeInTheDocument();
}

describe("숫자 카드", () => {
  it("앞 문 연 날과 견준 변화를 색 없이 말로 보이고, 날짜별 방문 창을 연다", async () => {
    const user = userEvent.setup();
    base(me(), {
      "GET /api/stats/month": (u) => {
        const m = u.searchParams.get("month")!;
        return { body: { month: m, days: [{ day: `${m}-01`, visitors: 3 }, { day: `${m}-02`, visitors: 0 }], total: 3 } };
      },
    });
    renderApp("/records");
    const visitors = await screen.findByRole("region", { name: "일일 방문 인원" });
    expect(await within(visitors).findByText("12")).toBeInTheDocument();
    expect(within(visitors).getByText("12. 16.(수)")).toBeInTheDocument();
    expect(visitors).toHaveTextContent("12. 15.(화)보다 2명(20%) 늘었어요");
    expect(screen.getByRole("region", { name: "일일 제공 수량" })).toHaveTextContent("12. 15.(화)보다 10개(25%) 줄었어요");
    const month = screen.getByRole("region", { name: "월간 방문 인원" });
    expect(month).toHaveTextContent("방문률 25% · 지원 고객 200명 중");

    const open = within(month).getByRole("button", { name: "날짜별 보기" });
    await user.click(open);
    const dialog = await screen.findByRole("dialog", { name: "월별 일일 방문" });
    expect(await within(dialog).findByText("12. 1.(화)")).toBeInTheDocument();
    // 문 닫은 날은 빼고 센다
    expect(within(dialog).queryByText("12. 2.(수)")).toBeNull();
    expect(within(dialog).getByText("12월 합계 · 문 연 날 1일")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "이전 달" }));
    expect(await within(dialog).findByText("11. 1.(일)")).toBeInTheDocument();
    // 닫혀 사라지는 창에도 보던 달이 그대로 있다
    await user.keyboard("{Escape}");
    await waitFor(() => expect(open).toHaveFocus());
    expect(dialog).toHaveTextContent("11월 합계");
    expect(dialog).toHaveTextContent("이전 달");
  });

  it("공휴일을 못 받으면 그렇게 알린다. 앞 값이 0이면 %는 빼고, 같으면 같다고", async () => {
    base(me(), { "GET /api/stats/overview": () => ({ body: overview({ holidaysUnknown: true, daily: { visitors: 5, prevVisitors: 5, items: 4, prevItems: 0 } }) }) });
    renderApp("/records");
    expect(await screen.findByText(/공휴일 목록을 받아오지 못해/)).toBeInTheDocument();
    expect(screen.getByText("12. 15.(화)와 같아요")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "일일 제공 수량" })).toHaveTextContent("12. 15.(화)보다 4개 늘었어요");
  });

  it("숫자를 못 불러와도 표는 그대로 쓰고, 카드에서 다시 불러온다", async () => {
    const user = userEvent.setup();
    let fail = true;
    base(me(), { "GET /api/stats/overview": () => (fail ? { status: 500, body: { error: "X", message: "x" } } : { body: overview() }) });
    renderApp("/records");
    const retry = await screen.findByRole("button", { name: "숫자 다시 불러오기" });
    expect(await screen.findByText("김하늘")).toBeInTheDocument();
    fail = false;
    await user.click(retry);
    expect(await within(screen.getByRole("region", { name: "일일 방문 인원" })).findByText("12")).toBeInTheDocument();
  });
});

describe("제공 내역", () => {
  it("품목을 줄마다 보이고, 검색·찾을 칸·기간·정렬이 요청에 실린다", async () => {
    const user = userEvent.setup();
    const calls = base();
    renderApp("/records");
    expect(await screen.findByRole("heading", { level: 1, name: "제공 내역" })).toBeInTheDocument();
    const table = await screen.findByRole("table", { name: "제공 내역" });
    expect(await within(table).findByText("김하늘")).toBeInTheDocument();
    expect(within(table).getByText("생명사랑")).toBeInTheDocument();
    expect(within(table).getByText("쌀 10kg")).toBeInTheDocument();
    expect(within(table).getByText("소계")).toBeInTheDocument();
    expect(within(table).getByText("6.5점")).toBeInTheDocument();
    // 들어오면 커서는 찾기 칸에
    expect(search()).toHaveFocus();

    const today = todayKst();
    const p = () => lastCall(calls, "/api/stats/provisions")!.url.searchParams;
    // 처음엔 오늘, 최신순
    expect([p().get("from"), p().get("to"), p().get("sort"), p().get("dir"), p().get("pageSize")]).toEqual([today, today, "date", "desc", "20"]);
    expect(screen.getByRole("navigation", { name: "쪽 이동" })).toHaveTextContent("오늘 1건");

    await user.click(screen.getByRole("radio", { name: "어제" }));
    const y = addDays(today, -1);
    await waitFor(() => expect(p().get("from")).toBe(y));

    await user.type(search(), "하늘");
    await waitFor(() => expect(p().get("q")).toBe("하늘"));
    // 칸을 고르면 그 칸에서만
    await user.selectOptions(screen.getByLabelText("찾을 칸"), "items");
    await user.click(screen.getByLabelText("정확히 일치"));
    await waitFor(() => expect([p().get("q"), p().get("field"), p().get("fq"), p().get("exact")]).toEqual([null, "items", "하늘", "1"]));

    await user.selectOptions(screen.getByLabelText("한 쪽에 보일 줄 수"), "50");
    await waitFor(() => expect(p().get("pageSize")).toBe("50"));
    await user.click(within(screen.getByRole("table", { name: "제공 내역" })).getByRole("button", { name: /고객/ }));
    await waitFor(() => expect(p().get("sort")).toBe("name"));
    // 처음 순서(제공일시 최신순)로 풀리지 않고 누른 열에서 오름·내림만 오간다
    const head = (name: RegExp) => within(screen.getByRole("table", { name: "제공 내역" })).getByRole("columnheader", { name });
    for (const [name, dir] of [[/고객/, "descending"], [/고객/, "ascending"], [/제공일시/, "ascending"], [/제공일시/, "descending"], [/제공일시/, "ascending"]] as const) {
      await user.click(within(head(name)).getByRole("button"));
      await waitFor(() => expect(head(name)).toHaveAttribute("aria-sort", dir));
    }
    expect(calls.map((c) => c.url.searchParams).some((q) => q.get("sort") === "date" && q.get("dir") === "asc")).toBe(true);
  });

  it("이번 제공 비고는 표 끝 칸에 두 줄까지 보이고, 판에서 전부 보되 고치지는 않는다", async () => {
    const user = userEvent.setup();
    const long = "쌀은 다음 방문 때 드리기로 함. ".repeat(6).trim();
    base(me(), {
      "GET /api/stats/provisions": () => ({ body: { provisions: [prov({ note: long }), prov({ id: 8, customerName: "박구름", note: "" })], total: 2, page: 1, pageSize: 20 } }),
      "GET /api/stats/provisions/7": () => ({ body: { provision: prov({ note: long }), customer: null } }),
    });
    renderApp("/records");
    const cell = await screen.findByText(long);
    expect(screen.getAllByRole("columnheader").at(-1)).toHaveTextContent("비고");
    expect(cell).toHaveClass("line-clamp-2");
    expect(cell).toHaveAttribute("title", long);

    const panel = await openPanel(user);
    expect(within(panel).getByText(long)).toBeInTheDocument();
    expect(within(panel).getByText(/바꾸려면 창구의 ‘물품 교환’을 써 주세요/)).toBeInTheDocument();
    expect(within(panel).queryByRole("textbox", { name: /비고/ })).not.toBeInTheDocument();
  });

  it.each([
    ["제공 내역", "", "/api/stats/provisions", { provisions: [prov()] }],
    ["방문", "/visits", "/api/stats/visits", { visits: [visit()] }],
    ["생명사랑", "/life", "/api/stats/lifelove", { lifelove: [life()] }],
  ])("%s: 없던 기록이 그사이 생겼으면 같은 말로 다시 Enter를 눌러 새로 받는다(#97)", async (_, tab, path, rows) => {
    const user = userEvent.setup();
    let there = false;
    const empty = Object.fromEntries(Object.keys(rows).map((k) => [k, []]));
    const calls = base(me(), {
      [`GET ${path}`]: (u) => ({ body: there || !u.searchParams.get("q") ? { ...rows, total: 1, page: 1, pageSize: 20 } : { ...empty, total: 0, page: 1, pageSize: 20 } }),
    });
    renderApp(`/records${tab}`);
    await row(/김하늘/);
    await user.type(search(), "김하늘{Enter}");
    expect(await screen.findByText(/^‘김하늘’.*없어요$/)).toBeInTheDocument();
    there = true;
    const before = calls.filter((c) => c.url.pathname === path).length;
    await user.keyboard("{Enter}");
    expect(await row(/김하늘/)).toBeInTheDocument();
    expect(calls.filter((c) => c.url.pathname === path)).toHaveLength(before + 1);
  });

  it("찾기 칸에서 ↓, ↑↓, Enter로 판을 열고 주소에 남는다. Esc로 닫으면 그 줄로 돌아온다", async () => {
    const user = userEvent.setup();
    const calls = base(me(), {
      "GET /api/stats/provisions": () => ({ body: { provisions: [prov({ id: 5, customerName: "한가람" }), prov()], total: 2, page: 1, pageSize: 20 } }),
    });
    const { router } = renderApp("/records");
    await screen.findByText("김하늘");
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    const panel = await screen.findByRole("complementary", { name: "김하늘 고객 제공 내역 고치기" });
    expect(router.state.location.pathname).toBe("/records/7");
    // 처리자(고르개)가 아니라 「고객 변경하기」에서 시작한다. 이어서 ↓를 눌러도 처리자가 바뀌지 않고, 누른 채인 Enter로 찾기 칸이 열리지 않는다
    expect(within(panel).getByRole("button", { name: CHANGE })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(within(panel).getByLabelText("처리자")).toHaveValue("kim.manager@example.com");
    expect(fireEvent.keyDown(document.activeElement!, { key: "Enter", repeat: true })).toBe(false);
    expect(within(panel).queryByRole("combobox", { name: "고객" })).toBeNull();
    expect(within(panel).getByRole("button", { name: "저장" })).toBeDisabled();
    // 이름으로 보이고, 지금 쓰는 직원 모두에서 고른다
    await waitFor(() => expect(within(within(panel).getByLabelText("처리자")).getAllByRole("option").map((o) => o.textContent)).toEqual(["김관리", "박도움", "이수아"]));
    expect(within(panel).getByLabelText("처리자")).toHaveDisplayValue("김관리");
    // 처리자와 제공일시는 아래 칸에만 있다(#108)
    expect(panel).not.toHaveTextContent("처리 김관리");
    expect(within(panel).getByText("제공일시").nextElementSibling).toHaveTextContent(formatDateTime(prov().providedAt));
    expect(await within(panel).findByText("여 · 1950. 1. 2. · 010-0000-2817")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
    expect(screen.queryByRole("complementary", { name: /제공 내역/ })).toBeNull();
    await waitFor(() => expect(screen.getByRole("row", { name: /김하늘/ })).toHaveFocus());
    expect(calls.some((c) => c.init?.method === "PATCH")).toBe(false);
  });

  it("주소로 바로 열면 그 제공의 날짜 목록을 왼쪽에 보인다", async () => {
    const calls = base();
    renderApp("/records/7");
    expect(await screen.findByRole("complementary", { name: "김하늘 고객 제공 내역 고치기" })).toBeInTheDocument();
    await waitFor(() => {
      const p = lastCall(calls, "/api/stats/provisions")!.url.searchParams;
      expect([p.get("from"), p.get("to")]).toEqual(["2026-12-16", "2026-12-16"]);
    });
  });

  it("이미 지워진 제공의 주소면 알리고 목록으로 돌아간다. 모르는 주소는 없는 화면", async () => {
    base(me(), { "GET /api/stats/provisions/99": () => ({ status: 404, body: { error: "PROVISION_NOT_FOUND", message: "제공 기록을 찾지 못했어요." } }) });
    const { router } = renderApp("/records/99");
    expect((await screen.findAllByText("이미 지워진 제공 내역이에요. 목록을 새로 불러왔어요.")).length).toBeGreaterThan(0);
    await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
    await router.navigate("/records/abc");
    await waitFor(() => expect(screen.queryByRole("table", { name: "제공 내역" })).toBeNull());
  });

  it("책임자가 고객을 바꿔 고치면 불러온 판으로 바로 저장하고, 그 줄로 돌아온다", async () => {
    glow = stubGlow();
    const user = userEvent.setup();
    const calls = base(me(), { "PATCH /api/provisions/7": () => ({ body: { provision: { id: 7, version: 2 } } }) });
    const { router } = renderApp("/records");
    const panel = await openPanel(user);
    expect(within(panel).getByRole("button", { name: "저장" })).toBeDisabled();
    await pickNew(user, panel);
    expect(within(panel).getByRole("button", { name: "되돌리기" })).toHaveFocus();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect((await screen.findAllByText("제공 내역을 고쳤어요.")).length).toBeGreaterThan(0);
    expect(body(calls, "/api/provisions/7")).toEqual({ version: 1, customerId: 9 });
    await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
    const saved = await row(/김하늘/);
    await waitFor(() => expect(saved).toHaveFocus());
    await waitFor(() => expect(glow!.ids()).toEqual(["7"]));
    expect(glow!.columns()).toEqual(["name", "birth"]);
  });

  it("이 달에 이미 받은 고객은 까닭과 함께 흐리게 보이고 고를 수 없다", async () => {
    const user = userEvent.setup();
    const calls = base(me(), {
      "GET /api/stats/provisions/7/candidates": () => ({ body: { customers: [cand({ id: 4, name: "이바람", receivedOn: "2026-12-03" }), cand(), cand({ id: 12, name: "이바위", phone: null })] } }),
    });
    renderApp("/records");
    const panel = await openPanel(user);
    const input = await customerBox(user, panel);
    await user.type(input, "이바");
    expect(await within(panel).findByText("‘이바’로 시작하는 지원 고객 3명")).toBeInTheDocument();
    expect(lastCall(calls, "/api/stats/provisions/7/candidates")!.url.searchParams.get("q")).toBe("이바");
    const got = within(panel).getByRole("option", { name: /이바람/ });
    expect(got).toHaveAttribute("aria-disabled", "true");
    expect(got).toHaveTextContent("12월에 이미 받았어요");
    await user.click(got);
    expect(within(panel).queryByText("바꿀 고객")).toBeNull();
    // ↑↓는 고를 수 있는 줄만 오간다
    expect(within(panel).getByRole("option", { name: /이바다/ })).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{ArrowDown}");
    expect(within(panel).getByRole("option", { name: /이바위.*전화번호 없음/ })).toHaveAttribute("aria-selected", "true");
    // Esc는 찾기 칸만 닫는다
    await user.keyboard("{Escape}");
    expect(within(panel).queryByRole("listbox")).toBeNull();
    expect(panel).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: CHANGE })).toHaveFocus();
  });

  it("고객 찾기 칸은 「고객 변경하기」를 눌러야 안내와 함께 나오고, 「그만두기」나 Esc로 그 칸만 닫힌다(#107)", async () => {
    const user = userEvent.setup();
    base();
    const { router } = renderApp("/records");
    const panel = await openPanel(user);
    const box = () => within(panel).queryByRole("combobox", { name: "고객" });
    const change = () => within(panel).getByRole("button", { name: CHANGE });
    expect(box()).toBeNull();
    expect(panel).not.toHaveTextContent("지원 고객만 고를 수 있어요");
    expect(change()).toHaveFocus();
    // 마우스 없이
    await user.keyboard("{Enter}");
    expect(box()).toHaveFocus();
    expect(panel).toHaveTextContent("지원 고객만 고를 수 있어요");
    expect(within(panel).queryByRole("button", { name: CHANGE })).toBeNull();
    // Esc는 그것이 닫는 단추 하나에만 적는다
    const esc = () => within(panel).getAllByRole("button").filter((b) => b.textContent?.includes("Esc")).map((b) => b.textContent);
    expect(esc()).toEqual(["그만두기Esc"]);
    await user.click(within(panel).getByRole("button", { name: "빼기" }));
    expect(esc()).toEqual(["취소Esc"]);
    await user.keyboard("{Escape}");
    expect(box()).toBeInTheDocument();
    expect(esc()).toEqual(["그만두기Esc"]);
    await user.click(within(panel).getByRole("button", { name: /^그만두기/ }));
    expect(esc()).toEqual(["취소Esc"]);
    expect(box()).toBeNull();
    expect(panel).not.toHaveTextContent("지원 고객만 고를 수 있어요");
    expect(change()).toHaveFocus();
    // 찾기 칸 밖(처리자)에 있어도 Esc는 찾기 칸부터
    await user.click(change());
    await user.click(within(panel).getByLabelText("처리자"));
    await user.keyboard("{Escape}");
    expect(box()).toBeNull();
    expect(change()).toHaveFocus();
    expect(router.state.location.pathname).toBe("/records/7");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
  });

  it("처리자를 고친 채 찾기 칸에서 Esc를 누르면 그 칸만 닫고, 고친 것은 그대로 두고 묻지 않는다(#107)", async () => {
    const user = userEvent.setup();
    base();
    renderApp("/records");
    const panel = await openPanel(user);
    await within(panel).findByRole("option", { name: "박도움" });
    const handler = within(panel).getByLabelText("처리자");
    await user.selectOptions(handler, "박도움");
    await user.type(await customerBox(user, panel), "이바");
    await user.keyboard("{Escape}");
    expect(within(panel).queryByRole("combobox", { name: "고객" })).toBeNull();
    expect(within(panel).queryByRole("group", { name: "고친 내용을 버릴까요?" })).toBeNull();
    expect(handler).toHaveDisplayValue("박도움");
    await user.keyboard("{Escape}");
    expect(await within(panel).findByRole("group", { name: "고친 내용을 버릴까요?" })).toBeInTheDocument();
  });

  const swapCand = (over: Partial<Candidate> = {}) =>
    cand({ id: 4, name: "이바람", receivedOn: "2026-12-03", swaps: [{ id: 21, version: 3, providedAt: "2026-12-03T01:00:00Z", lifelove: false, total: 6, items: [{ name: "라면", quantity: 3 }, { name: "김", quantity: 1 }] }], ...over });

  it("이 달에 받은 고객을 고르면 두 제공의 고객을 맞바꾼다(#21)", async () => {
    const user = userEvent.setup();
    const calls = base(me(), {
      "GET /api/stats/provisions/7/candidates": () => ({ body: { customers: [swapCand(), cand()] } }),
      "PATCH /api/provisions/7": () => ({ body: { provision: { id: 7, version: 2 } } }),
    });
    renderApp("/records");
    const panel = await openPanel(user);
    await user.type(await customerBox(user, panel), "이바");
    const got = await within(panel).findByRole("option", { name: /이바람.*12\. 3\. 10:00에 받음 · 라면 외 1개 · 6점.*맞바꾸기/ });
    // 위에 있어도, 그냥 옮길 수 있는 고객에서 시작한다.
    expect(within(panel).getByRole("option", { name: /이바다/ })).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{ArrowDown}");
    expect(got).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Enter}");
    expect(within(panel).getByText("맞바꿀 고객")).toBeInTheDocument();
    expect(within(panel).getByText("이 제공").nextElementSibling).toHaveTextContent(/김하늘 → 이바람$/);
    expect(within(panel).getByText("맞바꿀 제공").nextElementSibling).toHaveTextContent(/^12\. 3\. 10:00 · 라면 외 1개 · 6점\s*이바람 → 김하늘$/);
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect((await screen.findAllByText("두 제공의 고객을 맞바꿨어요.")).length).toBeGreaterThan(0);
    expect(body(calls, "/api/provisions/7")).toEqual({ version: 1, swapWith: { id: 21, version: 3 } });
  });

  it("같은 고객이 같은 날 같은 것을 두 번 받았어도 시각으로 가려 고른다(#21)", async () => {
    const user = userEvent.setup();
    const first = swapCand().swaps[0]!;
    const calls = base(me(), {
      "GET /api/stats/provisions/7/candidates": () => ({ body: { customers: [swapCand({ swaps: [first, { ...first, id: 22, version: 0, providedAt: "2026-12-03T05:30:00Z" }] })] } }),
      "PATCH /api/provisions/7": () => ({ body: { provision: { id: 7, version: 2 } } }),
    });
    renderApp("/records");
    const panel = await openPanel(user);
    const input = await customerBox(user, panel);
    await user.type(input, "이바");
    const list = () => within(panel).findByRole("listbox", { name: "고객 목록" });
    expect((await within(await list()).findAllByRole("option")).map((o) => /12\. 3\. \d\d:\d\d/.exec(o.textContent)?.[0])).toEqual(["12. 3. 10:00", "12. 3. 14:30"]);
    await user.keyboard("{Enter}");
    const other = () => within(panel).getByText("맞바꿀 제공").nextElementSibling;
    expect(other()).toHaveTextContent(/^12\. 3\. 10:00 ·/);
    await user.click(within(panel).getByRole("button", { name: "되돌리기" }));
    await user.type(await customerBox(user, panel), "이바");
    await within(await list()).findAllByRole("option");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(other()).toHaveTextContent(/^12\. 3\. 14:30 ·/);
    await user.click(within(panel).getByRole("button", { name: "저장" }));
    await screen.findAllByText("두 제공의 고객을 맞바꿨어요.");
    expect(body(calls, "/api/provisions/7")).toEqual({ version: 1, swapWith: { id: 22, version: 0 } });
  });

  it("같은 분에 받은 제공이 둘이면 몇 번째인지로 가린다", () => {
    const [a] = swapCand().swaps as [SwapTarget];
    const b = { ...a, id: 22, providedAt: "2026-12-03T01:00:40Z" };
    const c = { ...a, id: 23, providedAt: "2026-12-03T01:01:00Z" };
    const at = (s: SwapTarget) => swapWhen(s, [a, b, c]);
    expect([a, b, c].map(at)).toEqual(["12. 3. 10:00(1번째)", "12. 3. 10:00(2번째)", "12. 3. 10:01"]);
  });

  it("맞바꾸기를 되돌리고 다른 고객을 고르면 옮기기로 보낸다", async () => {
    const user = userEvent.setup();
    const calls = base(me(), {
      "GET /api/stats/provisions/7/candidates": (u) => ({ body: { customers: u.searchParams.get("q") === "이바람" ? [swapCand()] : [cand()] } }),
      "PATCH /api/provisions/7": () => ({ body: { provision: { id: 7, version: 2 } } }),
    });
    renderApp("/records");
    const panel = await openPanel(user);
    await user.type(await customerBox(user, panel), "이바람");
    await within(panel).findByRole("option", { name: /맞바꾸기/ });
    await user.keyboard("{Enter}");
    await user.click(within(panel).getByRole("button", { name: "되돌리기" }));
    await pickNew(user, panel);
    await user.click(within(panel).getByRole("button", { name: "저장" }));
    await screen.findAllByText("제공 내역을 고쳤어요.");
    expect(body(calls, "/api/provisions/7")).toEqual({ version: 1, customerId: 9 });
  });

  it("맞바꿀 때 생명사랑이 겹치면 겹치는 고객 이름으로 묻고, 상대 제공이 바뀌었으면 다시 고르게 한다", async () => {
    const user = userEvent.setup();
    let patches = 0;
    const calls = base(me(), {
      "GET /api/stats/provisions/7/candidates": () => ({ body: { customers: [swapCand()] } }),
      "PATCH /api/provisions/7": () =>
        patches++ === 0
          ? { status: 409, body: { error: "CONFIRM_REQUIRED", message: "확인이 필요한 내용이 있어요.", details: { violations: [], lifeloveRepeat: { quarter: "2026-Q4", customerName: "김하늘" } } } }
          : { status: 409, body: { error: "SWAP_CHANGED", message: "맞바꿀 제공이 그사이 바뀌었거나 지워졌어요. 고객을 다시 골라 주세요." } },
    });
    renderApp("/records");
    const panel = await openPanel(user);
    await user.type(await customerBox(user, panel), "이바");
    await within(panel).findByRole("option", { name: /맞바꾸기/ });
    await user.keyboard("{Enter}");
    await user.click(within(panel).getByRole("button", { name: "저장" }));
    const ask = await within(panel).findByRole("group", { name: "그래도 두 제공의 고객을 맞바꿀까요?" });
    expect(ask).toHaveTextContent("김하늘 고객은 이 제공의 분기(2026년 4분기)에 이미 생명사랑을 받았어요.");
    await user.click(within(ask).getByRole("button", { name: "그래도 저장" }));
    expect((await screen.findAllByText(/맞바꿀 제공이 그사이/)).length).toBeGreaterThan(0);
    expect(body(calls, "/api/provisions/7")).toEqual({ version: 1, swapWith: { id: 21, version: 3 }, confirm: { lifeloveRepeat: true } });
    expect(within(panel).queryByText("맞바꿀 고객")).toBeNull();
    await waitFor(() => expect(within(panel).getByRole("combobox", { name: "고객" })).toHaveFocus());
  });

  it("고른 뒤 이름을 바로 치면 찾기 칸으로 돌아간다", async () => {
    const user = userEvent.setup();
    base();
    renderApp("/records");
    const panel = await openPanel(user);
    await pickNew(user, panel);
    await user.keyboard("박");
    expect(within(panel).queryByText("바꿀 고객")).toBeNull();
    expect(within(panel).getByRole("combobox", { name: "고객" })).toHaveFocus();
  });

  it("바꿀 고객이 그 분기에 생명사랑을 받았으면 판 아래에서 확인을 받고 다시 보낸다", async () => {
    const user = userEvent.setup();
    let patches = 0;
    const calls = base(me(), { "PATCH /api/provisions/7": () => (patches++ === 0 ? confirmRequired : { body: { provision: { id: 7, version: 2 } } }) });
    renderApp("/records");
    const panel = await openPanel(user);
    await pickNew(user, panel);
    await user.click(within(panel).getByRole("button", { name: "저장" }));
    // 처음 초점은 안전한 쪽(다시 고르기)에 있다
    const ask = await within(panel).findByRole("group", { name: "그래도 이바다 고객으로 옮길까요?" });
    expect(ask).toHaveTextContent("이바다 고객은 이 제공의 분기(2026년 4분기)에 이미 생명사랑을 받았어요.");
    await waitFor(() => expect(within(ask).getByRole("button", { name: "다시 고르기" })).toHaveFocus());
    expect(body(calls, "/api/provisions/7")).toEqual({ version: 1, customerId: 9 });
    await user.click(within(ask).getByRole("button", { name: "그래도 저장" }));
    expect((await screen.findAllByText("제공 내역을 고쳤어요.")).length).toBeGreaterThan(0);
    expect(body(calls, "/api/provisions/7")).toEqual({ version: 1, customerId: 9, confirm: { lifeloveRepeat: true } });
  });

  it("담당자도 확인을 받으면 '그래도 승인 요청'으로 보내고, 다른 이유로 막히면 확인 안내를 거둔다", async () => {
    const user = userEvent.setup();
    let patches = 0;
    const calls = base(staffMe(), {
      "PATCH /api/provisions/7": () =>
        patches++ === 0 ? confirmRequired : { status: 409, body: { error: "MONTHLY_LIMIT", message: "이 제공의 달에 이미 받아 간 고객이에요(12월 3일).", details: { visitDate: "2026-12-03" } } },
    });
    renderApp("/records");
    const panel = await openPanel(user);
    await pickNew(user, panel);
    await user.click(within(panel).getByRole("button", { name: "승인 요청" }));
    await user.click(await within(panel).findByRole("button", { name: "그래도 승인 요청" }));
    expect((await screen.findAllByText(/12월 3일/)).length).toBeGreaterThan(0);
    expect(body(calls, "/api/provisions/7")).toEqual({ version: 1, customerId: 9, confirm: { lifeloveRepeat: true } });
    expect(within(panel).queryByText(/이미 생명사랑을 받았어요/)).toBeNull();
    // 판은 고친 채로 남는다
    expect(within(panel).getByText("바꿀 고객")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "승인 요청" })).toBeEnabled();
  });

  it("생명사랑 확인에서 다시 고르면(Esc) 보내지 않고, 다음 저장에 확인을 붙이지 않는다", async () => {
    const user = userEvent.setup();
    const calls = base(me(), { "PATCH /api/provisions/7": () => confirmRequired });
    renderApp("/records");
    const panel = await openPanel(user);
    await pickNew(user, panel);
    await user.click(within(panel).getByRole("button", { name: "저장" }));
    await within(panel).findByRole("button", { name: "다시 고르기" });
    await user.keyboard("{Escape}");
    expect(within(panel).queryByText(/그래도 이바다/)).toBeNull();
    const input = within(panel).getByRole("combobox", { name: "고객" });
    expect(input).toHaveFocus();
    expect(calls.filter((c) => c.init?.method === "PATCH")).toHaveLength(1);
    await pickNew(user, panel);
    await user.click(within(panel).getByRole("button", { name: "저장" }));
    await within(panel).findByRole("button", { name: "다시 고르기" });
    expect(body(calls, "/api/provisions/7")).toEqual({ version: 1, customerId: 9 });
  });

  it("저장하는 사이에는 고객을 다시 고르거나 판을 닫을 수 없어, 늦게 온 답이 다른 고객에 붙지 않는다", async () => {
    const user = userEvent.setup();
    let release: (() => void) | undefined;
    const calls = base(me(), { "PATCH /api/provisions/7": () => new Promise((resolve) => (release = () => resolve(confirmRequired))) });
    const { router } = renderApp("/records");
    const panel = await openPanel(user);
    await pickNew(user, panel);
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(release).toBeDefined());
    // 두 번 눌러도 한 번만
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(within(panel).getByRole("button", { name: "되돌리기" })).toBeDisabled();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("tab", { name: "생명사랑" }));
    expect(router.state.location.pathname).toBe("/records/7");
    release!();
    expect(await within(panel).findByRole("group", { name: "그래도 이바다 고객으로 옮길까요?" })).toBeInTheDocument();
    expect(calls.filter((c) => c.init?.method === "PATCH")).toHaveLength(1);
  });

  it("바꿀 고객이 그달에 이미 받아 갔으면 서버 안내를 보이고 판을 고친 채로 둔다. 까닭 모를 실패는 이 화면의 문구로", async () => {
    const user = userEvent.setup();
    let patches = 0;
    base(me(), {
      "PATCH /api/provisions/7": () =>
        patches++ === 0
          ? { status: 409, body: { error: "MONTHLY_LIMIT", message: "이 제공의 달에 이미 받아 간 고객이에요(12월 3일).", details: { visitDate: "2026-12-03" } } }
          : { status: 500, body: { error: "INTERNAL", message: "x" } },
    });
    renderApp("/records");
    const panel = await openPanel(user);
    await pickNew(user, panel);
    await user.click(within(panel).getByRole("button", { name: "저장" }));
    expect((await screen.findAllByText(/12월 3일/)).length).toBeGreaterThan(0);
    await user.click(within(panel).getByRole("button", { name: "저장" }));
    expect((await screen.findAllByText("저장하지 못했어요. 잠시 뒤 다시 눌러 주세요.")).length).toBeGreaterThan(0);
    expect(within(panel).getByText("바꿀 고객")).toBeInTheDocument();
  });

  it("명단에 없는 옛 처리자는 원래 적힌 그대로 보이고, 고르지 않으면 보내지 않는다", async () => {
    const user = userEvent.setup();
    const old = prov({ handledBy: "old.staff@example.com", handlerName: null });
    const calls = base(me(), {
      "GET /api/stats/provisions/7": () => ({ body: { provision: old, customer: null } }),
      "PATCH /api/provisions/7": () => ({ body: { provision: { id: 7, version: 2 } } }),
    });
    renderApp("/records/7");
    const panel = await screen.findByRole("complementary", { name: "김하늘 고객 제공 내역 고치기" });
    const handler = within(panel).getByLabelText("처리자");
    await waitFor(() => expect(within(handler).getAllByRole("option").map((o) => o.textContent)).toEqual(["old.staff@example.com", "김관리", "박도움", "이수아"]));
    expect(handler).toHaveDisplayValue("old.staff@example.com");
    // 골랐다가 되돌려도 바뀐 것이 없다
    await user.selectOptions(handler, "박도움");
    expect(within(panel).getByRole("button", { name: "저장" })).toBeEnabled();
    await user.selectOptions(handler, "old.staff@example.com");
    expect(within(panel).getByRole("button", { name: "저장" })).toBeDisabled();
    await pickNew(user, panel);
    await user.click(within(panel).getByRole("button", { name: "저장" }));
    await waitFor(() => expect(body(calls, "/api/provisions/7")).toEqual({ version: 1, customerId: 9 }));
  });

  it("처리자를 바꾸면 바꾸기 전 이름을 옆에 보이고, 되돌리면 지운다", async () => {
    const user = userEvent.setup();
    base();
    renderApp("/records");
    const panel = await openPanel(user);
    await within(panel).findByRole("option", { name: "박도움" });
    const handler = within(panel).getByLabelText("처리자");
    expect(within(panel).queryByText(/바꾸기 전/)).toBeNull();
    await user.selectOptions(handler, "박도움");
    expect(within(panel).getByText("바꾸기 전 김관리")).toBeInTheDocument();
    await user.selectOptions(handler, "김관리");
    expect(within(panel).queryByText(/바꾸기 전/)).toBeNull();
  });

  it("명단에 없는 처리자의 이름이 직원과 같으면, 그대로 두는 것이 어느 쪽인지 적는다", async () => {
    base(me(), {
      "GET /api/stats/provisions/7": () => ({ body: { provision: prov({ handledBy: "old.staff@example.com", handlerName: "박도움" }), customer: null } }),
    });
    renderApp("/records/7");
    const panel = await screen.findByRole("complementary", { name: "김하늘 고객 제공 내역 고치기" });
    const handler = within(panel).getByLabelText("처리자");
    await waitFor(() => expect(within(handler).getAllByRole("option").map((o) => o.textContent)).toEqual(["박도움 (지금 기록 그대로)", "김관리", "박도움", "이수아"]));
    expect(handler).toHaveValue("old.staff@example.com");
  });

  it("저장한 뒤 판이 닫히기 전에, 내가 고친 것을 다른 자리에서 고쳤다고 알리지 않는다", async () => {
    const user = userEvent.setup();
    let now = prov();
    let release = () => {};
    base(me(), {
      // 목록은 늦게 와서, 판이 새 내용을 받고도 잠깐 열려 있다
      "GET /api/stats/provisions": async () => {
        if (now.version === 2) await new Promise<void>((r) => (release = r));
        return { body: { provisions: [now], total: 1, page: 1, pageSize: 20 } };
      },
      "GET /api/stats/provisions/7": () => ({ body: { provision: now, customer: null } }),
      "PATCH /api/provisions/7": () => {
        now = prov({ version: 2, handledBy: "park@example.com", handlerName: "박도움" });
        return { body: { provision: { id: 7, version: 2 } } };
      },
    });
    renderApp("/records");
    const panel = await openPanel(user);
    const seen: boolean[] = [];
    const watch = new MutationObserver(() => seen.push(/그사이 다른 자리에서/.test(panel.textContent ?? "")));
    watch.observe(document.body, { childList: true, subtree: true });
    await within(panel).findByRole("option", { name: "박도움" });
    await user.selectOptions(within(panel).getByLabelText("처리자"), "박도움");
    await user.click(within(panel).getByRole("button", { name: "저장" }));
    await act(() => new Promise((r) => setTimeout(r, 100)));
    release();
    await waitFor(() => expect(screen.queryByRole("complementary", { name: /제공 내역/ })).toBeNull());
    watch.disconnect();
    expect(seen).not.toContain(true);
  });

  it("직원 명단을 못 받으면 알리고 다시 불러온다. 그사이 빠진 직원을 고르면 명단을 새로 받는다", async () => {
    const user = userEvent.setup();
    let list: Handler[] | null = null;
    base(me(), {
      "GET /api/stats/handlers": () => (list ? { body: { handlers: list } } : { status: 403, body: { error: "FORBIDDEN", message: "안 돼요." } }),
      "PATCH /api/provisions/7": () => {
        list = HANDLERS.slice(0, 1);
        return { status: 400, body: { error: "HANDLER_NOT_FOUND", message: "처리자는 직원 명단에 있는 사람만 고를 수 있어요." } };
      },
    });
    renderApp("/records");
    const panel = await openPanel(user);
    expect(await within(panel).findByText("직원 명단을 불러오지 못했어요.")).toBeInTheDocument();
    list = HANDLERS;
    await user.click(within(panel).getByRole("button", { name: "다시 불러오기" }));
    const handler = within(panel).getByLabelText("처리자");
    await within(handler).findByRole("option", { name: "박도움" });
    await user.selectOptions(handler, "박도움");
    await user.click(within(panel).getByRole("button", { name: "저장" }));
    expect((await screen.findAllByText(/직원 명단에 있는 사람만/)).length).toBeGreaterThan(0);
    await waitFor(() => expect(within(handler).queryByRole("option", { name: "박도움" })).toBeNull());
    expect(handler).toHaveDisplayValue("김관리");
    expect(panel).toBeInTheDocument();
  });

  it("아무것도 안 바꾸면 저장할 수 없다", async () => {
    const user = userEvent.setup();
    const calls = base();
    renderApp("/records");
    const panel = await openPanel(user);
    expect(within(panel).getByRole("button", { name: "저장" })).toBeDisabled();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(calls.some((c) => c.init?.method === "PATCH")).toBe(false);
  });

  it("담당자는 처리자를 고쳐도 승인 요청으로 보낸다", async () => {
    glow = stubGlow();
    const user = userEvent.setup();
    const calls = base(staffMe(), { "PATCH /api/provisions/7": () => ({ status: 202, body: { approval: { id: 4 } } }) });
    renderApp("/records");
    expect(await screen.findByText(/지원 중인 고객의 내역만 보여요/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("navigation", { name: "쪽 이동" })).toHaveTextContent("오늘 지원 고객 1건"));
    const panel = await openPanel(user);
    expect(within(panel).getByText("저장하면 책임자에게 승인 요청이 가요.")).toBeInTheDocument();
    await within(panel).findByRole("option", { name: "박도움" });
    await user.selectOptions(within(panel).getByLabelText("처리자"), "박도움");
    await user.click(within(panel).getByRole("button", { name: "승인 요청" }));
    expect((await screen.findAllByText(REQUESTED)).length).toBeGreaterThan(0);
    expect(body(calls, "/api/provisions/7")).toEqual({ version: 1, handledBy: "park@example.com" });
    // 승인 전엔 줄이 바뀌지 않았으니 고친 표시도 없다
    await row(/김하늘/);
    await new Promise((r) => setTimeout(r, 80));
    expect(glow!.ids()).toEqual([]);
  });

  it("그사이 바뀌었으면 알리고, 판을 새 내용으로 되돌린다", async () => {
    const user = userEvent.setup();
    let version = 1;
    const fresh = () => prov(version === 1 ? {} : { version, handledBy: "main-pc:12", handlerName: "이수아" });
    const calls = base(me(), {
      "GET /api/stats/provisions": () => ({ body: { provisions: [fresh()], total: 1, page: 1, pageSize: 20 } }),
      "GET /api/stats/provisions/7": () => ({ body: { provision: fresh(), customer: null } }),
      "PATCH /api/provisions/7": () => {
        if (version === 2) return { body: { provision: { id: 7, version: 3 } } };
        version = 2;
        return { status: 409, body: { error: "STALE", message: "다른 자리에서 바뀌었어요." } };
      },
    });
    renderApp("/records");
    const panel = await openPanel(user);
    const handler = within(panel).getByLabelText("처리자");
    await within(handler).findByRole("option", { name: "박도움" });
    await user.selectOptions(handler, "박도움");
    await user.click(within(panel).getByRole("button", { name: "저장" }));
    expect((await screen.findAllByText(/목록을 새로 불러왔으니 다시 확인하세요/)).length).toBeGreaterThan(0);
    await waitFor(() => expect(handler).toHaveDisplayValue("이수아"));
    await within(handler).findByRole("option", { name: "박도움" });
    await user.selectOptions(handler, "박도움");
    await user.click(within(panel).getByRole("button", { name: "저장" }));
    await waitFor(() => expect(body(calls, "/api/provisions/7")).toEqual({ version: 2, handledBy: "park@example.com" }));
  });

  it("고친 채로 닫거나 다른 줄·다른 탭으로 가면 먼저 묻고, 버려야 옮겨 간다", async () => {
    const user = userEvent.setup();
    base(me(), {
      "GET /api/stats/provisions": () => ({ body: { provisions: [prov(), prov({ id: 5, customerName: "한가람" })], total: 2, page: 1, pageSize: 20 } }),
      "GET /api/stats/provisions/5": () => ({ body: { provision: prov({ id: 5, customerName: "한가람" }), customer: null } }),
    });
    const { router } = renderApp("/records");
    const panel = await openPanel(user);
    await pickNew(user, panel);
    await user.keyboard("{Escape}");
    const ask = await within(panel).findByRole("group", { name: "고친 내용을 버릴까요?" });
    expect(ask).toHaveTextContent("고객을 이바다로 바꿨어요. 저장하지 않으면 사라져요.");
    expect(within(ask).getByRole("button", { name: "버리고 닫기" })).toBeInTheDocument();
    await waitFor(() => expect(within(ask).getByRole("button", { name: "계속 고치기" })).toHaveFocus());
    // Esc는 계속 고치기
    await user.keyboard("{Escape}");
    await waitFor(() => expect(within(panel).getByRole("button", { name: "되돌리기" })).toHaveFocus());
    expect(router.state.location.pathname).toBe("/records/7");

    await user.click(screen.getByRole("tab", { name: "생명사랑" }));
    await user.click(await within(panel).findByRole("button", { name: "계속 고치기" }));
    expect(router.state.location.pathname).toBe("/records/7");

    // 옮겨 가는 것이면 닫는다고 하지 않는다
    await user.click(screen.getByText("한가람"));
    await user.click(await within(panel).findByRole("button", { name: "버리고 이동" }));
    expect(await screen.findByRole("complementary", { name: "한가람 고객 제공 내역 고치기" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/records/5");
  });

  it("버릴지 묻는 사이 고친 것을 되돌리면 묻던 것도 거두고, 판은 그대로 둔다", async () => {
    const user = userEvent.setup();
    base();
    const { router } = renderApp("/records");
    const panel = await openPanel(user);
    await within(panel).findByRole("option", { name: "박도움" });
    const handler = within(panel).getByLabelText("처리자");
    await user.selectOptions(handler, "박도움");
    await user.keyboard("{Escape}");
    expect(await within(panel).findByRole("group", { name: "고친 내용을 버릴까요?" })).toBeInTheDocument();
    await user.selectOptions(handler, "김관리");
    await waitFor(() => expect(within(panel).queryByRole("group", { name: "고친 내용을 버릴까요?" })).toBeNull());
    expect(within(panel).getByRole("button", { name: "저장" })).toBeDisabled();
    expect(router.state.location.pathname).toBe("/records/7");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
  });

  it("열고 닫아도 방문 기록이 쌓이지 않고, 뒤로 가기로 판이 닫힌다", async () => {
    const user = userEvent.setup();
    base();
    const { router } = renderApp("/records/visits");
    await user.click(await screen.findByRole("tab", { name: "제공 내역" }));
    for (let i = 0; i < 2; i++) {
      await openPanel(user);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
    }
    await openPanel(user);
    await act(() => router.navigate(-1));
    await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/records/visits");
  });

  it("판이 열려 찾을 칸·정확히 일치가 숨어도, 걸려 있으면 그렇다고 보인다", async () => {
    const user = userEvent.setup();
    base();
    renderApp("/records");
    await screen.findByText("김하늘");
    await user.selectOptions(screen.getByLabelText("찾을 칸"), "고객명");
    await user.click(screen.getByRole("checkbox", { name: "정확히 일치" }));
    expect(screen.queryByText("고객명 · 정확히 일치")).toBeNull();
    await openPanel(user);
    expect(screen.queryByLabelText("찾을 칸")).toBeNull();
    expect(screen.getByText("고객명 · 정확히 일치")).toBeInTheDocument();
  });

  it("날짜 칸은 다 고친 뒤에 반영하고, 시작일이 늦으면 부르지 않는다. 오늘 뒤는 받지 않는다", async () => {
    const user = userEvent.setup();
    const calls = base();
    renderApp("/records");
    await screen.findByText("김하늘");
    const count = () => calls.filter((c) => c.url.pathname === "/api/stats/provisions").length;
    const before = count();
    const from = screen.getByLabelText("시작일");
    const to = screen.getByLabelText("끝일");
    await user.clear(from);
    await user.type(from, "2099-01-01");
    expect(count()).toBe(before);
    await user.keyboard("{Enter}");
    expect((await screen.findAllByText("오늘 뒤의 날짜는 고를 수 없어요.")).length).toBeGreaterThan(0);
    expect(count()).toBe(before);
    await user.clear(to);
    await user.type(to, "2020.1.2");
    expect(count()).toBe(before);
    await user.keyboard("{Enter}");
    expect(await screen.findByText("기간을 다시 골라 주세요")).toBeInTheDocument();
    expect(from).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "엑셀 내려받기" })).toBeDisabled();
    expect(count()).toBe(before);
  });

  it("찾은 것이 없으면 검색어 지우기를, 기간에 없으면 기간을 다시 고르라고 알린다", async () => {
    const user = userEvent.setup();
    base(me(), {
      "GET /api/stats/provisions": (u) => (u.searchParams.get("q") ? { body: { provisions: [], total: 0, page: 1, pageSize: 20 } } : { body: { provisions: [prov()], total: 1, page: 1, pageSize: 20 } }),
    });
    renderApp("/records");
    await screen.findByText("김하늘");
    await user.type(search(), "박하늘");
    expect(await screen.findByText("‘박하늘’로 찾은 제공 내역이 없어요")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "엑셀 내려받기" })).toBeDisabled();
    await user.click(screen.getAllByRole("button", { name: "검색어 지우기" }).at(-1)!);
    expect(await screen.findByText("김하늘")).toBeInTheDocument();
    expect(search()).toHaveFocus();
  });

  it("지우기는 한 번 더 묻고, 지운 뒤 커서는 다음 줄로", async () => {
    const user = userEvent.setup();
    let list = [prov(), prov({ id: 5, customerName: "한가람" })];
    const calls = base(me(), {
      "GET /api/stats/provisions": () => ({ body: { provisions: list, total: list.length, page: 1, pageSize: 20 } }),
      "POST /api/provisions/7/delete": () => {
        list = list.slice(1);
        return { body: { deleted: { id: 7 } } };
      },
    });
    const { router } = renderApp("/records");
    const panel = await openPanel(user);
    await user.click(within(panel).getByRole("button", { name: "제공 내역 지우기" }));
    const dialog = await screen.findByRole("alertdialog", { name: "김하늘 고객의 제공 내역을 지울까요?" });
    expect(within(dialog).getByRole("button", { name: "취소" })).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "제공 내역 지우기" }));
    expect((await screen.findAllByText("제공 내역을 지웠어요.")).length).toBeGreaterThan(0);
    expect(body(calls, "/api/provisions/7/delete")).toEqual({ version: 1 });
    await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
    await waitFor(() => expect(screen.getByRole("row", { name: /한가람/ })).toHaveFocus());
    // 지운 제공을 다시 물어 '이미 지워짐'이 뜨는 일이 없게, 지운 뒤에는 그 제공을 묻지 않는다
    const at = calls.findIndex((c) => c.url.pathname === "/api/provisions/7/delete");
    expect(calls.slice(at).some((c) => c.url.pathname === "/api/stats/provisions/7")).toBe(false);
  });

  it("지우면 판은 바로 닫혀도 묻던 창은 남아 옅어지며 닫힌다", async () => {
    const user = userEvent.setup();
    base(me(), { "POST /api/provisions/7/delete": () => ({ body: { deleted: { id: 7 } } }) });
    renderApp("/records");
    const panel = await openPanel(user);
    // 브라우저처럼 닫힐 때 움직임(CSS animation)이 있는 창으로 본다. 끝날 때까지는 문서에 남아 있어야 한다.
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      const style = real(el, pseudo);
      return el.getAttribute("role") !== "alertdialog" ? style : new Proxy(style, { get: (t, k) => (k === "animationName" ? `dialog-${el.getAttribute("data-state")}` : Reflect.get(t, k, t)) });
    });
    await user.click(within(panel).getByRole("button", { name: "제공 내역 지우기" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "제공 내역 지우기" }));
    await waitFor(() => expect(panel).not.toBeInTheDocument());
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute("data-state", "closed");
  });

  it("지울지 묻는 사이 다른 자리에서 고치면, 물었던 판으로 보내 서버가 막게 한다", async () => {
    const user = userEvent.setup();
    let now = prov();
    const calls = base(me(), {
      "GET /api/stats/provisions/7": () => ({ body: { provision: now, customer: null } }),
      "POST /api/provisions/7/delete": () => ({ status: 409, body: { error: "STALE", message: "다른 자리에서 바뀌었어요." } }),
    });
    renderApp("/records");
    const panel = await openPanel(user);
    await user.click(within(panel).getByRole("button", { name: "제공 내역 지우기" }));
    const dialog = await screen.findByRole("alertdialog", { name: "김하늘 고객의 제공 내역을 지울까요?" });
    now = prov({ version: 2, handledBy: "main-pc:12", handlerName: "이수아" });
    act(() => void window.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(within(panel).getByLabelText("처리자")).toHaveValue("main-pc:12"));
    await user.click(within(dialog).getByRole("button", { name: "제공 내역 지우기" }));
    await waitFor(() => expect(body(calls, "/api/provisions/7/delete")).toEqual({ version: 1 }));
  });

  it("고치는 사이 제공이 다른 고객으로 바뀌면, 새 고객의 전화번호를 옛 이름 옆에 보이지 않고 알린다", async () => {
    const user = userEvent.setup();
    let now = { provision: prov(), customer: { id: 3, gender: "여", phone: "01000002817" } };
    base(me(), { "GET /api/stats/provisions/7": () => ({ body: now }) });
    renderApp("/records");
    const panel = await openPanel(user);
    expect(await within(panel).findByText(/010-0000-2817/)).toBeInTheDocument();
    await within(panel).findByRole("option", { name: "박도움" });
    await user.selectOptions(within(panel).getByLabelText("처리자"), "박도움");
    now = { provision: prov({ version: 2, customerId: 9, customerName: "이바다" }), customer: { id: 9, gender: "남", phone: "01000000001" } };
    act(() => void window.dispatchEvent(new Event("visibilitychange")));
    expect(await within(panel).findByText(/그사이 다른 자리에서 이 제공을 고쳤어요/)).toBeInTheDocument();
    expect(panel).toHaveTextContent("김하늘");
    expect(panel).not.toHaveTextContent("010-0000");
  });

  it("담당자의 지우기는 삭제 요청이 되고, 취소하면 단추로 돌아온다", async () => {
    const user = userEvent.setup();
    const calls = base(staffMe(), { "POST /api/provisions/7/delete": () => ({ status: 202, body: { approval: { id: 5 } } }) });
    renderApp("/records");
    const panel = await openPanel(user);
    const button = within(panel).getByRole("button", { name: "삭제 요청" });
    await user.click(button);
    let dialog = await screen.findByRole("alertdialog", { name: "김하늘 고객의 제공 내역 삭제를 요청할까요?" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(button).toHaveFocus());
    expect(panel).toBeInTheDocument();
    await user.click(button);
    dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "삭제 요청" }));
    expect((await screen.findAllByText(REQUESTED)).length).toBeGreaterThan(0);
    expect(body(calls, "/api/provisions/7/delete")).toEqual({ version: 1 });
    // 줄은 남아 있으니 그 줄로
    await waitFor(() => expect(screen.getByRole("row", { name: /김하늘/ })).toHaveFocus());
  });

  it("담당자가 고치다 삭제 요청을 누르면, 고친 것은 함께 가지 않는다고 알린다", async () => {
    const user = userEvent.setup();
    base(staffMe());
    renderApp("/records");
    const panel = await openPanel(user);
    await user.click(within(panel).getByRole("button", { name: "삭제 요청" }));
    expect(await screen.findByRole("alertdialog")).not.toHaveTextContent("고치던");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await within(panel).findByRole("option", { name: "박도움" });
    await user.selectOptions(within(panel).getByLabelText("처리자"), "박도움");
    await user.click(within(panel).getByRole("button", { name: "삭제 요청" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("고치던 고객·처리자는 함께 보내지 않고 버려요.");
  });
});

describe("방문 일자", () => {
  const p = (calls: ReturnType<typeof stub>) => lastCall(calls, "/api/stats/visits")!.url.searchParams;

  it("탭은 주소에 남고, 처음엔 올해 회계연도의 기간으로 부른다", async () => {
    const user = userEvent.setup();
    const calls = base();
    const { router } = renderApp("/records");
    await user.click(await screen.findByRole("tab", { name: "방문 일자" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/records/visits"));
    expect(screen.getByRole("heading", { level: 1, name: "방문 일자" })).toBeInTheDocument();
    const table = await screen.findByRole("table", { name: "이용자별 방문 일자" });
    expect(await within(table).findByText("2026. 11. 2.")).toBeInTheDocument();
    const fiscal = visitRange("thisFiscal");
    expect([p(calls).get("from"), p(calls).get("to"), p(calls).get("fy")]).toEqual([fiscal.from, fiscal.to, null]);
    expect(screen.queryByLabelText("회계연도")).toBeNull();

    await user.click(screen.getByRole("radio", { name: "지난 회계연도" }));
    const last = visitRange("lastFiscal");
    await waitFor(() => expect([p(calls).get("from"), p(calls).get("to")]).toEqual([last.from, last.to]));
  });

  it("방문일 머리글로 최근·오래된 순서를 바꾸고, 엑셀도 같은 순서로 받는다", async () => {
    const user = userEvent.setup();
    const calls = base();
    renderApp("/records/visits");
    const table = await screen.findByRole("table", { name: "이용자별 방문 일자" });
    await within(table).findByText("2026. 11. 2.");
    await user.click(within(table).getByRole("button", { name: /방문일/ }));
    await waitFor(() => expect(p(calls).get("sort")).toBe("dates"));
    const first = p(calls).get("dir");
    await user.click(within(table).getByRole("button", { name: /방문일/ }));
    await waitFor(() => expect(p(calls).get("dir")).not.toBe(first));
  });

  it("해를 넘긴 기간도 받고, 거꾸로면 부르지 않는다", async () => {
    const user = userEvent.setup();
    const calls = base();
    renderApp("/records/visits");
    await screen.findByText("김하늘");
    const from = screen.getByLabelText("시작일");
    const to = screen.getByLabelText("끝일");
    await user.clear(from);
    await user.type(from, "2024-11-01{Enter}");
    await waitFor(() => expect(p(calls).get("from")).toBe("2024-11-01"));
    await user.clear(to);
    await user.type(to, "2025. 1. 31.{Enter}");
    await waitFor(() => expect([p(calls).get("from"), p(calls).get("to")]).toEqual(["2024-11-01", "2025-01-31"]));
    await waitFor(() => expect(screen.getByRole("navigation", { name: "쪽 이동" })).toHaveTextContent("2024. 11. 1.–2025. 1. 31. 방문한 고객 1명"));
    const n = calls.length;
    await user.clear(to);
    await user.type(to, "2024-10-01{Enter}");
    expect(await screen.findByText("기간을 다시 골라 주세요")).toBeInTheDocument();
    expect(calls.length).toBe(n);
  });

  it("←→로 날짜를 옮겨 Enter면 그날 받은 것이 판에 보이고, ←→·↑↓로 이어 보고 Enter로 제공 내역에서 연다", async () => {
    const user = userEvent.setup();
    const calls = base(me(), {
      "GET /api/stats/visits": () => ({ body: { visits: [visit(), visit({ key: "c4", customerId: 4, name: "한가람", dates: ["2026-12-03"] })], total: 2, page: 1, pageSize: 20 } }),
    });
    const { router } = renderApp("/records/visits");
    await screen.findByText("김하늘");
    await user.keyboard("{ArrowDown}{ArrowRight}{ArrowRight}{Enter}");
    let panel = await screen.findByRole("complementary", { name: "김하늘 고객 12. 16.(수) 방문" });
    const q = () => lastCall(calls, "/api/stats/visits/day")!.url.searchParams;
    expect([q().get("customerId"), q().get("day")]).toEqual(["3", "2026-12-16"]);
    expect(await within(panel).findByText("10:05")).toBeInTheDocument();
    expect(within(panel).getByText("처리 김관리")).toBeInTheDocument();
    expect(within(panel).getByText("생명사랑")).toBeInTheDocument();
    expect(within(panel).getByText("쌀 10kg")).toBeInTheDocument();
    expect(within(panel).getByText("문 앞까지 들어 드림")).toBeInTheDocument();
    expect(within(panel).getByText("이날 제공 1건")).toBeInTheDocument();
    // 초점은 목록에 남아 이어서 넘긴다
    expect(screen.getByRole("row", { name: /김하늘/ })).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(await screen.findByRole("complementary", { name: "김하늘 고객 11. 2.(월) 방문" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "2026. 11. 2. 받은 것 보기" })).toHaveAttribute("aria-pressed", "true");
    // 첫 날짜에서 더 앞은 없다
    await user.keyboard("{ArrowLeft}{ArrowDown}");
    panel = await screen.findByRole("complementary", { name: "한가람 고객 12. 3.(목) 방문" });
    expect(screen.getByRole("row", { name: /한가람/ })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("complementary", { name: /방문/ })).toBeNull();
    await waitFor(() => expect(screen.getByRole("row", { name: /한가람/ })).toHaveFocus());

    await user.click(screen.getByRole("button", { name: "2026. 12. 16. 받은 것 보기" }));
    expect(screen.getByRole("row", { name: /김하늘/ })).toHaveFocus();
    panel = await screen.findByRole("complementary", { name: "김하늘 고객 12. 16.(수) 방문" });
    await within(panel).findByText("10:05");
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("complementary", { name: "김하늘 고객 제공 내역 고치기" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/records/7");
    const list = lastCall(calls, "/api/stats/provisions")!.url.searchParams;
    expect([list.get("from"), list.get("to")]).toEqual(["2026-12-16", "2026-12-16"]);
  });

  it("판을 닫자마자 다른 날짜를 누르면 초점이 앞 줄로 되돌아가지 않는다", async () => {
    const user = userEvent.setup();
    base(me(), {
      "GET /api/stats/visits": () => ({ body: { visits: [visit(), visit({ key: "c4", customerId: 4, name: "한가람", dates: ["2026-12-03"] })], total: 2, page: 1, pageSize: 20 } }),
    });
    renderApp("/records/visits");
    await screen.findByText("김하늘");
    await user.click(screen.getByRole("button", { name: "2026. 12. 3. 받은 것 보기" }));
    await screen.findByRole("complementary", { name: "한가람 고객 12. 3.(목) 방문" });
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    const day = screen.getByRole("button", { name: "2026. 12. 16. 받은 것 보기" });
    fireEvent.click(day);
    await screen.findByRole("complementary", { name: "김하늘 고객 12. 16.(수) 방문" });
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(screen.getByRole("row", { name: /김하늘/ })).toHaveFocus();
  });

  it("날짜별 보기 창이 떠 있으면 ←→·Enter가 뒤의 판에 닿지 않고, 이번 달까지 넘겨도 초점이 창 안에 남는다", async () => {
    const user = userEvent.setup();
    base();
    const { router } = renderApp("/records/visits");
    await user.click(await screen.findByRole("button", { name: "2026. 11. 2. 받은 것 보기" }));
    await screen.findByRole("complementary", { name: "김하늘 고객 11. 2.(월) 방문" });
    await user.click(screen.getByRole("button", { name: "날짜별 보기" }));
    const dialog = await screen.findByRole("dialog", { name: "월별 일일 방문" });
    await user.click(within(dialog).getByRole("button", { name: "이전 달" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "다음 달" })).toBeEnabled());
    act(() => within(dialog).getByRole("button", { name: "다음 달" }).focus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "다음 달" })).toBeDisabled());
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    // 초점이 빠져 있어도 뒤로는 가지 않는다
    act(() => (document.activeElement as HTMLElement).blur());
    await user.keyboard("{ArrowRight}{Enter}");
    expect(router.state.location.pathname).toBe("/records/visits");
    expect(screen.getByRole("button", { name: "2026. 11. 2. 받은 것 보기", hidden: true })).toHaveAttribute("aria-pressed", "true");
  });

  it("판이 열린 채 Home·End로 옮겨도 판이 그 고객을 따라온다", async () => {
    const user = userEvent.setup();
    base(me(), {
      "GET /api/stats/visits": () => ({
        body: { visits: [visit(), visit({ key: "c4", customerId: 4, name: "한가람", dates: ["2026-12-03"] }), visit({ key: "c5", customerId: 5, name: "황나래", dates: ["2026-12-04"] })], total: 3, page: 1, pageSize: 20 },
      }),
    });
    renderApp("/records/visits");
    await screen.findByText("김하늘");
    await user.keyboard("{ArrowDown}{Enter}");
    await screen.findByRole("complementary", { name: "김하늘 고객 11. 2.(월) 방문" });
    await user.keyboard("{End}");
    expect(await screen.findByRole("complementary", { name: "황나래 고객 12. 4.(금) 방문" })).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /황나래/ })).toHaveFocus();
    await user.keyboard("{Home}");
    expect(await screen.findByRole("complementary", { name: "김하늘 고객 11. 2.(월) 방문" })).toBeInTheDocument();
  });

  it("같은 고객의 날을 옮기면 새로 올 때까지 앞날 것을 두고, 그동안 Enter로 앞날 제공을 열지 않는다. 다른 고객이면 비운다", async () => {
    const user = userEvent.setup();
    let hold: (() => void) | null = null;
    base(me(), {
      "GET /api/stats/visits": () => ({ body: { visits: [visit(), visit({ key: "c4", customerId: 4, name: "한가람", dates: ["2026-12-03"] })], total: 2, page: 1, pageSize: 20 } }),
      "GET /api/stats/visits/day": (u) =>
        u.searchParams.get("day") === "2026-11-02"
          ? { body: { provisions: [prov({ id: 6, providedAt: "2026-11-02T01:05:00.000Z" })] } }
          : new Promise((ok) => (hold = () => ok({ body: { provisions: [prov({ providedAt: "2026-12-16T02:30:00.000Z" })] } }))),
    });
    const { router } = renderApp("/records/visits");
    await user.click(await screen.findByRole("button", { name: "2026. 11. 2. 받은 것 보기" }));
    expect(await screen.findByText("10:05")).toBeInTheDocument();
    await user.keyboard("{ArrowRight}");
    const panel = await screen.findByRole("complementary", { name: "김하늘 고객 12. 16.(수) 방문" });
    expect(within(panel).queryByRole("status")).toBeNull();
    expect(within(panel).getByRole("region", { name: "10:05 제공" })).toHaveAttribute("aria-busy", "true");
    await user.keyboard("{Enter}");
    expect(router.state.location.pathname).toBe("/records/visits");
    await act(async () => hold!());
    expect(await within(panel).findByRole("region", { name: "11:30 제공" })).not.toHaveAttribute("aria-busy");
    await user.keyboard("{ArrowDown}");
    expect(within(await screen.findByRole("complementary", { name: "한가람 고객 12. 3.(목) 방문" })).queryByRole("region")).toBeNull();
  });

  it("하루에 둘이면 시각 순으로 모두 보이고, 고른 제공을 연다", async () => {
    const user = userEvent.setup();
    base(me(), {
      "GET /api/stats/visits/day": () => ({ body: { provisions: [prov({ id: 6, providedAt: "2026-12-16T00:10:00.000Z", lifelove: false }), prov()] } }),
    });
    const { router } = renderApp("/records/visits");
    await user.click(await screen.findByRole("button", { name: "2026. 12. 16. 받은 것 보기" }));
    expect(await screen.findByText("이날 제공 2건")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "09:10 제공" })).queryByText("생명사랑")).toBeNull();
    await user.click(within(screen.getByRole("region", { name: "10:05 제공" })).getByRole("button", { name: "제공 내역에서 열기" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/records/7"));
  });

  it("다른 날을 불러오는 동안에는 앞날의 건수와 빈 안내를 새 날의 것처럼 보이지 않는다", async () => {
    const user = userEvent.setup();
    let hold: (() => void) | null = null;
    base(me(), {
      "GET /api/stats/visits": () => ({ body: { visits: [visit({ dates: ["2026-11-02", "2026-12-16"] })], total: 1, page: 1, pageSize: 20 } }),
      "GET /api/stats/visits/day": (u) =>
        u.searchParams.get("day") === "2026-11-02" ? { body: { provisions: [] } } : new Promise((r) => (hold = () => r({ body: { provisions: [prov()] } }))),
    });
    renderApp("/records/visits");
    await user.click(await screen.findByRole("button", { name: "2026. 11. 2. 받은 것 보기" }));
    expect(await screen.findByText("이날 받은 것 기록이 없어요.")).toBeInTheDocument();
    expect(screen.getByText("이날 제공 0건")).toBeInTheDocument();
    await user.keyboard("{ArrowRight}");
    const panel = await screen.findByRole("complementary", { name: "김하늘 고객 12. 16.(수) 방문" });
    expect(within(panel).queryByText("이날 받은 것 기록이 없어요.")).toBeNull();
    expect(within(panel).queryByText(/^이날 제공/)).toBeNull();
    expect(within(panel).getAllByText("불러오는 중…").length).toBeGreaterThan(0);
    await act(async () => hold!());
    expect(await within(panel).findByText("이날 제공 1건")).toBeInTheDocument();
  });

  it("그날 제공이 없으면 안내만, 지워진 고객은 묻지 않고 안내, 못 불러오면 다시 불러오기", async () => {
    const user = userEvent.setup();
    let mode: "empty" | "fail" = "empty";
    const calls = base(me(), {
      "GET /api/stats/visits": () => ({ body: { visits: [visit({ dates: ["2026-11-02", "2026-12-16"] }), visit({ key: "f8", customerId: null, name: null, birth: null, dates: ["2026-03-06"] })], total: 2, page: 1, pageSize: 20 } }),
      "GET /api/stats/visits/day": () => (mode === "empty" ? { body: { provisions: [] } } : { status: 500, body: { error: "X", message: "x" } }),
    });
    renderApp("/records/visits");
    await user.click(await screen.findByRole("button", { name: "2026. 11. 2. 받은 것 보기" }));
    expect(await screen.findByText("이날 받은 것 기록이 없어요.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /제공 내역에서 열기/ })).toBeNull();
    mode = "fail";
    await user.keyboard("{ArrowRight}");
    expect(await screen.findByText("이날 받은 것을 불러오지 못했어요")).toBeInTheDocument();
    const n = calls.filter((c) => c.url.pathname === "/api/stats/visits/day").length;
    await user.click(screen.getByRole("button", { name: "2026. 3. 6. 받은 것 보기" }));
    expect(await screen.findByRole("complementary", { name: "지워진 고객 3. 6.(금) 방문" })).toHaveTextContent("제공 내역에서 날짜로 찾을 수 있어요");
    expect(calls.filter((c) => c.url.pathname === "/api/stats/visits/day")).toHaveLength(n);
  });

  it("담당자에게는 지원 고객만 보인다고 알리고, 엑셀은 고른 기간 그대로 받는다", async () => {
    const user = userEvent.setup();
    const calls = base(staffMe(), { "GET /api/stats/visits/export": () => ({ body: { visits: [visit()] } }) });
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined }));
    renderApp("/records/visits");
    expect(await screen.findByText("지원 중인 고객의 방문 기록만 보여요.")).toBeInTheDocument();
    await screen.findByText("김하늘");
    await user.click(screen.getByRole("radio", { name: "지난 달" }));
    const r = visitRange("lastMonth");
    await waitFor(() => expect(p(calls).get("from")).toBe(r.from));
    const button = screen.getByRole("button", { name: "엑셀 내려받기" });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect((await screen.findAllByText(/^방문일자목록_.+\.xlsx를 내려받았어요\.$/)).length).toBeGreaterThan(0);
    const e = lastCall(calls, "/api/stats/visits/export")!.url.searchParams;
    expect([e.get("from"), e.get("to")]).toEqual([r.from, r.to]);
  });
});

describe("생명사랑", () => {
  it("담당자에게는 이용자구분·분류를 보이지 않고, 지우기는 삭제 요청", async () => {
    const user = userEvent.setup();
    base(staffMe(), {
      "GET /api/stats/lifelove": () => ({ body: { lifelove: [life()], total: 1, page: 1, pageSize: 20 } }),
      "POST /api/provisions/7/lifelove-cancel": () => ({ status: 202, body: { approval: { id: 3 } } }),
    });
    renderApp("/records/life");
    const table = await screen.findByRole("table", { name: "생명사랑 제공 현황" });
    expect(await within(table).findByText("김하늘")).toBeInTheDocument();
    expect(within(table).queryByText("이용자구분")).toBeNull();
    expect(within(screen.getByLabelText("찾을 칸")).queryByRole("option", { name: "이용자구분" })).toBeNull();
    // 언제 받은 줄인지 보인다(한 분기에 두 줄인 고객). 키 안내도 담당자의 말로
    expect(within(table).getByText("2026. 12. 16. 10:05")).toBeInTheDocument();
    expect(screen.getByText((_, el) => el?.tagName === "SPAN" && /Delete ?삭제 요청 ·/.test((el.textContent ?? "").replace(/\s+/g, " ")))).toBeInTheDocument();
    await user.keyboard("{ArrowDown}{Delete}");
    const dialog = await screen.findByRole("alertdialog", { name: "김하늘 고객의 생명사랑 표시 삭제를 요청할까요?" });
    await user.click(within(dialog).getByRole("button", { name: "삭제 요청" }));
    expect((await screen.findAllByText(REQUESTED)).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByRole("row", { name: /김하늘/ })).toHaveFocus());
  });

  it("책임자는 고른 줄에서 Delete나 단추로 생명사랑 표시를 바로 떼고, 커서는 다음 줄로", async () => {
    const user = userEvent.setup();
    let list = [life({ userType: "독거노인", category: "기초수급" }), life({ id: 8, name: "한가람" })];
    const calls = base(me(), {
      "GET /api/stats/lifelove": () => ({ body: { lifelove: list, total: list.length, page: 1, pageSize: 20 } }),
      "POST /api/provisions/7/lifelove-cancel": () => {
        list = list.slice(1);
        return { body: { provision: { id: 7, version: 2 } } };
      },
    });
    renderApp("/records/life");
    const table = await screen.findByRole("table", { name: "생명사랑 제공 현황" });
    expect(await within(table).findByText("독거노인")).toBeInTheDocument();
    // 처음엔 이름순
    expect(lastCall(calls, "/api/stats/lifelove")!.url.searchParams.get("sort")).toBe("name");
    await user.click(within(table).getByRole("button", { name: /^김하늘 .+ 생명사랑 지우기$/ }));
    const dialog = await screen.findByRole("alertdialog", { name: "김하늘 고객의 생명사랑 표시를 지울까요?" });
    expect(dialog).toHaveTextContent("생명사랑 표시만 떼고 제공 내역은 그대로 남아요.");
    await user.click(within(dialog).getByRole("button", { name: "생명사랑 지우기" }));
    expect((await screen.findAllByText("생명사랑 표시를 지웠어요.")).length).toBeGreaterThan(0);
    expect(body(calls, "/api/provisions/7/lifelove-cancel")).toEqual({ version: 1 });
    await waitFor(() => expect(screen.getByRole("row", { name: /한가람/ })).toHaveFocus());
  });

  it("누른 줄을 두고 마우스를 옮겨도 Delete는 누른 줄에 움직인다(#111)", async () => {
    const user = userEvent.setup();
    base(me(), { "GET /api/stats/lifelove": () => ({ body: { lifelove: [life(), life({ id: 8, name: "한가람" })], total: 2, page: 1, pageSize: 20 } }) });
    renderApp("/records/life");
    await user.click(await screen.findByText("한가람"));
    await user.hover(screen.getByText("김하늘"));
    expect(screen.getByRole("row", { name: /한가람/ })).toHaveFocus();
    await user.keyboard("{Delete}");
    expect(await screen.findByRole("alertdialog", { name: "한가람 고객의 생명사랑 표시를 지울까요?" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("row", { name: /한가람/ })).toHaveFocus());
  });

  it("연도·분기를 바꾸면 바로 다시 부르고, 없으면 그 분기를 말해 준다. 이미 표시가 없으면 알린다", async () => {
    const user = userEvent.setup();
    const calls = base(me(), {
      "GET /api/stats/lifelove": (u) =>
        u.searchParams.get("quarter")!.endsWith("Q1") ? { body: { lifelove: [], total: 0, page: 1, pageSize: 20 } } : { body: { lifelove: [life()], total: 1, page: 1, pageSize: 20 } },
      "POST /api/provisions/7/lifelove-cancel": () => ({ status: 409, body: { error: "NOT_LIFELOVE", message: "x" } }),
    });
    renderApp("/records/life");
    const year = Number(todayKst().slice(0, 4));
    await user.selectOptions(await screen.findByLabelText("연도"), String(year - 1));
    await user.click(screen.getByRole("radio", { name: "2분기" }));
    await waitFor(() => expect(lastCall(calls, "/api/stats/lifelove")!.url.searchParams.get("quarter")).toBe(`${year - 1}-Q2`));
    await user.click(await screen.findByRole("button", { name: /^김하늘 .+ 생명사랑 지우기$/ }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "생명사랑 지우기" }));
    expect((await screen.findAllByText("이미 생명사랑 표시가 없는 제공이에요. 목록을 새로 불러왔어요.")).length).toBeGreaterThan(0);
    await user.click(screen.getByRole("radio", { name: "1분기" }));
    expect(await screen.findByText(`${year - 1}년 1분기에는 생명사랑 제공 내역이 없어요`)).toBeInTheDocument();
  });
});

describe("이미 기다리는 승인 요청", () => {
  const WAITING = "이 제공을 지우는 승인 요청이 이미 기다리고 있어요.";
  const refused = () => ({ status: 409, body: { error: "ALREADY_REQUESTED", message: WAITING } });
  const opened = (waiting: string | null) => ({ body: { provision: prov(), customer: null, waiting } });

  it("담당자가 판을 열면 알리고, 고치거나 지우는 요청을 또 보내지 못한다", async () => {
    const user = userEvent.setup();
    const calls = base(staffMe(), { "GET /api/stats/provisions/7": () => opened(WAITING) });
    renderApp("/records");
    const panel = await openPanel(user);
    expect(await within(panel).findByRole("status")).toHaveTextContent(WAITING);
    expect(within(panel).getByRole("button", { name: "삭제 요청" })).toBeDisabled();
    await within(panel).findByRole("option", { name: "박도움" });
    await user.selectOptions(within(panel).getByLabelText("처리자"), "박도움");
    expect(within(panel).getByRole("button", { name: "승인 요청" })).toBeDisabled();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(calls.some((c) => c.init?.method === "PATCH")).toBe(false);
  });

  it("판을 연 뒤에 다른 자리에서 먼저 요청했으면, 서버가 막은 까닭을 판에 보인다", async () => {
    const user = userEvent.setup();
    let waiting: string | null = null;
    base(staffMe(), {
      "GET /api/stats/provisions/7": () => opened(waiting),
      "PATCH /api/provisions/7": () => {
        waiting = WAITING;
        return refused();
      },
    });
    renderApp("/records");
    const panel = await openPanel(user);
    await pickNew(user, panel);
    await user.click(within(panel).getByRole("button", { name: "승인 요청" }));
    expect(await within(panel).findByText(new RegExp(WAITING))).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "승인 요청" })).toBeDisabled();
    // 고르던 것은 그대로 있고, 초점도 판 안에 있다
    expect(within(panel).getByText("바꿀 고객")).toBeInTheDocument();
    expect(panel).toContainElement(document.activeElement as HTMLElement);
  });

  it("삭제 요청 창에서 막히면 창에 까닭을 보이고, 닫으면 초점은 판 안에 남는다", async () => {
    const user = userEvent.setup();
    let waiting: string | null = null;
    base(staffMe(), {
      "GET /api/stats/provisions/7": () => opened(waiting),
      "POST /api/provisions/7/delete": () => {
        waiting = WAITING;
        return refused();
      },
    });
    renderApp("/records");
    const panel = await openPanel(user);
    await user.click(within(panel).getByRole("button", { name: "삭제 요청" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "삭제 요청" }));
    expect(await within(dialog).findByText(WAITING)).toBeInTheDocument();
    await waitFor(() => expect(panel).toHaveTextContent(WAITING));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(within(panel).getByRole("button", { name: "삭제 요청" })).toBeDisabled();
    expect(panel).toContainElement(document.activeElement as HTMLElement);
  });

  it("요청을 막 보내고 닫히는 판에는 이미 기다린다고 하지 않는다", async () => {
    const user = userEvent.setup();
    let waiting: string | null = null;
    base(staffMe(), {
      "GET /api/stats/provisions/7": () => opened(waiting),
      "POST /api/provisions/7/delete": () => {
        waiting = WAITING;
        return { status: 202, body: { approval: { id: 5 } } };
      },
    });
    const { router } = renderApp("/records");
    const panel = await openPanel(user);
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(panel.textContent!));
    watch.observe(panel, { childList: true, subtree: true, characterData: true });
    await user.click(within(panel).getByRole("button", { name: "삭제 요청" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "삭제 요청" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
    watch.disconnect();
    expect(seen.filter((t) => t.includes(WAITING))).toEqual([]);
  });

  it("생명사랑 삭제 요청도 이미 기다리면 창에서 알리고 또 보내지 못한다", async () => {
    const user = userEvent.setup();
    const calls = base(staffMe(), { "POST /api/provisions/7/lifelove-cancel": refused });
    renderApp("/records/life");
    await screen.findByText("김하늘");
    await user.keyboard("{ArrowDown}{Delete}");
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "삭제 요청" }));
    expect(await within(dialog).findByText(WAITING)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "삭제 요청" })).toBeDisabled();
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "닫기" })).toHaveFocus());
    expect(calls.filter((c) => c.init?.method === "POST")).toHaveLength(1);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("row", { name: /김하늘/ })).toHaveFocus());
  });
});

describe("제공 내역 판의 생명사랑 추가하기(#110)와 빼기(#107)", () => {
  const ADD = "/api/provisions/7/lifelove-add";
  const CANCEL = "/api/provisions/7/lifelove-cancel";
  const MARK = "추가하기";
  const life = (panel: HTMLElement) => within(panel).getByRole("group", { name: "생명사랑" });
  const posts = (calls: ReturnType<typeof stub>) => calls.filter((c) => c.url.pathname === ADD).map((c) => JSON.parse(String(c.init!.body)));
  /** 표시가 없는 제공. 표시하면 목록과 판이 새 판(version)으로 온다. */
  function unmarked(who = me(), add: Route = () => ({ body: { provision: { id: 7, version: 2 } } }), over: Partial<ProvisionRow> = {}, waiting: () => string | null = () => null) {
    let now = prov({ lifelove: false, ...over });
    return base(who, {
      "GET /api/stats/provisions": () => ({ body: { provisions: [now], total: 1, page: 1, pageSize: 20 } }),
      "GET /api/stats/provisions/7": () => ({ body: { provision: now, customer: null, waiting: waiting() } }),
      [`POST ${ADD}`]: async (u, init) => {
        const r = await add(u, init);
        if (r?.status === undefined) now = { ...now, lifelove: true, version: 2 };
        return r;
      },
    });
  }

  it("생명사랑 칸은 표시가 있으면 분기와 「빼기」를, 없으면 「추가하기」를 보이고, 고객을 바꾸는 중에는 막는다", async () => {
    const user = userEvent.setup();
    base();
    const first = renderApp("/records");
    let panel = await openPanel(user);
    expect(life(panel)).toHaveTextContent(/^생명사랑생명사랑2026년 4분기빼기$/);
    await pickNew(user, panel);
    expect(within(panel).getByRole("button", { name: "빼기" })).toBeDisabled();
    await user.click(within(panel).getByRole("button", { name: "되돌리기" }));
    expect(within(panel).getByRole("button", { name: "빼기" })).toBeEnabled();
    first.unmount();
    unmarked();
    renderApp("/records");
    panel = await openPanel(user);
    expect(life(panel)).toHaveTextContent(/^생명사랑생명사랑으로 받지 않았어요\.추가하기$/);
    expect(within(panel).getByRole("button", { name: MARK })).toBeEnabled();
    await pickNew(user, panel);
    expect(within(panel).getByRole("button", { name: MARK })).toBeDisabled();
  });

  it("책임자는 들어갈 분기를 보고 바로 표시한다. 두 번 눌러도 한 번만 보내고, 판이 닫혀 초점은 그 줄로", async () => {
    const user = userEvent.setup();
    const calls = unmarked(me(), undefined, { providedAt: "2025-12-31T14:30:00.000Z" });
    renderApp("/records");
    const panel = await openPanel(user);
    await user.click(within(panel).getByRole("button", { name: MARK }));
    // 분기는 오늘이 아니라 제공한 날(한국 시간)로
    const bar = within(panel).getByRole("group", { name: "김하늘 고객의 이 제공에 생명사랑을 추가할까요?" });
    expect(bar).toHaveTextContent("2025년 4분기 생명사랑으로 들어가요.");
    expect(within(bar).getByRole("button", { name: /^취소/ })).toHaveFocus();
    expect(posts(calls)).toEqual([]);
    await user.dblClick(within(bar).getByRole("button", { name: MARK }));
    expect((await screen.findAllByText("2025년 4분기 생명사랑으로 추가했어요.")).length).toBeGreaterThan(0);
    expect(posts(calls)).toEqual([{ version: 1 }]);
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "김하늘 고객 제공 내역 고치기" })).toBeNull());
    await waitFor(() => expect(screen.getByRole("row", { name: /김하늘/ })).toHaveFocus());
    expect(within(screen.getByRole("row", { name: /김하늘/ })).getByText("생명사랑")).toBeInTheDocument();
  });

  it("Esc로 그만두면 보내지 않고 초점은 단추로. 판은 열려 있다", async () => {
    const user = userEvent.setup();
    const calls = unmarked();
    renderApp("/records");
    const panel = await openPanel(user);
    await user.click(within(panel).getByRole("button", { name: MARK }));
    await user.keyboard("{Escape}");
    expect(within(panel).getByRole("button", { name: MARK })).toHaveFocus();
    expect(within(panel).queryByRole("group", { name: /추가할까요/ })).toBeNull();
    expect(posts(calls)).toEqual([]);
  });

  it("그 분기에 이미 받은 고객이면 한 번 더 묻고, 두 번 누른 것으로 이어 넘기지 않는다", async () => {
    const user = userEvent.setup();
    const calls = unmarked(me(), (_u, init) =>
      JSON.parse(String(init!.body)).confirm ? { body: { provision: { id: 7, version: 2 } } } : confirmRequired);
    renderApp("/records");
    const panel = await openPanel(user);
    await user.click(within(panel).getByRole("button", { name: MARK }));
    await user.click(within(within(panel).getByRole("group", { name: /추가할까요/ })).getByRole("button", { name: MARK }));
    const bar = await within(panel).findByRole("group", { name: "그래도 생명사랑을 추가할까요?" });
    expect(bar).toHaveTextContent("김하늘 고객은 2026년 4분기에 이미 생명사랑을 받았어요.");
    expect(within(bar).getByRole("button", { name: /^취소/ })).toHaveFocus();
    // 앞 단추를 두 번 누른 것의 둘째 누르기
    fireEvent.click(within(bar).getByRole("button", { name: "그래도 추가하기" }), { detail: 2 });
    expect(posts(calls)).toHaveLength(1);
    await user.click(within(bar).getByRole("button", { name: "그래도 추가하기" }));
    expect((await screen.findAllByText("2026년 4분기 생명사랑으로 추가했어요.")).length).toBeGreaterThan(0);
    expect(posts(calls)).toEqual([{ version: 1 }, { version: 1, confirm: { lifeloveRepeat: true } }]);
  });

  it("담당자는 승인 요청이 되고, 고치던 처리자는 버린다고 알린다", async () => {
    const user = userEvent.setup();
    const calls = unmarked(staffMe(), () => ({ status: 202, body: { approval: { id: 5 } } }));
    renderApp("/records");
    const panel = await openPanel(user);
    await within(panel).findByRole("option", { name: "박도움" });
    await user.selectOptions(within(panel).getByLabelText("처리자"), "박도움");
    await user.click(within(panel).getByRole("button", { name: "추가 요청" }));
    const bar = within(panel).getByRole("group", { name: "김하늘 고객의 이 제공에 생명사랑 추가를 요청할까요?" });
    expect(bar).toHaveTextContent("고치던 처리자는 함께 저장하지 않고 버려요.");
    await user.click(within(bar).getByRole("button", { name: "추가 요청" }));
    expect((await screen.findAllByText(REQUESTED)).length).toBeGreaterThan(0);
    expect(posts(calls)).toEqual([{ version: 1 }]);
    expect(calls.some((c) => c.init?.method === "PATCH")).toBe(false);
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "김하늘 고객 제공 내역 고치기" })).toBeNull());
  });

  it("기다리는 요청이 있으면 단추를 막고, 막 보낸 뒤에 알았으면 판에 알린다", async () => {
    const user = userEvent.setup();
    const WAITING = "이 제공에 생명사랑을 표시하는 승인 요청이 이미 기다리고 있어요.";
    let waiting: string | null = null;
    unmarked(
      staffMe(),
      () => {
        waiting = WAITING;
        return { status: 409, body: { error: "ALREADY_REQUESTED", message: WAITING } };
      },
      {},
      () => waiting,
    );
    renderApp("/records");
    const panel = await openPanel(user);
    await user.click(within(panel).getByRole("button", { name: "추가 요청" }));
    await user.click(within(within(panel).getByRole("group", { name: /요청할까요/ })).getByRole("button", { name: "추가 요청" }));
    expect(await within(panel).findByText(new RegExp(WAITING))).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "추가 요청" })).toBeDisabled();
    expect(panel).toContainElement(document.activeElement as HTMLElement);
  });

  it("그사이 다른 자리에서 표시했으면 알리고 판을 새 내용으로", async () => {
    const user = userEvent.setup();
    let marked = false;
    base(me(), {
      "GET /api/stats/provisions/7": () => ({ body: { provision: prov(marked ? { version: 2 } : { lifelove: false }), customer: null, waiting: null } }),
      "GET /api/stats/provisions": () => ({ body: { provisions: [prov(marked ? { version: 2 } : { lifelove: false })], total: 1, page: 1, pageSize: 20 } }),
      [`POST ${ADD}`]: () => {
        marked = true;
        return { status: 409, body: { error: "STALE", message: "x" } };
      },
    });
    renderApp("/records");
    const panel = await openPanel(user);
    await user.click(within(panel).getByRole("button", { name: MARK }));
    await user.click(within(within(panel).getByRole("group", { name: /추가할까요/ })).getByRole("button", { name: MARK }));
    expect((await screen.findAllByText(/그사이 다른 자리에서 바뀌었어요/)).length).toBeGreaterThan(0);
    await waitFor(() => expect(within(panel).queryByRole("button", { name: MARK })).toBeNull());
    expect(within(life(panel)).getByText("2026년 4분기")).toBeInTheDocument();
    expect(within(panel).queryByRole("group", { name: /추가할까요/ })).toBeNull();
    expect(panel).toContainElement(document.activeElement as HTMLElement);
  });

  const cancels = (calls: ReturnType<typeof stub>) => calls.filter((c) => c.url.pathname === CANCEL).map((c) => JSON.parse(String(c.init!.body)));

  it("책임자가 빼면 묻고 나서 표시만 떼고, 표를 새로 받아 그 줄로 돌아간다. 그만두면 보내지 않는다", async () => {
    glow = stubGlow();
    const user = userEvent.setup();
    let now = prov();
    const calls = base(me(), {
      "GET /api/stats/provisions": () => ({ body: { provisions: [now], total: 1, page: 1, pageSize: 20 } }),
      "GET /api/stats/provisions/7": () => ({ body: { provision: now, customer: null, waiting: null } }),
      [`POST ${CANCEL}`]: () => {
        now = prov({ lifelove: false, version: 2 });
        return { body: { provision: { id: 7, version: 2 } } };
      },
    });
    renderApp("/records");
    const panel = await openPanel(user);
    await user.click(within(panel).getByRole("button", { name: "빼기" }));
    const ask = () => within(panel).getByRole("group", { name: "김하늘 고객의 이 제공에서 생명사랑을 뺄까요?" });
    expect(ask()).toHaveTextContent("2026년 4분기 생명사랑에서 빠져요.제공 내역은 그대로 남아요.");
    expect(within(ask()).getByRole("button", { name: /^취소/ })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(within(panel).getByRole("button", { name: "빼기" })).toHaveFocus();
    expect(cancels(calls)).toEqual([]);
    await user.keyboard("{Enter}");
    await user.dblClick(within(ask()).getByRole("button", { name: "빼기" }));
    expect((await screen.findAllByText("2026년 4분기 생명사랑에서 뺐어요.")).length).toBeGreaterThan(0);
    expect(cancels(calls)).toEqual([{ version: 1 }]);
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "김하늘 고객 제공 내역 고치기" })).toBeNull());
    await waitFor(() => expect(screen.getByRole("row", { name: /김하늘/ })).toHaveFocus());
    expect(within(screen.getByRole("row", { name: /김하늘/ })).queryByText("생명사랑")).toBeNull();
    await waitFor(() => expect(glow!.columns()).toEqual(["name"]));
  });

  it("담당자가 빼면 승인 요청이 되고, 고치던 처리자는 버린다고 알린다", async () => {
    const user = userEvent.setup();
    const calls = base(staffMe(), { [`POST ${CANCEL}`]: () => ({ status: 202, body: { approval: { id: 5 } } }) });
    renderApp("/records");
    const panel = await openPanel(user);
    await within(panel).findByRole("option", { name: "박도움" });
    await user.selectOptions(within(panel).getByLabelText("처리자"), "박도움");
    await user.click(within(panel).getByRole("button", { name: "빼기 요청" }));
    const bar = within(panel).getByRole("group", { name: "김하늘 고객의 이 제공에서 생명사랑 빼기를 요청할까요?" });
    expect(bar).toHaveTextContent("고치던 처리자는 함께 저장하지 않고 버려요.");
    await user.click(within(bar).getByRole("button", { name: "빼기 요청" }));
    expect((await screen.findAllByText(REQUESTED)).length).toBeGreaterThan(0);
    expect(cancels(calls)).toEqual([{ version: 1 }]);
    expect(calls.some((c) => c.init?.method === "PATCH")).toBe(false);
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "김하늘 고객 제공 내역 고치기" })).toBeNull());
  });

  it("빼기 요청이 이미 기다리면 판에 알리고 단추를 막는다", async () => {
    const user = userEvent.setup();
    const WAITING = "이 제공의 생명사랑 표시를 지우는 승인 요청이 이미 기다리고 있어요.";
    let waiting: string | null = null;
    base(staffMe(), {
      "GET /api/stats/provisions/7": () => ({ body: { provision: prov(), customer: null, waiting } }),
      [`POST ${CANCEL}`]: () => {
        waiting = WAITING;
        return { status: 409, body: { error: "ALREADY_REQUESTED", message: WAITING } };
      },
    });
    renderApp("/records");
    const panel = await openPanel(user);
    await user.click(within(panel).getByRole("button", { name: "빼기 요청" }));
    await user.click(within(within(panel).getByRole("group", { name: /빼기를 요청할까요/ })).getByRole("button", { name: "빼기 요청" }));
    expect(await within(panel).findByText(new RegExp(WAITING))).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "빼기 요청" })).toBeDisabled();
    expect(within(panel).getByRole("button", { name: CHANGE })).toHaveFocus();
  });

  it("그사이 다른 자리에서 뺐으면 알리고 판을 새 내용으로. 까닭 모를 실패는 이 화면의 문구로 알리고 물은 것을 둔다", async () => {
    const user = userEvent.setup();
    let tries = 0;
    const now = () => prov(tries > 1 ? { lifelove: false, version: 2 } : {});
    base(me(), {
      "GET /api/stats/provisions": () => ({ body: { provisions: [now()], total: 1, page: 1, pageSize: 20 } }),
      "GET /api/stats/provisions/7": () => ({ body: { provision: now(), customer: null, waiting: null } }),
      [`POST ${CANCEL}`]: () => (tries++ === 0 ? { status: 500, body: { error: "INTERNAL", message: "x" } } : { status: 409, body: { error: "NOT_LIFELOVE", message: "x" } }),
    });
    renderApp("/records");
    const panel = await openPanel(user);
    await user.click(within(panel).getByRole("button", { name: "빼기" }));
    const bar = within(panel).getByRole("group", { name: /뺄까요/ });
    await user.click(within(bar).getByRole("button", { name: "빼기" }));
    expect((await screen.findAllByText("빼지 못했어요. 잠시 뒤 다시 눌러 주세요.")).length).toBeGreaterThan(0);
    await user.click(within(bar).getByRole("button", { name: "빼기" }));
    expect((await screen.findAllByText("이미 생명사랑 표시가 없는 제공이에요. 목록을 새로 불러왔어요.")).length).toBeGreaterThan(0);
    await waitFor(() => expect(within(panel).getByRole("button", { name: MARK })).toBeEnabled());
    expect(within(panel).queryByRole("group", { name: /뺄까요/ })).toBeNull();
    expect(within(panel).getByRole("button", { name: CHANGE })).toHaveFocus();
  });
});

describe("새로 찾는 동안", () => {
  it.each([
    ["/records", "provisions", "제공 내역", prov()],
    ["/records/visits", "visits", "방문 기록", visit()],
    ["/records/life", "lifelove", "생명사랑 제공 내역", life()],
  ])("%s: 0건이던 화면은 답이 올 때까지 앞에 찾은 말 그대로 둔다", async (path, key, what, found) => {
    const user = userEvent.setup();
    let answer: (() => void) | undefined;
    base(me(), {
      [`GET /api/stats/${key}`]: async (u) => {
        const q = u.searchParams.get("q");
        if (q === "김하늘") await new Promise<void>((r) => (answer = r));
        const list = q === "박가" ? [] : [found];
        return { body: { [key]: list, total: list.length, page: 1, pageSize: 20 } };
      },
    });
    renderApp(path);
    await screen.findByText("김하늘");
    await user.type(search(), "박가");
    const none = await screen.findByText(`‘박가’로 찾은 ${what}이 없어요`);
    await user.clear(search());
    await user.type(search(), "김하늘");
    // 새 말로 물었지만 아직 답이 없다(적는 사이의 말로 물은 것이 아니라)
    await waitFor(() => expect(answer).toBeDefined());
    await waitFor(() => expect(none.closest("[aria-busy]")).toHaveAttribute("aria-busy", "true"));
    expect(screen.queryByText(/‘김하늘’(으)?로 찾은/)).toBeNull();
    act(() => answer!());
    expect(await screen.findByRole("row", { name: /김하늘/ })).toBeInTheDocument();
  });
});

describe("기록의 표", () => {
  it.each(["/records", "/records/visits", "/records/life"])("%s: 줄이 적어도 한 쪽에 보일 줄 수를 고를 수 있다", async (path) => {
    base();
    renderApp(path);
    await screen.findByText("김하늘");
    expect(screen.getByLabelText("한 쪽에 보일 줄 수")).toBeInTheDocument();
  });

  it("방문 일자에서 ↓로 줄을 옮기면 앞 줄에서 고르던 날짜의 테두리가 사라진다", async () => {
    const user = userEvent.setup();
    base(me(), { "GET /api/stats/visits": () => ({ body: { visits: [visit(), visit({ key: "c4", customerId: 4, name: "한가람" })], total: 2, page: 1, pageSize: 20 } }) });
    renderApp("/records/visits");
    await screen.findByText("김하늘");
    const marked = () => screen.getAllByRole("button", { name: /받은 것 보기$/ }).filter((b) => b.className.includes("inset_0_0_0_2px"));
    await user.keyboard("{ArrowDown}{ArrowRight}");
    expect(marked()).toHaveLength(1);
    await user.keyboard("{ArrowDown}");
    expect(marked()).toHaveLength(0);
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("row", { name: /한가람/ })).toContainElement(marked()[0]!);
  });

  it("생명사랑은 제공일로도 찾고, 줄 안에는 Delete 꼬리표 없이 표 아래 안내만 있다(#111)", async () => {
    const user = userEvent.setup();
    const calls = base();
    renderApp("/records/life");
    const table = await screen.findByRole("table", { name: "생명사랑 제공 현황" });
    await within(table).findByText("김하늘");
    expect(within(table).queryByText("Delete")).toBeNull();
    expect(screen.getByText((_, el) => el?.tagName === "SPAN" && /↑ ?↓ 옮기기 · Delete ?지우기 ·/.test((el.textContent ?? "").replace(/\s+/g, " ")))).toBeInTheDocument();
    // 단추는 들어오자마자 첫 줄에 나와 있지 않는다(#20)
    expect(within(table).getByRole("button", { name: /생명사랑 지우기$/ }).parentElement).toHaveClass("row-buttons");
    await user.selectOptions(screen.getByLabelText("찾을 칸"), "제공일");
    await user.type(search(), "12. 16.");
    const p = () => lastCall(calls, "/api/stats/lifelove")!.url.searchParams;
    await waitFor(() => expect([p().get("field"), p().get("fq")]).toEqual(["date", "12. 16."]));
  });

  it("날짜를 되풀이 잘못 쳐도, 생명사랑을 잇달아 지워도 같은 알림은 한 장", async () => {
    const user = userEvent.setup();
    base(me(), { "POST /api/provisions/7/lifelove-cancel": () => ({ body: { provision: { id: 7, version: 2 } } }) });
    const { router } = renderApp("/records");
    await screen.findByText("김하늘");
    const toasts = (text: string) => [...document.querySelectorAll("[data-sonner-toast]")].filter((t) => t.textContent!.includes(text));
    for (const wrong of ["어제", "그제"]) {
      await user.clear(screen.getByLabelText("시작일"));
      await user.type(screen.getByLabelText("시작일"), `${wrong}{Enter}`);
    }
    await waitFor(() => expect(toasts("날짜를 알아보지 못했어요")).toHaveLength(1));
    await act(() => router.navigate("/records/life"));
    for (let i = 0; i < 2; i++) {
      await user.click(await screen.findByRole("button", { name: /생명사랑 지우기$/ }));
      await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "생명사랑 지우기" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    }
    expect(toasts("생명사랑 표시를 지웠어요")).toHaveLength(1);
  });

  it.each([
    ["/records", "제공 내역", "받은 것"],
    ["/records/visits", "이용자별 방문 일자", "방문일"],
    ["/records/life", "생명사랑 제공 현황", "이용자분류"],
  ])("%s의 열 폭은 글 길이로 정하지 않고, 한 열만 남는 자리를 갖는다", async (path, name, rest) => {
    base();
    renderApp(path);
    const table = await screen.findByRole("table", { name });
    expect(table).toHaveClass("table-fixed");
    const loose = within(table).getAllByRole("columnheader").filter((th) => !/(^| )w-/.test(th.className));
    expect(loose.map((th) => th.textContent!.replace(/[▲▼]/g, ""))).toEqual([rest]);
  });
});

describe("좁은 창의 도구 줄", () => {
  it.each([
    ["/records", "기간 바로 고르기"],
    ["/records/visits", "기간 바로 고르기"],
    ["/records/life", "분기"],
  ])("%s의 엑셀 내려받기는 바로 고르기와 한 묶음이라 혼자 다음 줄로 떨어지지 않는다", async (path, name) => {
    base();
    renderApp(path);
    const quick = await screen.findByRole("radiogroup", { name });
    const row = screen.getByRole("search").parentElement!;
    const end = [...row.children].at(-1)!;
    expect(end).toContainElement(quick);
    expect(end).toContainElement(screen.getByRole("button", { name: "엑셀 내려받기" }));
  });
});

describe("예전 주소", () => {
  it.each([
    ["/statistics", "/records"],
    ["/statistics?tab=visits", "/records/visits"],
    ["/statistics?tab=lifelove", "/records/life"],
  ])("%s는 %s로 옮겨 준다", async (from, to) => {
    base();
    const { router } = renderApp(from);
    await waitFor(() => expect(router.state.location.pathname + router.state.location.search).toBe(to));
  });
});

describe("기록의 초성 찾기(#104)", () => {
  it("「ㅎ」을 막 친 동안에는 묻지 않고 앞 목록을 두고, 두 글자부터 찾는다", async () => {
    const user = userEvent.setup();
    const calls = base();
    renderApp("/records/visits");
    await row(/김하늘/);
    const asked = () => calls.filter((c) => c.url.pathname === "/api/stats/visits").map((c) => c.url.searchParams.get("q") ?? "");
    await user.type(search(), "ㅎ");
    await act(() => new Promise<void>((ok) => setTimeout(ok, 400)));
    expect(asked()).toEqual([""]);
    await user.type(search(), "ㄱㄷ");
    await waitFor(() => expect(asked()).toEqual(["", "ㅎㄱㄷ"]));
  });
});

describe("전체 찾기에서 찾을 말을 들고 왔을 때(#103)", () => {
  /** 전체 찾기가 하는 대로 옮겨 간다(찾기 창은 QuickFind.test.tsx에서 본다). */
  const arrive = async (calls: ReturnType<typeof base>, to: string) => {
    const { router } = renderApp("/customers");
    await waitFor(() => expect(calls.some((c) => c.url.pathname === "/api/customers")).toBe(true));
    await act(() => router.navigate(to, { state: { find: "홍길동" } }));
    await waitFor(() => expect(search()).toHaveValue("홍길동"));
    return router;
  };
  const none = { body: { provisions: [], total: 0, page: 1, pageSize: 20 } };

  it("처음 기간에 없으면 기간을 바꾸라고 알리고, 바꿔도 그 말로 이어 찾는다. 새로 친 말은 전처럼 비운다", async () => {
    const user = userEvent.setup();
    const calls = base(staffMe(), { "GET /api/stats/provisions": (u) => (u.searchParams.get("from") === todayKst() ? none : { body: { provisions: [prov({ customerName: "홍길동" })], total: 1, page: 1, pageSize: 20 } }) });
    await arrive(calls, "/records");
    expect(await screen.findByText("‘홍길동’으로 찾은 제공 내역이 없어요")).toBeInTheDocument();
    expect(screen.getByText("검색어를 바꾸거나 기간을 다시 골라 보세요.")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "이번 달" }));
    await row(/홍길동/);
    expect(search()).toHaveValue("홍길동");
    expect(lastCall(calls, "/api/stats/provisions")!.url.searchParams.get("q")).toBe("홍길동");
    await user.type(search(), "이");
    await user.click(screen.getByRole("radio", { name: "지난 달" }));
    expect(search()).toHaveValue("");
  });

  it("판을 본 뒤 다른 말로 찾았다가 뒤로 가면, 그때 찾던 말과 목록이 돌아온다", async () => {
    const user = userEvent.setup();
    const calls = base(staffMe());
    const router = await arrive(calls, "/records");
    await openPanel(user);
    await act(() => router.navigate("/records", { state: { find: "김하늘" } }));
    await waitFor(() => expect(search()).toHaveValue("김하늘"));
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/records/7");
    await waitFor(() => expect(search()).toHaveValue("홍길동"));
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/records");
    await waitFor(() => expect(lastCall(calls, "/api/stats/provisions")!.url.searchParams.get("q")).toBe("홍길동"));
    expect(search()).toHaveValue("홍길동");
  });

  it("막 바꿔 친 말이 아직 반영되기 전에 기간을 바꿔도, 칸에 없는 말로 묻지 않는다", async () => {
    const user = userEvent.setup();
    const calls = base(staffMe());
    await arrive(calls, "/records/visits");
    await user.clear(search());
    await user.type(search(), "김");
    await user.click(screen.getByRole("radio", { name: "지난 달" }));
    expect(search()).toHaveValue("");
    await act(() => new Promise<void>((ok) => setTimeout(ok, 400)));
    const moved = calls.filter((c) => c.url.pathname === "/api/stats/visits").map((c) => [c.url.searchParams.get("from"), c.url.searchParams.get("q") ?? ""]);
    const from = moved.at(-1)![0];
    expect(from).not.toBe(moved[0]![0]);
    expect(moved.filter(([f]) => f === from).map(([, q]) => q)).toEqual([""]);
  });

  it("판을 여닫아도 그사이 바꾼 말을 되돌리지 않고, 뒤로 가기로 돌아오면 들고 온 말로 다시 연다", async () => {
    const user = userEvent.setup();
    const calls = base(staffMe());
    const router = await arrive(calls, "/records");
    await user.clear(search());
    await user.type(search(), "김하늘");
    await openPanel(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
    expect(search()).toHaveValue("김하늘");
    await act(() => router.navigate("/customers"));
    await waitFor(() => expect(screen.queryByRole("searchbox", { name: "기록 검색하기" })).not.toBeInTheDocument());
    await act(() => router.navigate(-1));
    await waitFor(() => expect(search()).toHaveValue("홍길동"));
  });
});

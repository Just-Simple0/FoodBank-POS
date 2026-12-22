import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LifeRow, Overview, ProvisionRow, VisitRow } from "../../api/stats";
import { todayKst } from "../../lib/format";
import { me } from "../../test/fixtures";
import { renderApp } from "../../test/render";
import { REQUESTED } from "./EditProvisionDialog";
import { addDays } from "./periods";

// 모두 지어낸 가짜 데이터.
afterEach(() => {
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

const staffMe = () => me({ user: { id: 2, login: "lee.staff@example.com", displayName: "이사무", role: "staff", status: "active", pinSet: false, mainPcOnly: false } });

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

const visit = (over: Partial<VisitRow> = {}): VisitRow => ({ key: "c3", customerId: 3, name: "김하늘", birth: "1950-01-02", dates: ["2026-12-16", "2026-11-02"], ...over });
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

function base(who = me(), extra: Record<string, Route> = {}) {
  return stub({
    "GET /api/me": () => ({ body: who }),
    "GET /api/admin/notifications": () => ({ body: { notifications: [] } }),
    "GET /api/stats/overview": () => ({ body: overview() }),
    "GET /api/stats/provisions": () => ({ body: { provisions: [prov()], total: 1, page: 1, pageSize: 20 } }),
    "GET /api/stats/visits": () => ({ body: { visits: [visit()], total: 1, page: 1, pageSize: 20 } }),
    "GET /api/stats/lifelove": () => ({ body: { lifelove: [life({ userType: "독거노인", category: "기초수급" })], total: 1, page: 1, pageSize: 20 } }),
    "GET /api/stats/month": (u) => ({ body: { month: u.searchParams.get("month"), days: [{ day: `${u.searchParams.get("month")}-01`, visitors: 3 }], total: 3 } }),
    ...extra,
  });
}

const lastCall = (calls: ReturnType<typeof stub>, path: string) => [...calls].reverse().find((c) => c.url.pathname === path);

describe("통계 카드", () => {
  it("앞 영업일과 견준 변화를 색과 화살표로 보이고, 날짜별 방문 창을 연다", async () => {
    const user = userEvent.setup();
    base();
    renderApp("/statistics");
    const visitors = await screen.findByRole("region", { name: "일일 방문 인원" });
    expect(await within(visitors).findByText("12")).toBeInTheDocument();
    expect(within(visitors).getByText(/2명 \(20%\) 증가/)).toHaveClass("text-rise");
    const items = screen.getByRole("region", { name: "일일 제공 수량" });
    expect(within(items).getByText(/10개 \(25%\) 감소/)).toHaveClass("text-fall");
    const month = screen.getByRole("region", { name: "월간 방문 인원 (12월)" });
    expect(within(month).getByText("방문률 25%")).toBeInTheDocument();
    expect(screen.getByText(/기준일 12월 16일 \(수\), 견준 날 12월 15일 \(화\)/)).toBeInTheDocument();

    await user.click(within(month).getByRole("button", { name: "날짜별 보기" }));
    const dialog = await screen.findByRole("dialog", { name: "월별 일일 방문" });
    expect(await within(dialog).findByText("12월 1일 (화)")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "‹ 이전 달" }));
    expect(await within(dialog).findByText("11월 1일 (일)")).toBeInTheDocument();
  });

  it("공휴일을 못 받으면 그렇게 알린다", async () => {
    base(me(), { "GET /api/stats/overview": () => ({ body: overview({ holidaysUnknown: true, daily: { visitors: 5, prevVisitors: 5, items: 0, prevItems: 0 } }) }) });
    renderApp("/statistics");
    expect(await screen.findByText(/공휴일 목록을 받아오지 못해/)).toBeInTheDocument();
    expect(screen.getAllByText("변동 없음")).toHaveLength(2);
  });
});

describe("물품 제공 내역", () => {
  it("품목을 줄마다 보이고, 검색·기간·정렬이 요청에 실린다", async () => {
    const user = userEvent.setup();
    const calls = base();
    renderApp("/statistics");
    const table = await screen.findByRole("table", { name: "물품 제공 내역" });
    expect(await within(table).findByText("김하늘")).toBeInTheDocument();
    expect(within(table).getByText("생명사랑")).toBeInTheDocument();
    expect(within(table).getByText("쌀 10kg")).toBeInTheDocument();
    expect(within(table).getByText("소계")).toBeInTheDocument();

    const today = todayKst();
    let p = lastCall(calls, "/api/stats/provisions")!.url.searchParams;
    expect([p.get("from"), p.get("to"), p.get("sort"), p.get("pageSize")]).toEqual([today, today, "date", "20"]);

    await user.click(screen.getByRole("button", { name: "어제" }));
    const y = addDays(today, -1);
    await waitFor(() => expect(lastCall(calls, "/api/stats/provisions")!.url.searchParams.get("from")).toBe(y));

    await user.type(screen.getByLabelText("통합 검색"), "하늘");
    await waitFor(() => expect(lastCall(calls, "/api/stats/provisions")!.url.searchParams.get("q")).toBe("하늘"));

    await user.click(screen.getByRole("button", { name: "상세 검색" }));
    await user.selectOptions(screen.getByLabelText("찾을 칸"), "items");
    await user.type(screen.getByLabelText("찾을 말"), "두부");
    await user.click(screen.getByLabelText("정확히 일치"));
    await waitFor(() => {
      p = lastCall(calls, "/api/stats/provisions")!.url.searchParams;
      expect([p.get("field"), p.get("fq"), p.get("exact")]).toEqual(["items", "두부", "1"]);
    });

    await user.click(within(table).getByRole("button", { name: /고객명/ }));
    await waitFor(() => expect(lastCall(calls, "/api/stats/provisions")!.url.searchParams.get("sort")).toBe("name"));
  });

  it("이번 제공 비고는 표 끝 칸에 두 줄까지 보이고, 고치기 창에서 전부 보되 고치지는 않는다", async () => {
    const user = userEvent.setup();
    const long = "쌀은 다음 방문 때 드리기로 함. ".repeat(6).trim();
    base(me(), {
      "GET /api/stats/provisions": () => ({
        body: { provisions: [prov({ note: long }), prov({ id: 8, customerName: "박구름", note: "" })], total: 2, page: 1, pageSize: 20 },
      }),
    });
    renderApp("/statistics");
    const table = await screen.findByRole("table", { name: "물품 제공 내역" });
    const headers = within(table).getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers.slice(-2)).toEqual(["비고", "관리"]);
    const cell = await within(table).findByText(long);
    expect(cell).toHaveClass("line-clamp-2");
    expect(cell).toHaveAttribute("title", long);

    await user.click(screen.getByRole("button", { name: /^김하늘 .+ 제공 내역 고치기$/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(long)).toBeInTheDocument();
    expect(within(dialog).getByText(/바꾸려면 창구의 ‘물품 교환’을 써 주세요/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("textbox", { name: /비고/ })).not.toBeInTheDocument();
  });

  it("책임자가 고객을 바꿔 고치면 불러온 판으로 바로 저장한다", async () => {
    const user = userEvent.setup();
    const calls = base(me(), {
      "GET /api/customers/search": () => ({ body: { customers: [{ id: 9, name: "이바다", birth: "1960-03-04", gender: "남", region1: "가동", phone: "01000000001" }] } }),
      "PATCH /api/provisions/7": () => ({ body: { provision: { id: 7, version: 2 } } }),
    });
    renderApp("/statistics");
    await user.click(await screen.findByRole("button", { name: /^김하늘 .+ 제공 내역 고치기$/ }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("combobox", { name: "바꿀 고객" }), "이바");
    await user.click(await within(dialog).findByRole("option", { name: /이바다/ }));
    expect(await within(dialog).findByText("이바다")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect((await screen.findAllByText("제공 내역을 고쳤어요.")).length).toBeGreaterThan(0);
    const call = lastCall(calls, "/api/provisions/7")!;
    expect(JSON.parse(String(call.init!.body))).toEqual({ version: 1, customerId: 9 });
  });

  it("바꿀 고객이 그 분기에 생명사랑을 받았으면 확인을 받고 다시 보낸다", async () => {
    const user = userEvent.setup();
    let patches = 0;
    const calls = base(me(), {
      "GET /api/customers/search": () => ({ body: { customers: [{ id: 9, name: "이바다", birth: "1960-03-04", gender: "남", region1: "가동", phone: "01000000001" }] } }),
      "PATCH /api/provisions/7": () =>
        patches++ === 0
          ? { status: 409, body: { error: "CONFIRM_REQUIRED", message: "확인이 필요한 내용이 있어요.", details: { violations: [], lifeloveRepeat: { quarter: "2026-Q4" } } } }
          : { body: { provision: { id: 7, version: 2 } } },
    });
    renderApp("/statistics");
    await user.click(await screen.findByRole("button", { name: /^김하늘 .+ 제공 내역 고치기$/ }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("combobox", { name: "바꿀 고객" }), "이바");
    await user.click(await within(dialog).findByRole("option", { name: /이바다/ }));
    expect(await within(dialog).findByText("이바다")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    // 새 제공과 같은 확인 창으로 묻고, 처음 초점은 취소에 있다(Enter를 다시 눌러도 바로 확인되지 않게)
    const ask = await screen.findByRole("alertdialog", { name: "그래도 이 고객으로 옮길까요?" });
    expect(ask).toHaveTextContent("이 제공의 분기(2026년 4분기)에 이미 생명사랑을 받았어요");
    await waitFor(() => expect(within(ask).getByRole("button", { name: "취소" })).toHaveFocus());
    expect(JSON.parse(String(lastCall(calls, "/api/provisions/7")!.init!.body))).toEqual({ version: 1, customerId: 9 });
    await user.click(within(ask).getByRole("button", { name: "그래도 저장" }));
    expect((await screen.findAllByText("제공 내역을 고쳤어요.")).length).toBeGreaterThan(0);
    expect(JSON.parse(String(lastCall(calls, "/api/provisions/7")!.init!.body))).toEqual({ version: 1, customerId: 9, confirm: { lifeloveRepeat: true } });
  });

  it("담당자도 확인을 받으면 '그래도 승인 요청'으로 보내고, 다른 이유로 막히면 확인 안내를 거둔다", async () => {
    const user = userEvent.setup();
    let patches = 0;
    const calls = base(staffMe(), {
      "GET /api/customers/search": () => ({ body: { customers: [{ id: 9, name: "이바다", birth: "1960-03-04", gender: "남", region1: "가동", phone: "01000000001" }] } }),
      "PATCH /api/provisions/7": () =>
        patches++ === 0
          ? { status: 409, body: { error: "CONFIRM_REQUIRED", message: "확인이 필요한 내용이 있어요.", details: { violations: [], lifeloveRepeat: { quarter: "2026-Q4" } } } }
          : { status: 409, body: { error: "MONTHLY_LIMIT", message: "이 제공의 달에 이미 받아 간 고객이에요(12월 3일).", details: { visitDate: "2026-12-03" } } },
    });
    renderApp("/statistics");
    await user.click(await screen.findByRole("button", { name: /^김하늘 .+ 제공 내역 고치기$/ }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("combobox", { name: "바꿀 고객" }), "이바");
    await user.click(await within(dialog).findByRole("option", { name: /이바다/ }));
    await within(dialog).findByText("이바다");
    await user.click(within(dialog).getByRole("button", { name: "승인 요청" }));
    const ask = await screen.findByRole("alertdialog", { name: "그래도 이 고객으로 옮길까요?" });
    await user.click(within(ask).getByRole("button", { name: "그래도 승인 요청" }));
    expect(JSON.parse(String(lastCall(calls, "/api/provisions/7")!.init!.body))).toEqual({ version: 1, customerId: 9, confirm: { lifeloveRepeat: true } });
    expect(await within(dialog).findByText(/12월 3일/)).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(within(dialog).getByRole("button", { name: "승인 요청" })).toBeInTheDocument();
  });

  it("생명사랑 확인 창에서 취소하면 보내지 않고, 다음 저장에 확인을 붙이지 않는다", async () => {
    const user = userEvent.setup();
    const calls = base(me(), {
      "GET /api/customers/search": () => ({ body: { customers: [{ id: 9, name: "이바다", birth: "1960-03-04", gender: "남", region1: "가동", phone: "01000000001" }] } }),
      "PATCH /api/provisions/7": () => ({
        status: 409,
        body: { error: "CONFIRM_REQUIRED", message: "확인이 필요한 내용이 있어요.", details: { violations: [], lifeloveRepeat: { quarter: "2026-Q4" } } },
      }),
    });
    renderApp("/statistics");
    await user.click(await screen.findByRole("button", { name: /^김하늘 .+ 제공 내역 고치기$/ }));
    const dialog = await screen.findByRole("dialog", { name: "제공 내역 고치기" });
    await user.type(within(dialog).getByRole("combobox", { name: "바꿀 고객" }), "이바");
    await user.click(await within(dialog).findByRole("option", { name: /이바다/ }));
    await within(dialog).findByText("이바다");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    const ask = await screen.findByRole("alertdialog");
    await user.keyboard("{Enter}"); // 초점이 취소에 있으므로 확인하지 않고 닫힌다
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(ask).not.toBeInTheDocument();
    const patches = calls.filter((c) => c.init?.method === "PATCH");
    expect(patches).toHaveLength(1);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await screen.findByRole("alertdialog");
    expect(JSON.parse(String(lastCall(calls, "/api/provisions/7")!.init!.body))).toEqual({ version: 1, customerId: 9 });
  });

  it("저장하는 사이 고객을 다시 고르면 늦게 온 생명사랑 경고를 새 고객에 적용하지 않는다", async () => {
    const user = userEvent.setup();
    let release: (() => void) | undefined;
    const calls = base(me(), {
      "GET /api/customers/search": (u) => ({
        body: {
          customers:
            u.searchParams.get("q") === "박"
              ? [{ id: 11, name: "박구름", birth: "1955-05-05", gender: "여", region1: "가동", phone: "01000000002" }]
              : [{ id: 9, name: "이바다", birth: "1960-03-04", gender: "남", region1: "가동", phone: "01000000001" }],
        },
      }),
      "PATCH /api/provisions/7": () =>
        release === undefined
          ? new Promise((resolve) => {
              release = () =>
                resolve({ status: 409, body: { error: "CONFIRM_REQUIRED", message: "확인이 필요한 내용이 있어요.", details: { violations: [], lifeloveRepeat: { quarter: "2026-Q4" } } } });
            })
          : { body: { provision: { id: 7, version: 2 } } },
    });
    renderApp("/statistics");
    await user.click(await screen.findByRole("button", { name: /^김하늘 .+ 제공 내역 고치기$/ }));
    const dialog = await screen.findByRole("dialog");
    const search = within(dialog).getByRole("combobox", { name: "바꿀 고객" });
    await user.type(search, "이바");
    await user.click(await within(dialog).findByRole("option", { name: /이바다/ }));
    await within(dialog).findByText("이바다");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() => expect(release).toBeDefined());
    // 답이 오기 전에 다른 고객을 고른다
    await user.clear(search);
    await user.type(search, "박");
    await user.click(await within(dialog).findByRole("option", { name: /박구름/ }));
    await within(dialog).findByText("박구름");
    release!();
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "저장" })).toBeEnabled());
    expect(within(dialog).queryByText(/이미 생명사랑을 받았어요/)).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "그래도 저장" })).toBeNull();
    // 새 고객으로 다시 저장할 때 옛 확인을 붙이지 않는다
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect((await screen.findAllByText("제공 내역을 고쳤어요.")).length).toBeGreaterThan(0);
    expect(JSON.parse(String(lastCall(calls, "/api/provisions/7")!.init!.body))).toEqual({ version: 1, customerId: 11 });
  });

  it("바꿀 고객이 그달에 이미 받아 갔으면 서버 안내를 보이고 창을 둔다", async () => {
    const user = userEvent.setup();
    base(me(), {
      "GET /api/customers/search": () => ({ body: { customers: [{ id: 9, name: "이바다", birth: "1960-03-04", gender: "남", region1: "가동", phone: "01000000001" }] } }),
      "PATCH /api/provisions/7": () => ({
        status: 409,
        body: { error: "MONTHLY_LIMIT", message: "이 제공의 달에 이미 받아 간 고객이에요(12월 3일).", details: { visitDate: "2026-12-03" } },
      }),
    });
    renderApp("/statistics");
    await user.click(await screen.findByRole("button", { name: /^김하늘 .+ 제공 내역 고치기$/ }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("combobox", { name: "바꿀 고객" }), "이바");
    await user.click(await within(dialog).findByRole("option", { name: /이바다/ }));
    await within(dialog).findByText("이바다");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("12월 3일");
    expect(within(dialog).getByRole("button", { name: "저장" })).toBeInTheDocument();
  });

  it("아무것도 안 바꾸면 보내지 않는다", async () => {
    const user = userEvent.setup();
    const calls = base();
    renderApp("/statistics");
    await user.click(await screen.findByRole("button", { name: /^김하늘 .+ 제공 내역 고치기$/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("바뀐 내용이 없어요.");
    expect(calls.some((c) => c.init?.method === "PATCH")).toBe(false);
  });

  it("담당자는 처리자를 고쳐도 승인 요청으로 보낸다", async () => {
    const user = userEvent.setup();
    const calls = base(staffMe(), { "PATCH /api/provisions/7": () => ({ status: 202, body: { approval: { id: 4 } } }) });
    renderApp("/statistics");
    expect(await screen.findByText(/지원 중인 고객의 내역만 보이고/)).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /^김하늘 .+ 제공 내역 고치기$/ }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("처리자"), "박도움");
    await user.click(within(dialog).getByRole("button", { name: "승인 요청" }));
    expect((await screen.findAllByText(REQUESTED)).length).toBeGreaterThan(0);
    expect(JSON.parse(String(lastCall(calls, "/api/provisions/7")!.init!.body))).toEqual({ version: 1, handledBy: "박도움" });
  });

  it("그사이 바뀌었으면 목록을 새로 불러오고 창을 닫는다", async () => {
    const user = userEvent.setup();
    let listCalls = 0;
    base(me(), {
      "GET /api/stats/provisions": () => (listCalls++, { body: { provisions: [prov()], total: 1, page: 1, pageSize: 20 } }),
      "PATCH /api/provisions/7": () => ({ status: 409, body: { error: "STALE", message: "다른 자리에서 바뀌었어요." } }),
    });
    renderApp("/statistics");
    await user.click(await screen.findByRole("button", { name: /^김하늘 .+ 제공 내역 고치기$/ }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("처리자"), "박도움");
    const before = listCalls;
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect((await screen.findAllByText(/목록을 새로 불러왔으니 다시 확인하세요/)).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(listCalls).toBeGreaterThan(before);
  });

  it("날짜 칸은 다 고친 뒤에 반영하고, 시작일이 늦으면 부르지 않는다", async () => {
    const user = userEvent.setup();
    const calls = base();
    renderApp("/statistics");
    await screen.findByRole("table", { name: "물품 제공 내역" });
    const count = () => calls.filter((c) => c.url.pathname === "/api/stats/provisions").length;
    const before = count();
    const from = screen.getByLabelText("시작일");
    await user.clear(from);
    await user.type(from, "2099-01-01");
    expect(count()).toBe(before);
    await user.tab();
    expect(await screen.findByText("시작일이 끝일보다 늦어요. 기간을 다시 고르세요.")).toBeInTheDocument();
    expect(count()).toBe(before);
  });

  it("지우기는 한 번 더 묻고, 담당자는 삭제 요청이 된다", async () => {
    const user = userEvent.setup();
    const calls = base(staffMe(), { "POST /api/provisions/7/delete": () => ({ status: 202, body: { approval: { id: 5 } } }) });
    renderApp("/statistics");
    await user.click(await screen.findByRole("button", { name: /^김하늘 .+ 제공 내역 지우기$/ }));
    const dialog = await screen.findByRole("alertdialog", { name: "제공 내역 삭제를 요청할까요?" });
    await user.click(within(dialog).getByRole("button", { name: "삭제 요청" }));
    expect((await screen.findAllByText(REQUESTED)).length).toBeGreaterThan(0);
    expect(JSON.parse(String(lastCall(calls, "/api/provisions/7/delete")!.init!.body))).toEqual({ version: 1 });
  });
});

describe("다른 탭", () => {
  it("탭은 주소에 남고, 방문 일자는 회계연도로 부른다", async () => {
    const user = userEvent.setup();
    const calls = base();
    const { router } = renderApp("/statistics");
    await user.click(await screen.findByRole("tab", { name: "이용자별 방문 일자" }));
    await waitFor(() => expect(router.state.location.search).toBe("?tab=visits"));
    const table = await screen.findByRole("table", { name: "이용자별 방문 일자" });
    expect(await within(table).findByText("2026.11.02")).toBeInTheDocument();
    expect(lastCall(calls, "/api/stats/visits")!.url.searchParams.get("fy")).toMatch(/^\d\d-\d\d$/);
  });

  it("담당자에게는 이용자구분·분류를 보이지 않는다", async () => {
    base(staffMe(), { "GET /api/stats/lifelove": () => ({ body: { lifelove: [life()], total: 1, page: 1, pageSize: 20 } }) });
    renderApp("/statistics?tab=lifelove");
    const table = await screen.findByRole("table", { name: "생명사랑 제공 현황" });
    expect(await within(table).findByText("김하늘")).toBeInTheDocument();
    expect(within(table).queryByText("이용자구분")).toBeNull();
  });

  it("책임자는 생명사랑 표시를 바로 뗀다", async () => {
    const user = userEvent.setup();
    const calls = base(me(), { "POST /api/provisions/7/lifelove-cancel": () => ({ body: { provision: { id: 7, version: 2 } } }) });
    renderApp("/statistics?tab=lifelove");
    const table = await screen.findByRole("table", { name: "생명사랑 제공 현황" });
    expect(await within(table).findByText("독거노인")).toBeInTheDocument();
    await user.click(within(table).getByRole("button", { name: /^김하늘 .+ 생명사랑 내역 지우기$/ }));
    const dialog = await screen.findByRole("alertdialog", { name: "생명사랑 내역을 지울까요?" });
    await user.click(within(dialog).getByRole("button", { name: "생명사랑 내역 지우기" }));
    expect((await screen.findAllByText("생명사랑 내역을 지웠어요.")).length).toBeGreaterThan(0);
    expect(lastCall(calls, "/api/provisions/7/lifelove-cancel")).toBeTruthy();
  });
});

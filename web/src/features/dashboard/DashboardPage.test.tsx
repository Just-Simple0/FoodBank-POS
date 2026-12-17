import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Dashboard } from "../../api/dashboard";
import { formatDay, todayKst } from "../../lib/format";
import { me } from "../../test/fixtures";
import { renderApp } from "../../test/render";
import { addDays } from "../stats/periods";

// 모두 지어낸 가짜 데이터.
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Reply = { status?: number; body?: unknown };

function stub(dashboard: () => Reply) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1");
      calls.push(url.pathname);
      const routes: Record<string, () => Reply> = {
        "GET /api/me": () => ({ body: me() }),
        "GET /api/admin/notifications": () => ({ body: { notifications: [] } }),
        "GET /api/dashboard": dashboard,
        "GET /api/stats/overview": () => ({ status: 500, body: { error: "X", message: "x" } }),
        "GET /api/products": () => ({ status: 500, body: { error: "X", message: "x" } }),
        "GET /api/products/categories": () => ({ body: { categories: [] } }),
      };
      const r = routes[`${init?.method ?? "GET"} ${url.pathname}`]?.();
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
    { name: "쌀 10kg", qty: 9 },
    { name: "두부", qty: 5 },
    { name: "라면", qty: 3 },
  ],
  recentProducts: [
    { id: 3, name: "참치캔", updatedAt: "2026-12-15T15:30:00.000Z" },
    { id: 1, name: "식용유", updatedAt: "2026-12-01T01:00:00.000Z" },
  ],
  ...over,
});

describe("대시보드", () => {
  it("이용 고객 수·제공 물품·최근 상품을 보여 주고, 카드를 누르면 그 화면으로 간다", async () => {
    const user = userEvent.setup();
    const calls = stub(() => ({ body: dash() }));
    const { router } = renderApp("/");
    const visits = await screen.findByRole("region", { name: "이용 고객 수" });
    expect(await within(visits).findByText("12")).toBeInTheDocument();
    expect(within(visits).getByText(/2명 \(20%\) 증가/)).toHaveClass("text-rise");
    // 그래프의 숫자는 키보드로 펼치는 표로도 본다(누르면 카드 링크가 아니라 표가 열린다).
    const summary = within(visits).getByText("표로 보기");
    expect(within(visits).getByRole("table", { name: "최근 영업일 방문 인원", hidden: true })).not.toBeVisible();
    // 브라우저는 summary에서 Enter·Space로 펼친다(jsdom은 키로 펼치지 않아 누름으로 확인).
    await user.click(summary);
    expect(within(visits).getByRole("table", { name: "최근 영업일 방문 인원" })).toBeVisible();
    expect(within(visits).getByRole("row", { name: "12월 16일 (수) 9명" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");

    const items = screen.getByRole("region", { name: "오늘 제공된 물품" });
    expect(within(items).getByText("30")).toBeInTheDocument();
    expect(within(items).getByText(/10개 \(25%\) 감소/)).toHaveClass("text-fall");
    const top = within(items).getAllByRole("listitem");
    expect(top.map((li) => li.textContent)).toEqual(["🥇1위쌀 10kg9개", "🥈2위두부5개", "🥉3위라면3개"]);

    const recent = screen.getByRole("region", { name: "최근 상품 내역" });
    // 시각은 한국 시간 날짜로(12-15 15:30 UTC는 12-16)
    expect(within(recent).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["참치캔2026. 12. 16.", "식용유2026. 12. 1."]);
    expect(screen.getByText(/기준일 12월 16일 \(수\), 견준 날 12월 14일 \(월\)/)).toBeInTheDocument();

    await user.click(within(visits).getByRole("link", { name: "이용 고객 수" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/statistics"));
    await router.navigate("/");
    // 다른 화면에서 돌아오면 숫자를 다시 읽는다(제공·상품 수정 뒤 옛 숫자가 남지 않게).
    await waitFor(() => expect(calls.filter((c) => c === "/api/dashboard")).toHaveLength(2));
    await user.click(await screen.findByRole("link", { name: "최근 상품 내역" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/products"));
  });

  it("기록이 없으면 안내 문구를 보인다", async () => {
    stub(() => ({ body: dash({ visits: days.map((day) => ({ day, visitors: 0 })), visitors: 0, prevVisitors: 0, items: 0, prevItems: 0, topItems: [], recentProducts: [] }) }));
    renderApp("/");
    expect(await screen.findByText("표시할 방문 기록이 없어요.")).toBeInTheDocument();
    expect(screen.getByText(/기준일에 제공한 물품이 없어요/)).toBeInTheDocument();
    expect(screen.getByText(/최근 추가·수정된 상품이 없어요/)).toBeInTheDocument();
    expect(screen.getAllByText("변동 없음")).toHaveLength(2);
  });

  it("공휴일을 못 받으면 알리고, 불러오지 못하면 다시 불러올 수 있다", async () => {
    let fail = true;
    const user = userEvent.setup();
    stub(() => (fail ? { status: 500, body: { error: "INTERNAL", message: "x" } } : { body: dash({ holidaysUnknown: true }) }));
    renderApp("/");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("대시보드 숫자를 불러오지 못했어요.");
    fail = false;
    await user.click(within(alert).getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByText(/공휴일 목록을 받아오지 못해/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("임박 기준일은 오늘에서 20일·30일 뒤이고, 날짜 계산기로 다른 날을 계산한다", async () => {
    const user = userEvent.setup();
    stub(() => ({ body: dash() }));
    renderApp("/");
    const today = todayKst();
    const card = await screen.findByRole("region", { name: "임박 기준일" });
    expect(within(card).getByText(formatDay(addDays(today, 20)))).toBeInTheDocument();
    expect(within(card).getByText(formatDay(addDays(today, 30)))).toBeInTheDocument();

    await user.click(within(card).getByRole("button", { name: "임박 기준일" }));
    const dialog = await screen.findByRole("dialog", { name: "날짜 계산기" });
    const base = within(dialog).getByLabelText("기준 날짜");
    expect(base).toHaveValue(today);
    fireEvent.change(base, { target: { value: "2026-02-10" } });
    expect(within(dialog).getByText("2026. 3. 2.")).toBeInTheDocument(); // +20(윤년 아님)
    expect(within(dialog).getByText("2026. 3. 12.")).toBeInTheDocument(); // +30

    await user.click(within(dialog).getByText("사용자 지정 계산"));
    const n = within(dialog).getByLabelText("더할 일수");
    await user.type(n, "-1");
    await user.click(within(dialog).getByRole("button", { name: "계산" }));
    expect(within(dialog).getByText(/0에서 3,650 사이의 정수로/)).toBeInTheDocument();
    expect(n).toHaveAttribute("aria-invalid", "true");
    await user.clear(n);
    await user.type(n, "45{Enter}");
    expect(within(dialog).getByText("2026. 3. 27.")).toBeInTheDocument();

    // 기준 날짜를 비우면 결과도 비운다
    fireEvent.change(base, { target: { value: "" } });
    expect(within(dialog).getAllByText("-")).toHaveLength(2);
    await user.click(within(dialog).getByRole("button", { name: "계산" }));
    expect(within(dialog).getByText("기준 날짜를 골라 주세요.")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "오늘" }));
    expect(base).toHaveValue(today);
    await user.click(within(dialog).getAllByRole("button", { name: "닫기" })[0]!);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // 닫으면 연 버튼으로 초점이 돌아온다(Esc로 닫아도).
    const opener = within(card).getByRole("button", { name: "임박 기준일" });
    await waitFor(() => expect(opener).toHaveFocus());
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog", { name: "날짜 계산기" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(opener).toHaveFocus());
  });
});

import { act, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CustomerDetail, CustomerPage, CustomerView, ImportPreview } from "../../api/customers";
import { writeSheet } from "../../lib/xlsx";
import { mockFetch } from "../../test/fetchMock";
import { me } from "../../test/fixtures";
import { stubAnimate, stubDialogStyles, stubGlow } from "../../test/motion";
import { renderApp } from "../../test/render";

// 모두 지어낸 가짜 데이터.
let glow: ReturnType<typeof stubGlow> | null = null;
afterEach(() => {
  glow?.restore();
  glow = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const cust = (over: Partial<CustomerView> = {}): CustomerView => ({
  id: 7,
  name: "김하늘",
  birth: "1948-03-12",
  gender: "여",
  status: "지원",
  region1: "가나동",
  address: "",
  phonePrimary: "01000000001",
  phoneSecondary: null,
  userType: "차상위계층",
  category: "",
  note: "휠체어",
  lastVisit: "2026-12-02",
  ...over,
});
const page = (customers: CustomerView[], total = customers.length): CustomerPage => ({ customers, total, page: 1, pageSize: 50 });
const detail = (over: Partial<CustomerDetail> = {}): CustomerDetail => ({ ...cust(), status: "지원", userType: "차상위계층", category: "", version: "v1", ...over });
const LIST = `/api/customers?status=${encodeURIComponent("지원")}`;
const STAFF_LIST = "/api/customers";
/** 담당자의 목록에는 상태·구분·분류가 오지 않는다(고객 하나를 열면 온다). */
const staffRow = (over: Partial<CustomerView> = {}) => cust({ status: undefined, userType: undefined, category: undefined, ...over });
const twoRows = () => ({ body: page([cust(), cust({ id: 8, name: "이바다", gender: null, phonePrimary: null, lastVisit: null })], 2) });
const panel = (name = "고객 정보") => screen.findByRole("complementary", { name });
const noPanel = () => waitFor(() => expect(screen.queryByRole("complementary", { name: /고객/ })).not.toBeInTheDocument());

/** 알림은 앞 시험의 것이 남아 있을 수 있어 하나 이상 보이면 된다. */
async function toastShown(text: string) {
  expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
}

const staffMe = () =>
  me({ user: { id: 2, displayName: "이사무", role: "staff", status: "active" } });

function routes(extra: Parameters<typeof mockFetch>[0] = {}, who = me()) {
  return mockFetch({
    "GET /api/me": () => ({ body: who }),
    "GET /api/admin/summary": () => ({ body: { pendingApprovals: 0, openNotifications: 0 } }),
    [`GET ${LIST}`]: twoRows,
    [`GET ${STAFF_LIST}`]: () => ({ body: page([staffRow(), staffRow({ id: 8, name: "이바다" })], 2) }),
    ...extra,
  });
}

describe("고객 목록", () => {
  it("책임자는 상태·이용자구분까지 보고, 처음엔 지원만·이름 ㄱㄴㄷ순. 상태를 고르면 주소와 요청이 바뀐다", async () => {
    const user = userEvent.setup();
    const stopped = `status=${encodeURIComponent("중단")}`;
    const { calls } = routes({
      [`GET /api/customers?${stopped}`]: () => ({ body: page([cust({ id: 8, name: "최별", status: "중단" })]) }),
      [`GET ${STAFF_LIST}`]: () => ({ body: page([cust({ id: 9, name: "모두다", status: "사망" })]) }),
    });
    const { router } = renderApp("/customers");
    const table = await screen.findByRole("table", { name: "고객 목록" });
    expect(within(table).getByRole("columnheader", { name: /상태/ })).toBeInTheDocument();
    expect(await within(table).findAllByText("차상위계층")).toHaveLength(2);
    expect(within(table).getByText("010-0000-0001")).toBeInTheDocument();
    expect(within(table).getByText("2026. 12. 2.")).toBeInTheDocument();
    expect(within(table).getByText("기록 없음")).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: /이름/ })).toHaveAttribute("aria-sort", "ascending");
    // 들어오면 커서는 찾기 칸에
    expect(screen.getByRole("searchbox", { name: "고객 찾기" })).toHaveFocus();
    expect(screen.getByRole("radio", { name: "지원" })).toBeChecked();

    await user.click(screen.getByRole("radio", { name: "중단" }));
    await waitFor(() => expect(router.state.location.search).toBe(`?${stopped}`));
    expect(await screen.findByText("최별")).toBeInTheDocument();
    expect(screen.queryByText("김하늘")).not.toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "전체" }));
    expect(await screen.findByText("모두다")).toBeInTheDocument();
    expect(router.state.location.search).toBe("?status=all");
    expect(calls.some((c) => c.url === STAFF_LIST)).toBe(true);
  });

  it("초성이 든 말은 서버에 초성으로도 묻고, 「ㅎ」을 막 친 동안에는 묻지 않고 앞 목록을 둔다(#104)", async () => {
    const user = userEvent.setup();
    const { calls } = routes({
      [`GET /api/customers?q=${encodeURIComponent("ㅎㄱㄷ")}&chosung=1&status=${encodeURIComponent("지원")}`]: () => ({ body: page([cust({ id: 9, name: "홍가다" })]) }),
      [`GET /api/customers?q=${encodeURIComponent("홍가")}&status=${encodeURIComponent("지원")}`]: () => ({ body: page([cust({ id: 9, name: "홍가다" })]) }),
    });
    renderApp("/customers");
    await screen.findByText("이바다");
    const box = screen.getByRole("searchbox", { name: "고객 찾기" });
    await user.type(box, "ㅎ");
    await act(() => new Promise<void>((ok) => setTimeout(ok, 400)));
    expect(calls.some((c) => c.url.includes("q="))).toBe(false);
    expect(screen.getByText("이바다")).toBeInTheDocument();
    await user.type(box, "ㄱㄷ");
    expect(await screen.findByText("홍가다")).toBeInTheDocument();
    expect(calls.filter((c) => c.url.includes("q="))).toHaveLength(1);
    await user.clear(box);
    await user.type(box, "홍가");
    await waitFor(() => expect(calls.some((c) => c.url.includes(`q=${encodeURIComponent("홍가")}&status`))).toBe(true));
  });

  it("전체 찾기의 더 보기로 열었으면 초성으로 묻지 않고, 여기서 새로 찾으면 묻는다(#104)", async () => {
    const user = userEvent.setup();
    const { calls } = routes({ "GET /api/customers?q=*": () => ({ body: page([cust()]) }) });
    const { router } = renderApp(`/customers?q=${encodeURIComponent("ㅇㅇ")}&literal=1&status=all`);
    await screen.findByText("김하늘");
    expect(calls.map((c) => c.url)).toContain(`/api/customers?q=${encodeURIComponent("ㅇㅇ")}`);
    await user.click(screen.getByRole("columnheader", { name: /생년월일/ }).querySelector("button")!);
    await waitFor(() => expect(router.state.location.search).toContain("sort=birth"));
    expect(router.state.location.search).toContain("literal=1");
    await user.type(screen.getByRole("searchbox", { name: "고객 찾기" }), "ㄱ");
    await waitFor(() => expect(calls.some((c) => c.url.includes("chosung=1"))).toBe(true));
    expect(router.state.location.search).not.toContain("literal");
  });

  it("담당자는 상태 거르기와 숨기는 칸이 없고, 무엇이 바로 되는지 안내를 본다", async () => {
    routes({}, staffMe());
    renderApp("/customers");
    const table = await screen.findByRole("table", { name: "고객 목록" });
    expect(within(table).queryByRole("columnheader", { name: /상태/ })).not.toBeInTheDocument();
    expect(within(table).queryByRole("columnheader", { name: /이용자구분/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "상태로 거르기" })).not.toBeInTheDocument();
    expect(screen.getByText(/비고는 바로 고쳐지고, 추가·다른 칸 고치기·지우기는 책임자가 승인하면 반영돼요/)).toBeInTheDocument();
  });

  it("검색어는 잠깐 멈춘 뒤 찾고, 쪽 이동·정렬은 서버에 묻는다", async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 50 }, (_, i) => cust({ id: i + 1, name: `가${i}` }));
    const base = `status=${encodeURIComponent("지원")}`;
    const { calls } = routes({
      [`GET ${LIST}`]: () => ({ body: page(many, 120) }),
      [`GET ${LIST}&page=2`]: () => ({ body: { ...page([cust({ id: 99, name: "둘째쪽" })], 120), page: 2 } }),
      [`GET /api/customers?${base}&dir=desc`]: () => ({ body: page([cust({ name: "거꾸로" })]) }),
      [`GET /api/customers?q=0001&${base}&dir=desc`]: () => ({ body: page([cust({ name: "찾은 고객" })]) }),
    });
    const { router } = renderApp("/customers");
    await screen.findByText("가0");
    expect(screen.getByRole("navigation", { name: "쪽 이동" })).toHaveTextContent("모두 120명 중 1–50");
    expect(screen.getByRole("button", { name: "1쪽" })).toHaveAttribute("aria-current", "page");

    await user.click(screen.getByRole("button", { name: "2쪽" }));
    expect(await screen.findByText("둘째쪽")).toBeInTheDocument();
    expect(router.state.location.search).toBe("?page=2");

    await user.click(screen.getByRole("button", { name: /이름/ }));
    expect(await screen.findByText("거꾸로")).toBeInTheDocument();
    expect(router.state.location.search).toBe("?sort=name&dir=desc");

    await user.type(screen.getByRole("searchbox", { name: "고객 찾기" }), "0001");
    expect(await screen.findByText("찾은 고객")).toBeInTheDocument();
    // 정렬은 첫 쪽부터, 검색어마다 요청하지 않는다
    expect(calls.filter((c) => c.url.startsWith("/api/customers?q=")).map((c) => c.url)).toEqual([`/api/customers?q=0001&${base}&dir=desc`]);
    expect(router.state.location.search).toBe("?q=0001&sort=name&dir=desc");
    // 한 번 더 누르면 풀리지 않고 다시 ㄱㄴㄷ순
    await user.click(screen.getByRole("button", { name: /이름/ }));
    await waitFor(() => expect(router.state.location.search).toBe("?q=0001"));
  });

  it("찾는 고객이 없을 때, 한 명도 없을 때, 불러오지 못했을 때를 나눠 알려 준다", async () => {
    const user = userEvent.setup();
    let fail = true;
    routes({
      [`GET ${LIST}`]: () => (fail ? { status: 500, body: { error: "INTERNAL", message: "x" } } : { body: page([]) }),
      [`GET /api/customers?q=${encodeURIComponent("박가")}&${LIST.split("?")[1]}`]: () => ({ body: page([]) }),
    });
    renderApp("/customers");
    expect(await screen.findByText("고객 목록을 불러오지 못했어요")).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByText("아직 고객이 없어요")).toBeInTheDocument();
    await user.type(screen.getByRole("searchbox", { name: "고객 찾기" }), "박가");
    expect(await screen.findByText("‘박가’로 찾은 고객이 없어요")).toBeInTheDocument();
    expect(screen.getByText(/지원이 아닌 고객은 위에서 ‘전체’를 골라 찾아요/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "지우기" }));
    expect(screen.getByRole("searchbox", { name: "고객 찾기" })).toHaveFocus();
    expect(await screen.findByText("아직 고객이 없어요")).toBeInTheDocument();
  });

  it.each([
    ["중단", "중단이 아닌 고객은 위에서 ‘전체’를 골라 찾아요"],
    ["제외", "제외가 아닌 고객은 위에서 ‘전체’를 골라 찾아요"],
  ])("상태를 %s(으)로 거르고 못 찾으면 거르개 때문일 수 있다고 알린다", async (state, hint) => {
    routes({ [`GET /api/customers?q=${encodeURIComponent("박가")}&status=${encodeURIComponent(state)}`]: () => ({ body: page([]) }) });
    renderApp(`/customers?q=${encodeURIComponent("박가")}&status=${encodeURIComponent(state)}`);
    expect(await screen.findByText("‘박가’로 찾은 고객이 없어요")).toBeInTheDocument();
    expect(screen.getByText(new RegExp(hint))).toBeInTheDocument();
  });

  it("담당자가 찾는 고객이 없을 때는 지원 아닌 고객 이야기를 하지 않는다", async () => {
    routes({ [`GET /api/customers?q=${encodeURIComponent("박가")}`]: () => ({ body: page([]) }) }, staffMe());
    renderApp(`/customers?q=${encodeURIComponent("박가")}`);
    expect(await screen.findByText("찾는 고객이 없어요")).toBeInTheDocument();
    expect(screen.queryByText(/지원이 아닌/)).not.toBeInTheDocument();
  });
});

describe("키보드와 주소", () => {
  const both = {
    "GET /api/customers/7": () => ({ body: { customer: detail() } }),
    "GET /api/customers/8": () => ({ body: { customer: detail({ id: 8, name: "이바다", version: "w1" }) } }),
  };

  it("없던 고객을 다른 PC에서 추가한 뒤 같은 말로 Enter를 누르거나 지웠다가 다시 치면 새로 찾는다(#97)", async () => {
    const user = userEvent.setup();
    let names: string[] = [];
    const Q = `/api/customers?q=${encodeURIComponent("최별")}&status=${encodeURIComponent("지원")}`;
    routes({ [`GET ${Q}`]: () => ({ body: page(names.map((name, i) => cust({ id: 20 + i, name }))) }) });
    renderApp("/customers");
    await screen.findByText("김하늘");
    const box = screen.getByRole("searchbox", { name: "고객 찾기" });
    await user.type(box, "최별");
    expect(await screen.findByText(/^‘최별’.*없어요$/)).toBeInTheDocument();
    names = ["최별"];
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("row", { name: /최별/ })).toBeInTheDocument();
    names = ["최별", "최별하"];
    await user.clear(box);
    await screen.findByText("김하늘");
    await user.type(box, "최별");
    expect(await screen.findByRole("row", { name: /최별하/ })).toBeInTheDocument();
  });

  it("찾기 칸에서 ↓로 표에 들어가 Enter로 열고, Esc로 닫으면 그 줄로 돌아온다", async () => {
    const user = userEvent.setup();
    routes(both);
    const { router } = renderApp("/customers");
    await screen.findByText("김하늘");
    screen.getByRole("searchbox", { name: "고객 찾기" }).focus();
    await user.keyboard("{ArrowDown}{Enter}");
    const p = await panel();
    expect(router.state.location.pathname).toBe("/customers/7");
    await waitFor(() => expect(within(p).getByLabelText("이름")).toHaveFocus());
    expect(within(p).getByText("최근 방문 2026. 12. 2.")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await noPanel();
    expect(router.state.location.pathname).toBe("/customers");
    await waitFor(() => expect(screen.getByText("김하늘").closest("tr")).toHaveFocus());
  });

  it("판이 열린 채 표에서 ↑↓로 옮기면 판도 그 고객으로 바뀌고 초점은 표에 남는다. 뒤로 가면 닫힌다", async () => {
    const user = userEvent.setup();
    routes(both);
    const { router } = renderApp("/customers");
    await user.click(await screen.findByText("김하늘"));
    const p = await panel();
    await waitFor(() => expect(within(p).getByLabelText("이름")).toHaveValue("김하늘"));
    const row = screen.getByText("김하늘").closest("tr")!;
    row.focus();
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(within(p).getByLabelText("이름")).toHaveValue("이바다"));
    expect(router.state.location.pathname).toBe("/customers/8");
    expect(screen.getByText("이바다").closest("tr")).toHaveFocus();
    expect(screen.getByText("이바다").closest("tr")).toHaveAttribute("aria-selected", "true");
    // Enter는 이미 열린 판의 첫 칸으로
    await user.keyboard("{Enter}");
    expect(within(p).getByLabelText("이름")).toHaveFocus();
    await router.navigate(-1);
    await noPanel();
    expect(router.state.location.pathname).toBe("/customers");
  });

  it("고친 채로 다른 고객을 고르거나 뒤로 가면 먼저 묻는다. 버리면 가던 곳으로", async () => {
    const user = userEvent.setup();
    routes(both);
    const { router } = renderApp("/customers");
    await user.click(await screen.findByText("김하늘"));
    const p = await panel();
    await user.type(await within(p).findByLabelText("비고"), " 추가");
    await user.click(screen.getByText("이바다"));
    const ask = await within(p).findByRole("group", { name: "고친 내용을 버릴까요?" });
    expect(within(ask).getByText("비고를 고쳤어요. 저장하지 않으면 사라져요.")).toBeInTheDocument();
    expect(within(ask).getByRole("button", { name: "계속 고치기" })).toHaveFocus();
    // Esc는 계속 고치기
    await user.keyboard("{Escape}");
    await waitFor(() => expect(within(p).getByLabelText("비고")).toHaveFocus());
    expect(within(p).getByLabelText("비고")).toHaveValue("휠체어 추가");
    expect(router.state.location.pathname).toBe("/customers/7");

    void router.navigate(-1);
    await within(p).findByRole("group", { name: "고친 내용을 버릴까요?" });
    expect(router.state.location.pathname).toBe("/customers/7");
    await user.click(within(p).getByRole("button", { name: "계속 고치기" }));

    await user.click(screen.getByText("이바다"));
    await user.click(await within(p).findByRole("button", { name: "버리고 그 고객 열기" }));
    await waitFor(() => expect(within(p).getByLabelText("이름")).toHaveValue("이바다"));
    expect(router.state.location.pathname).toBe("/customers/8");
  });

  it("열 폭은 글 길이로 정하지 않는다. 판이 열려도 남는 앞의 칸들은 폭이 그대로다", async () => {
    const user = userEvent.setup();
    routes({ "GET /api/customers/7": () => ({ body: { customer: detail() } }) });
    renderApp("/customers");
    const table = await screen.findByRole("table", { name: "고객 목록" });
    await within(table).findByText("김하늘");
    const widths = () => Object.fromEntries(within(table).getAllByRole("columnheader").map((th) => [th.textContent!.replace(/[▲▼]/g, ""), th.className.split(" ").filter((c) => /^(min-\[\d+px\]:)?w-/.test(c))]));
    expect(table).toHaveClass("table-fixed");
    const wide = widths();
    // 남는 자리는 비고 하나가 갖는다.
    expect(Object.keys(wide).filter((k) => wide[k]!.length === 0)).toEqual(["비고"]);
    await user.click(within(table).getByText("김하늘"));
    await panel();
    const narrow = widths();
    for (const k of ["이름", "생년월일", "상태", "행정구역"]) expect(narrow[k]).toEqual(wide[k]);
    expect(Object.keys(narrow).filter((k) => narrow[k]!.length === 0)).toEqual(["최근 방문"]);
  });

  it("이용자분류는 책임자에게만 이용자구분 옆에, 주소는 모두에게 행정구역 옆에 보이고, 올리면 다 보인다. 정렬은 하지 않는다", async () => {
    const long = "가상로 123번길 45-6, 가상아파트 101동 1001호";
    const heads = async () => {
      const table = await screen.findByRole("table", { name: "고객 목록" });
      expect(await within(table).findByTitle(long)).toHaveTextContent(long);
      expect(within(within(table).getByRole("columnheader", { name: "주소" })).queryByRole("button")).not.toBeInTheDocument();
      return within(table)
        .getAllByRole("columnheader")
        .map((th) => th.textContent!.replace(/[▲▼]/g, ""));
    };
    routes({ [`GET ${LIST}`]: () => ({ body: page([cust({ address: long, category: "청장년1인가구" })]) }) });
    const { unmount } = renderApp("/customers");
    expect(await heads()).toEqual(["이름", "생년월일", "상태", "행정구역", "주소", "전화번호", "이용자구분", "이용자분류", "비고", "최근 방문"]);
    expect(screen.getByTitle("청장년1인가구")).toBeInTheDocument();
    unmount();

    vi.unstubAllGlobals();
    routes({ [`GET ${STAFF_LIST}`]: () => ({ body: page([staffRow({ address: long })]) }) }, staffMe());
    renderApp("/customers");
    expect(await heads()).toEqual(["이름", "생년월일", "행정구역", "주소", "전화번호", "비고", "최근 방문"]);
  });

  // 창 폭에서 옆 줄(열림 232, 1200보다 좁으면 84), 본문 여백 44, 표 끝의 빈자리 8을 뺀 것이 열의 자리다.
  it.each([
    // 글자 크기 '크게'인 FHD는 1707px 창과 같은 배치다.
    ["책임자", 1920, ["주소", "이용자분류", "비고"], 150],
    ["책임자", 1900, ["주소", "이용자분류", "비고"], 150],
    ["책임자", 1800, ["주소", "이용자분류", "비고"], 110],
    ["책임자", 1707, ["주소", "이용자분류", "비고"], 110],
    ["책임자", 1536, ["이용자분류", "비고"], 110],
    ["책임자", 1440, ["비고"], 110],
    ["책임자", 1280, [], 0],
    ["책임자", 960, [], 0],
    ["담당자", 1920, ["주소", "비고"], 300],
    ["담당자", 1440, ["주소", "비고"], 200],
    ["담당자", 1280, ["주소", "비고"], 110],
    ["담당자", 1200, ["비고"], 110],
    ["담당자", 960, [], 0],
  ] as const)("%s의 %ipx 창: 좁아지면 주소, 이용자분류, 비고 순으로 감추고 비고 자리는 남는다", async (who, win, shown, least) => {
    routes({}, who === "담당자" ? staffMe() : me());
    renderApp("/customers");
    const table = await screen.findByRole("table", { name: "고객 목록" });
    await within(table).findByText("김하늘");
    const cols = within(table)
      .getAllByRole("columnheader")
      .map((th) => {
        let width = 0;
        let from = -1;
        let hidden = false;
        for (const c of th.className.split(" ")) {
          const m = /^(?:(min|max)-\[(\d+)px\]:)?(?:w-\[(\d+)px\]|(hidden))$/.exec(c);
          if (!m) continue;
          const at = Number(m[2] ?? 0);
          if (m[1] === "max" ? win > at : win < at) continue;
          if (m[4]) hidden = true;
          else if (at >= from) [width, from] = [Number(m[3]), at];
        }
        return { name: th.textContent!.replace(/[▲▼]/g, ""), width, hidden };
      })
      .filter((c) => !c.hidden);
    expect(cols.map((c) => c.name).filter((n) => ["주소", "이용자분류", "비고"].includes(n))).toEqual(shown);
    // 폭을 적지 않은 열 하나만 남는 자리를 갖는다.
    const rest = cols.filter((c) => c.width === 0);
    expect(rest.map((c) => c.name)).toEqual([shown.length ? "비고" : "최근 방문"]);
    const left = win - (win < 1200 ? 84 : 232) - 44 - 8 - cols.reduce((n, c) => n + c.width, 0);
    // 「최근 방문」은 가장 좁아도 날짜가 다 보인다.
    expect(left).toBeGreaterThanOrEqual(shown.length ? least : 124);
  });

  it("담당자의 안내 띠는 판이 열려도 그대로 있어 목록이 위아래로 움직이지 않는다", async () => {
    const user = userEvent.setup();
    routes({ "GET /api/customers/7": () => ({ body: { customer: detail() } }) }, staffMe());
    renderApp("/customers");
    await user.click(await screen.findByText("김하늘"));
    await panel();
    expect(screen.getByText(/^지원 중인 고객만 보여요/)).toBeInTheDocument();
  });

  it("판을 연 채 찾는 조건을 바꿔도 판은 그대로고, 닫으면 바꾼 조건의 목록이다", async () => {
    const user = userEvent.setup();
    routes({ ...both, [`GET ${STAFF_LIST}`]: twoRows });
    const { router } = renderApp("/customers");
    await user.click(await screen.findByText("김하늘"));
    const p = await panel();
    await user.type(await within(p).findByLabelText("비고"), " 추가");
    await user.click(screen.getByRole("radio", { name: "전체" }));
    await waitFor(() => expect(router.state.location.search).toBe("?status=all"));
    expect(within(p).getByLabelText("비고")).toHaveValue("휠체어 추가");
    await user.click(within(p).getByRole("button", { name: "닫기" }));
    await user.click(await within(p).findByRole("button", { name: "버리고 닫기" }));
    await noPanel();
    expect(router.state.location.pathname + router.state.location.search).toBe("/customers?status=all");
  });

  it("주소로 바로 열 수 있고, 없는 고객과 이상한 주소도 알려 준다", async () => {
    const user = userEvent.setup();
    routes({ ...both, "GET /api/customers/99": () => ({ status: 404, body: { error: "CUSTOMER_NOT_FOUND", message: "고객을 찾지 못했어요." } }) });
    const { router } = renderApp("/customers/8");
    await waitFor(async () => expect(within(await panel()).getByLabelText("이름")).toHaveValue("이바다"));
    await user.keyboard("{Escape}");
    await noPanel();
    expect(router.state.location.pathname).toBe("/customers");
    await router.navigate("/customers/99");
    expect(await screen.findByText("이미 지워졌거나 볼 수 없는 고객이에요.")).toBeInTheDocument();
    await router.navigate("/customers/abc");
    await waitFor(() => expect(router.state.location.pathname).toBe("/customers"));
  });
});

describe("저장한 뒤의 목록과 다른 화면", () => {
  /** 7번을 고치면 목록에서 빠지게(중단으로 바꿈) 둔 길. */
  const dropping = (left: CustomerView[], extra: Parameters<typeof mockFetch>[0] = {}) => {
    let saved = false;
    return routes({
      [`GET ${LIST}`]: () => ({ body: page(saved ? left : [cust(), ...left]) }),
      "GET /api/customers/7": () => ({ body: { customer: detail() } }),
      "PATCH /api/customers/7": () => {
        saved = true;
        return { body: { customer: { id: 7 } } };
      },
      ...extra,
    });
  };
  async function stop(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByText("김하늘"));
    const p = await panel();
    await user.click(within(await within(p).findByRole("radiogroup", { name: "상태" })).getByRole("radio", { name: "중단" }));
    await user.click(within(p).getByRole("button", { name: "저장" }));
    await noPanel();
  }

  it("저장한 줄이 거르기에서 빠지면 초점은 그 자리에 온 줄로 간다", async () => {
    const user = userEvent.setup();
    dropping([cust({ id: 8, name: "이바다" }), cust({ id: 9, name: "최별" })]);
    renderApp("/customers");
    await stop(user);
    await waitFor(() => expect(screen.queryByText("김하늘")).not.toBeInTheDocument());
    expect(screen.getByText("이바다").closest("tr")).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByText("최별").closest("tr")).toHaveFocus();
  });

  it("저장한 줄이 빠져 목록이 비면 초점은 찾기 칸으로 간다", async () => {
    const user = userEvent.setup();
    dropping([]);
    renderApp("/customers");
    await stop(user);
    expect(await screen.findByText("아직 고객이 없어요")).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "고객 찾기" })).toHaveFocus();
  });

  it("전체 찾기에서 고쳐 저장하면 뒤에 열린 그 고객의 판과 창구의 정보도 새로 받는다", async () => {
    const user = userEvent.setup();
    let now = detail();
    const { calls } = routes({
      "GET /api/customers/7": () => ({ body: { customer: now } }),
      [`GET /api/customers?q=${encodeURIComponent("김하")}`]: () => ({ body: page([cust()]) }),
      [`GET /api/products/search?q=${encodeURIComponent("김하")}`]: () => ({ body: { products: [] } }),
      "PATCH /api/customers/7": () => {
        now = detail({ note: "보행기", version: "v2" });
        return { body: { customer: { id: 7 } } };
      },
    });
    const { qc } = renderApp("/customers/7");
    const behind = await panel();
    await waitFor(() => expect(within(behind).getByLabelText("비고")).toHaveValue("휠체어"));
    const elsewhere = [
      ["customers", 7, "provision-status"],
      ["stats", "provision", 3],
    ];
    for (const key of elsewhere) qc.setQueryData(key, {});
    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByRole("combobox", { name: "고객 · 상품 · 화면 찾기" }), "김하");
    await screen.findByRole("option", { name: /김하늘/ });
    await user.keyboard("{Enter}");
    const over = await screen.findByRole("dialog", { name: "고객 정보" });
    const note = await within(over).findByLabelText("비고");
    await user.clear(note);
    await user.type(note, "보행기");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(within(behind).getByLabelText("비고")).toHaveValue("보행기"));
    expect(elsewhere.map((key) => qc.getQueryState(key)?.isInvalidated)).toEqual([true, true]);
    // 뒤의 판에서 이어서 고치면 새 판(version)으로 저장한다
    await user.type(within(behind).getByLabelText("비고"), "!");
    await user.click(within(behind).getByRole("button", { name: "저장" }));
    await noPanel();
    expect(calls.filter((c) => c.init?.method === "PATCH").map((c) => JSON.parse(String(c.init!.body)).version)).toEqual(["v1", "v2"]);
  });
});

describe("고친 채 떠나기", () => {
  const one = { "GET /api/customers/7": () => ({ body: { customer: detail() } }) };
  const unload = () => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };

  it("고친 것이 있으면 새로 고침·창 닫기도 브라우저가 묻는다", async () => {
    const user = userEvent.setup();
    routes(one);
    renderApp("/customers/7");
    const note = await screen.findByLabelText("비고");
    await waitFor(() => expect(note).toHaveValue("휠체어"));
    expect(unload()).toBe(false);
    await user.type(note, "!");
    expect(unload()).toBe(true);
    await user.type(note, "{Backspace}");
    expect(unload()).toBe(false);
  });

  it("버리는 단추는 어디로 가는지에 맞춰 적는다", async () => {
    const user = userEvent.setup();
    routes(one);
    renderApp("/customers/7");
    await user.type(await screen.findByLabelText("비고"), "!");
    const label = async (go: () => Promise<void>) => {
      await go();
      const ask = await screen.findByRole("group", { name: "고친 내용을 버릴까요?" });
      const text = within(ask).getAllByRole("button")[0]!.textContent;
      await user.click(within(ask).getByRole("button", { name: "계속 고치기" }));
      return text;
    };
    expect(await label(() => user.keyboard("{Escape}"))).toBe("버리고 닫기");
    expect(await label(() => user.click(screen.getByText("이바다")))).toBe("버리고 그 고객 열기");
    expect(await label(() => user.click(screen.getByRole("button", { name: "엑셀 올리기" })))).toBe("버리고 이동");
    expect(await label(() => user.click(screen.getByRole("link", { name: /상품/ })))).toBe("버리고 이동");
  });

  it("묻는 사이 고친 것을 되돌려 적으면 띠만 걷히고, 가던 고객으로 저절로 넘어가지 않는다", async () => {
    const user = userEvent.setup();
    routes(one);
    const { router } = renderApp("/customers/7");
    const note = await screen.findByLabelText("비고");
    await user.type(note, "!");
    await user.click(screen.getByText("이바다"));
    await screen.findByRole("group", { name: "고친 내용을 버릴까요?" });
    await user.type(note, "{Backspace}");
    await waitFor(() => expect(screen.queryByRole("group", { name: "고친 내용을 버릴까요?" })).not.toBeInTheDocument());
    expect(router.state.location.pathname).toBe("/customers/7");
    expect(note).toHaveFocus();
    // 다시 고치면 또 묻는다
    await user.type(note, "?");
    await user.click(screen.getByText("이바다"));
    expect(await screen.findByRole("group", { name: "고친 내용을 버릴까요?" })).toBeInTheDocument();
  });

  it("띠가 뜬 채 다른 곳을 또 누르면 단추의 글이 바뀌고, 초점은 다시 「계속 고치기」로 온다", async () => {
    const user = userEvent.setup();
    routes(one);
    renderApp("/customers/7");
    await user.type(await screen.findByLabelText("비고"), "!");
    await user.click(screen.getByText("이바다"));
    const ask = await screen.findByRole("group", { name: "고친 내용을 버릴까요?" });
    expect(within(ask).getByRole("button", { name: "계속 고치기" })).toHaveFocus();
    await user.click(screen.getByRole("link", { name: /상품/ }));
    expect(await within(ask).findByRole("button", { name: "버리고 이동" })).toBeInTheDocument();
    expect(within(ask).getByRole("button", { name: "계속 고치기" })).toHaveFocus();
  });
});

describe("내보내기", () => {
  it("검색칸에 적자마자 내보내도 적은 검색어와 고른 상태로 내보낸다", async () => {
    const user = userEvent.setup();
    URL.createObjectURL = vi.fn(() => "blob:test");
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const { calls } = routes({
      [`GET /api/customers/export?q=${encodeURIComponent("김하")}&status=${encodeURIComponent("지원")}`]: () => ({ body: { customers: [cust()] } }),
    });
    const { router } = renderApp("/customers");
    await screen.findByText("김하늘");
    await user.type(screen.getByRole("searchbox", { name: "고객 찾기" }), "김하");
    await user.click(screen.getByRole("button", { name: "내보내기" }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(calls.filter((c) => c.url.startsWith("/api/customers/export")).map((c) => decodeURIComponent(c.url))).toEqual(["/api/customers/export?q=김하&status=지원"]);
    // 목록도 같은 검색어로 맞춘다
    expect(decodeURIComponent(router.state.location.search)).toBe("?q=김하");
  });
});

describe("고객 추가·고치기", () => {
  it("생년월일을 확인하고, 책임자는 바로 추가한다", async () => {
    glow = stubGlow();
    const user = userEvent.setup();
    const { calls } = routes({
      "POST /api/customers": () => ({ status: 201, body: { customer: { id: 9 } } }),
      [`GET ${LIST}&first=9`]: () => ({ body: page([cust({ id: 9, name: "박구름" }), cust()]) }),
    });
    const { router } = renderApp("/customers");
    await screen.findByText("김하늘");
    await user.click(screen.getByRole("button", { name: "고객 추가" }));
    const dialog = await panel("고객 추가");
    await user.type(within(dialog).getByLabelText("이름"), "박구름");
    await user.type(within(dialog).getByLabelText(/생년월일/), "480312");
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    expect(await within(dialog).findByText(/네 자리 연도/)).toBeInTheDocument();
    expect(calls.some((c) => c.init?.method === "POST")).toBe(false);

    await user.clear(within(dialog).getByLabelText(/생년월일/));
    await user.type(within(dialog).getByLabelText(/생년월일/), "19480312");
    await user.type(within(dialog).getByLabelText("전화번호"), "010-0000-0002");
    await user.click(within(dialog).getByRole("radio", { name: "여" }));
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    await toastShown("고객을 추가했어요.");
    const post = calls.find((c) => c.init?.method === "POST")!;
    expect(JSON.parse(String(post.init!.body))).toEqual({
      customer: {
        name: "박구름",
        birth: "1948-03-12",
        gender: "여",
        status: "지원",
        region1: "",
        address: "",
        phonePrimary: "01000000002",
        phoneSecondary: null,
        userType: "",
        category: "",
        note: "",
      },
      allowDuplicate: false,
    });
    // 판은 닫히고, 추가한 고객이 목록 맨 위에 초록으로 보인다. 지원 고객이면 거르기는 지원 그대로
    await noPanel();
    expect(router.state.location.pathname + router.state.location.search).toBe("/customers");
    await waitFor(() => expect(glow!.ids()).toEqual(["9"]));
    expect(document.querySelector("tr[data-row]")).toHaveAttribute("data-row", "9");
  });

  it("이름·생년월일이 같으면 묻고, 다른 분이면 그대로 저장한다", async () => {
    const user = userEvent.setup();
    let n = 0;
    const { calls } = routes({
      "POST /api/customers": () =>
        ++n === 1
          ? { status: 409, body: { error: "DUPLICATE", message: "같은 고객이 있어요.", details: { customerIds: [7] } } }
          : { status: 201, body: { customer: { id: 9 } } },
    });
    renderApp("/customers");
    await screen.findByText("김하늘");
    await user.click(screen.getByRole("button", { name: "고객 추가" }));
    const dialog = await panel("고객 추가");
    await user.type(within(dialog).getByLabelText("이름"), "김하늘");
    await user.type(within(dialog).getByLabelText(/생년월일/), "1948-03-12");
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    expect(await within(dialog).findByText("이름과 생년월일이 같은 고객이 이미 있어요")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "다른 분이라 그대로 저장" }));
    await toastShown("고객을 추가했어요.");
    const posts = calls.filter((c) => c.init?.method === "POST").map((c) => JSON.parse(String(c.init!.body)).allowDuplicate);
    expect(posts).toEqual([false, true]);
  });

  it("중복 안내 뒤 값을 고치면 안내를 지우고, 다시 저장할 때 고친 값으로 확인한다", async () => {
    const user = userEvent.setup();
    let n = 0;
    const { calls } = routes({
      "POST /api/customers": () =>
        ++n <= 2
          ? { status: 409, body: { error: "DUPLICATE", message: "같은 고객이 있어요.", details: { customerIds: [7] } } }
          : { status: 201, body: { customer: { id: 9 } } },
    });
    renderApp("/customers");
    await screen.findByText("김하늘");
    await user.click(screen.getByRole("button", { name: "고객 추가" }));
    const dialog = await panel("고객 추가");
    await user.type(within(dialog).getByLabelText("이름"), "김하늘");
    await user.type(within(dialog).getByLabelText(/생년월일/), "1948-03-12");
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    expect(await within(dialog).findByText("이름과 생년월일이 같은 고객이 이미 있어요")).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("전화번호"), "010-0000-0004");
    expect(within(dialog).queryByRole("button", { name: "다른 분이라 그대로 저장" })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    await user.click(await within(dialog).findByRole("button", { name: "다른 분이라 그대로 저장" }));
    await toastShown("고객을 추가했어요.");
    const posts = calls.filter((c) => c.init?.method === "POST").map((c) => JSON.parse(String(c.init!.body)));
    expect(posts.map((p) => [p.customer.phonePrimary, p.allowDuplicate])).toEqual([
      [null, false],
      ["01000000004", false],
      ["01000000004", true],
    ]);
  });

  it("저장하는 동안은 입력을 받지 않아, 늦게 온 중복 안내가 보이는 값과 어긋나지 않는다", async () => {
    const user = userEvent.setup();
    let answer = (_: { status: number; body: unknown }) => {};
    let n = 0;
    const { calls } = routes({
      "POST /api/customers": () =>
        ++n === 1
          ? new Promise((res) => (answer = res))
          : { status: 201, body: { customer: { id: 9 } } },
    });
    renderApp("/customers");
    await screen.findByText("김하늘");
    await user.click(screen.getByRole("button", { name: "고객 추가" }));
    const dialog = await panel("고객 추가");
    await user.type(within(dialog).getByLabelText("이름"), "김하늘");
    await user.type(within(dialog).getByLabelText(/생년월일/), "1948-03-12");
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    await waitFor(() => expect(n).toBe(1));
    // 답을 기다리는 동안 고친 것은 들어가지 않는다
    await user.type(within(dialog).getByLabelText("전화번호"), "010-0000-0004");
    expect(within(dialog).getByLabelText("전화번호")).toHaveValue("");
    answer({ status: 409, body: { error: "DUPLICATE", message: "같은 고객이 있어요.", details: { customerIds: [7] } } });
    await user.click(await within(dialog).findByRole("button", { name: "다른 분이라 그대로 저장" }));
    await toastShown("고객을 추가했어요.");
    const posts = calls.filter((c) => c.init?.method === "POST").map((c) => JSON.parse(String(c.init!.body)));
    expect(posts.map((p) => p.customer.phonePrimary)).toEqual([null, null]);
  });

  it("담당자도 모든 칸을 보고, 다른 칸을 고치면 승인 요청. 그사이 바뀌었으면 새로 불러오게 한다", async () => {
    const user = userEvent.setup();
    let version = "v1";
    let n = 0;
    const { calls } = routes(
      {
        "GET /api/customers/7": () => ({ body: { customer: detail({ version }) } }),
        "PATCH /api/customers/7": () => {
          if (++n === 1) {
            version = "v2";
            return { status: 409, body: { error: "STALE", message: "먼저 고쳤어요." } };
          }
          return { status: 202, body: { approval: { id: 3 }, noteSaved: false } };
        },
      },
      staffMe(),
    );
    renderApp("/customers");
    await user.click(await screen.findByText("김하늘"));
    const p = await panel();
    expect(await within(p).findByLabelText("이용자구분")).toHaveValue("차상위계층");
    expect(within(p).getByRole("button", { name: "저장" })).toBeInTheDocument();
    await user.click(within(within(p).getByRole("radiogroup", { name: "상태" })).getByRole("radio", { name: "중단" }));
    await user.click(within(p).getByRole("button", { name: "승인 요청" }));
    expect(await within(p).findByText(/다른 자리에서 이 고객을 먼저 고쳤어요/)).toBeInTheDocument();
    expect(within(p).getByRole("button", { name: "승인 요청" })).toBeDisabled();
    const reload = within(p).getByRole("button", { name: "새 정보 불러오기" });
    expect(reload).toHaveFocus();
    await user.click(reload);
    await waitFor(() => expect(within(within(p).getByRole("radiogroup", { name: "상태" })).getByRole("radio", { name: "지원" })).toBeChecked());
    await waitFor(() => expect(within(p).getByLabelText("이름")).toHaveFocus());
    await user.click(within(within(p).getByRole("radiogroup", { name: "상태" })).getByRole("radio", { name: "중단" }));
    await user.click(within(p).getByRole("button", { name: "승인 요청" }));
    await toastShown("승인 요청을 보냈어요. 책임자가 승인하면 반영돼요.");
    // 요청을 보내면 판이 닫힌다
    await noPanel();
    const patches = calls.filter((c) => c.init?.method === "PATCH").map((c) => JSON.parse(String(c.init!.body)));
    expect(patches.map((x) => [x.version, x.customer.status, x.customer.userType])).toEqual([
      ["v1", "중단", "차상위계층"],
      ["v2", "중단", "차상위계층"],
    ]);
  });

  it("담당자가 비고만 고치면 바로 저장하고, 함께 고치면 무엇이 어떻게 될지 칸마다 알린다", async () => {
    const user = userEvent.setup();
    let saved = detail();
    routes(
      {
        "GET /api/customers/7": () => ({ body: { customer: saved } }),
        "PATCH /api/customers/7": (init) => {
          const { customer } = JSON.parse(String(init!.body)) as { customer: CustomerDetail };
          const onlyNote = customer.region1 === saved.region1 && customer.phoneSecondary === saved.phoneSecondary;
          saved = { ...saved, note: customer.note, version: `${saved.version}+` };
          return onlyNote ? { body: { customer: { id: 7 }, noteSaved: true } } : { status: 202, body: { approval: { id: 3 }, noteSaved: true } };
        },
      },
      staffMe(),
    );
    renderApp("/customers");
    await user.click(await screen.findByText("김하늘"));
    let p = await panel();
    const note = await within(p).findByLabelText("비고");
    await user.type(note, " 추가");
    expect(within(p).getByText("바로 저장")).toBeInTheDocument();
    expect(note).toHaveAccessibleDescription("바로 저장");
    // Ctrl+Enter로 저장하면 판이 닫히고 초점은 그 줄로. Enter로 다시 열면 저장한 값이다
    await user.keyboard("{Control>}{Enter}{/Control}");
    await toastShown("비고를 저장했어요.");
    await noPanel();
    await waitFor(() => expect(screen.getByRole("row", { name: /김하늘/ })).toHaveFocus());
    await user.keyboard("{Enter}");
    p = await panel();
    expect(await within(p).findByLabelText("비고")).toHaveValue("휠체어 추가");

    await user.type(within(p).getByLabelText("비고"), "!");
    await user.click(within(p).getByRole("button", { name: "전화번호 추가" }));
    await waitFor(() => expect(within(p).getByLabelText("보조 전화번호")).toHaveFocus());
    await user.type(within(p).getByLabelText("보조 전화번호"), "010-0000-0005");
    expect(within(p).getByLabelText("비고")).toHaveAccessibleDescription("바로 저장");
    expect(within(p).getByLabelText("보조 전화번호")).toHaveAccessibleDescription("승인 요청");
    // 승인하면 반영된다는 말은 목록 위 안내에만 있다(#108)
    expect(screen.getByText(/^지원 중인 고객만 보여요\. .*책임자가 승인하면 반영돼요\.$/)).toBeInTheDocument();
    expect(p).not.toHaveTextContent("승인하면 반영돼요");
    await user.click(within(p).getByRole("button", { name: "저장하고 승인 요청" }));
    await toastShown("비고를 저장했어요. 보조 전화번호는 승인 요청을 보냈어요.");
    await noPanel();
    expect(saved.note).toBe("휠체어 추가!");
  });

  it("담당자의 추가는 비고까지 모두 승인 요청이고, 보내면 판을 닫는다", async () => {
    const user = userEvent.setup();
    const { calls } = routes({ "POST /api/customers": () => ({ status: 202, body: { approval: { id: 3 } } }) }, staffMe());
    renderApp("/customers");
    await screen.findByText("김하늘");
    await user.click(screen.getByRole("button", { name: "고객 추가" }));
    const p = await panel("고객 추가");
    expect(within(p).getByText("이름과 생년월일만 꼭 적어요.")).toBeInTheDocument();
    expect(p).not.toHaveTextContent("승인하면 반영돼요");
    expect(within(p).getByRole("button", { name: "승인 요청" })).toBeInTheDocument();
    await waitFor(() => expect(within(p).getByLabelText("이름")).toHaveFocus());
    // Enter는 다음 칸으로만
    await user.keyboard("박구름{Enter}1950.7.1");
    await user.type(within(p).getByLabelText("이용자분류"), "독거어르신");
    await user.type(within(p).getByLabelText("비고"), "오전만");
    expect(within(p).queryByText("바로 저장")).not.toBeInTheDocument();
    await user.keyboard("{Control>}{Enter}{/Control}");
    await noPanel();
    await waitFor(() => expect(screen.getByRole("button", { name: "고객 추가" })).toHaveFocus());
    expect(JSON.parse(String(calls.find((c) => c.init?.method === "POST")!.init!.body)).customer).toMatchObject({
      name: "박구름",
      birth: "1950-07-01",
      status: "지원",
      category: "독거어르신",
      note: "오전만",
    });
  });

  it("같은 고객이 있으면 그 고객을 보여 주고, Enter로 그 고객을 연다", async () => {
    const user = userEvent.setup();
    routes({
      "POST /api/customers": () => ({ status: 409, body: { error: "DUPLICATE", message: "같은 고객이 있어요.", details: { customerIds: [7] } } }),
      "GET /api/customers/7": () => ({ body: { customer: detail() } }),
    });
    const { router } = renderApp("/customers");
    await screen.findByText("김하늘");
    await user.click(screen.getByRole("button", { name: "고객 추가" }));
    const p = await panel("고객 추가");
    await user.type(within(p).getByLabelText("이름"), "김하늘");
    await user.type(within(p).getByLabelText("생년월일"), "19480312");
    await user.click(within(p).getByRole("button", { name: "추가" }));
    expect(await within(p).findByText("김하늘 · 1948. 3. 12. · 가나동 · 최근 방문 2026. 12. 2.")).toBeInTheDocument();
    expect(within(p).getByRole("button", { name: "있는 고객 열기" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(async () => expect(within(await panel()).getByLabelText("비고")).toHaveValue("휠체어"));
    expect(router.state.location.pathname).toBe("/customers/7");
  });

  it("바뀐 게 없으면 저장하지 않고 알려만 준다", async () => {
    const user = userEvent.setup();
    const { calls } = routes({ "GET /api/customers/7": () => ({ body: { customer: detail() } }) });
    renderApp("/customers");
    await user.click(await screen.findByText("김하늘"));
    const p = await panel();
    // 구분 글자·앞뒤 빈칸만 다른 것은 바뀐 것이 아니다
    await user.type(await within(p).findByLabelText("비고"), " ");
    await user.click(within(p).getByRole("button", { name: "저장" }));
    await toastShown("바뀐 내용이 없어요.");
    expect(calls.some((c) => c.init?.method === "PATCH")).toBe(false);
  });

  it("창을 연 동안 고객 정보를 다시 받아 와도 고친 내용을 덮지 않고, 불러온 판으로 저장한다", async () => {
    const user = userEvent.setup();
    let version = "v1";
    const { calls } = routes({
      "GET /api/customers/7": () => ({ body: { customer: detail({ version, region1: version === "v1" ? "가나동" : "남의동" }) } }),
      "PATCH /api/customers/7": () => ({ status: 409, body: { error: "STALE", message: "먼저 고쳤어요." } }),
    });
    const { qc } = renderApp("/customers");
    await user.click(await screen.findByText("김하늘"));
    const dialog = await panel();
    const note = await within(dialog).findByLabelText("비고");
    await user.type(note, " 추가");
    version = "v2";
    await qc.refetchQueries({ queryKey: ["customers"] });
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/customers/7").length).toBeGreaterThan(1));
    expect(within(dialog).getByLabelText("비고")).toHaveValue("휠체어 추가");
    expect(within(dialog).getByLabelText("행정구역")).toHaveValue("가나동");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(await within(dialog).findByText(/다른 자리에서 이 고객을 먼저 고쳤어요/)).toBeInTheDocument();
    const patch = JSON.parse(String(calls.find((c) => c.init?.method === "PATCH")!.init!.body));
    expect(patch.version).toBe("v1");
  });

  it("다시 열면 남아 있던 옛 정보가 아니라 새로 받은 정보로 채운다", async () => {
    const user = userEvent.setup();
    let version = "v1";
    let release = () => {};
    const { calls } = routes({
      "GET /api/customers/7": async () => {
        if (version === "v2") await new Promise<void>((res) => (release = res));
        return { body: { customer: detail({ version, region1: version === "v1" ? "가나동" : "남의동" }) } };
      },
      "PATCH /api/customers/7": () => ({ body: { customer: detail({ version: "v3" }) } }),
    });
    renderApp("/customers");
    await user.click(await screen.findByText("김하늘"));
    let dialog = await panel();
    await within(dialog).findByLabelText("행정구역");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await noPanel();
    // 그사이 다른 자리에서 고쳤고, 다시 받아 오는 데 시간이 걸린다
    version = "v2";
    await user.click(within(screen.getByRole("table")).getByText("김하늘"));
    dialog = await panel();
    expect(within(dialog).getByText("불러오는 중…")).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("행정구역")).not.toBeInTheDocument();
    release();
    expect(await within(dialog).findByLabelText("행정구역")).toHaveValue("남의동");
    await user.type(within(dialog).getByLabelText("비고"), " 추가");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await toastShown("고객 정보를 저장했어요.");
    const patch = JSON.parse(String(calls.find((c) => c.init?.method === "PATCH")!.init!.body));
    expect(patch.version).toBe("v2");
  });

  it("다시 열 때 받아 오기가 실패하면 옛 정보로 채우지 않고, 다시 받은 정보로 저장한다", async () => {
    const user = userEvent.setup();
    let version = "v1";
    let fail = false;
    const { calls } = routes({
      "GET /api/customers/7": () =>
        fail
          ? { status: 500, body: { error: "INTERNAL", message: "잠시 뒤 다시 시도하세요." } }
          : { body: { customer: detail({ version, region1: version === "v1" ? "가나동" : "남의동" }) } },
      "PATCH /api/customers/7": () => ({ body: { customer: detail({ version: "v3" }) } }),
    });
    renderApp("/customers");
    await user.click(await screen.findByText("김하늘"));
    let dialog = await panel();
    await within(dialog).findByLabelText("행정구역");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await noPanel();
    version = "v2";
    fail = true;
    await user.click(within(screen.getByRole("table")).getByText("김하늘"));
    dialog = await panel();
    expect(await within(dialog).findByText("고객 정보를 불러오지 못했어요")).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("행정구역")).not.toBeInTheDocument();
    fail = false;
    await user.click(within(dialog).getByRole("button", { name: "다시 불러오기" }));
    expect(await within(dialog).findByLabelText("행정구역")).toHaveValue("남의동");
    await user.type(within(dialog).getByLabelText("비고"), " 추가");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await toastShown("고객 정보를 저장했어요.");
    const patch = calls.find((c) => c.init?.method === "PATCH")!;
    expect(JSON.parse(String(patch.init!.body)).version).toBe("v2");
  });

  it("생년월일이 없는 옛 고객도 열고, 주민번호는 적지 못하게 한다", async () => {
    const user = userEvent.setup();
    routes({ "GET /api/customers/7": () => ({ body: { customer: detail({ birth: null }) } }) });
    renderApp("/customers");
    await user.click(await screen.findByText("김하늘"));
    const dialog = await panel();
    await user.clear(await within(dialog).findByLabelText("비고"));
    await user.type(within(dialog).getByLabelText("비고"), "480312-2000000");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(await within(dialog).findByText("주민등록번호는 적지 않아요.")).toBeInTheDocument();
    // 처음부터 비어 있던 생년월일은 비운 채 두어도 된다
    expect(within(dialog).queryByText("생년월일을 적어 주세요.")).not.toBeInTheDocument();
  });

  it("담당자는 생년월일이 없는 옛 고객의 비고도 바로 저장한다. 있던 생년월일은 비우지 못한다", async () => {
    const user = userEvent.setup();
    const { calls } = routes(
      {
        "GET /api/customers/7": () => ({ body: { customer: detail({ birth: null }) } }),
        "GET /api/customers/8": () => ({ body: { customer: detail({ id: 8, name: "이바다" }) } }),
        "PATCH /api/customers/7": () => ({ body: { customer: { id: 7 }, noteSaved: true } }),
      },
      staffMe(),
    );
    renderApp("/customers/7");
    await user.type(await screen.findByLabelText("비고"), " 추가");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await noPanel();
    const sent = JSON.parse(String(calls.find((c) => c.init?.method === "PATCH")!.init!.body));
    expect([sent.customer.birth, sent.customer.note, sent.fields]).toEqual([null, "휠체어 추가", ["note"]]);

    await user.click(screen.getByText("이바다"));
    const p = await panel();
    await user.clear(await within(p).findByLabelText("생년월일"));
    await user.click(within(p).getByRole("button", { name: "승인 요청" }));
    expect(await within(p).findByText("생년월일을 적어 주세요.")).toBeInTheDocument();
    expect(calls.filter((c) => c.init?.method === "PATCH")).toHaveLength(1);
  });

  it("고친 내용이 있으면 닫기 전에 묻는다", async () => {
    const user = userEvent.setup();
    routes({ "GET /api/customers/7": () => ({ body: { customer: detail() } }) });
    renderApp("/customers");
    await user.click(await screen.findByText("김하늘"));
    const dialog = await panel();
    await user.type(await within(dialog).findByLabelText("비고"), " 추가");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    const ask = await within(dialog).findByRole("group", { name: "고친 내용을 버릴까요?" });
    await user.click(within(ask).getByRole("button", { name: "계속 고치기" }));
    expect(within(dialog).getByLabelText("비고")).toHaveValue("휠체어 추가");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await user.click(await within(dialog).findByRole("button", { name: "버리고 닫기" }));
    await noPanel();
  });

  it("지울지 묻는 사이 다른 자리에서 고치면, 물었던 판으로 보내 서버가 막게 한다", async () => {
    const user = userEvent.setup();
    let now = detail();
    const { calls } = routes({
      "GET /api/customers/7": () => ({ body: { customer: now } }),
      "POST /api/customers/7/delete": () => ({ status: 409, body: { error: "STALE", message: "먼저 고쳤어요." } }),
    });
    renderApp("/customers/7");
    const dialog = await panel();
    await user.click(await within(dialog).findByRole("button", { name: "고객 지우기" }));
    const ask = await screen.findByRole("alertdialog", { name: "김하늘 고객을 지울까요?" });
    now = detail({ version: "v2", region1: "새동" });
    act(() => void window.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(within(dialog).getByLabelText("행정구역")).toHaveValue("새동"));
    await user.click(within(ask).getByRole("button", { name: "고객 지우기" }));
    expect(await within(ask).findByText("먼저 고쳤어요.")).toBeInTheDocument();
    expect(JSON.parse(String(calls.find((c) => c.url === "/api/customers/7/delete")!.init!.body))).toEqual({ version: "v1" });
  });

  it("다른 자리에서 먼저 고쳐 지우지 못했으면, 창을 닫은 뒤 새 정보를 불러와 다시 지울 수 있다", async () => {
    const user = userEvent.setup();
    let now = detail();
    const { calls } = routes({
      "GET /api/customers/7": () => ({ body: { customer: now } }),
      "POST /api/customers/7/delete": (init) =>
        JSON.parse(String(init!.body)).version === now.version ? { body: { deleted: 7 } } : { status: 409, body: { error: "STALE", message: "먼저 고쳤어요." } },
    });
    renderApp("/customers/7");
    const p = await panel();
    await waitFor(() => expect(within(p).getByLabelText("행정구역")).toHaveValue("가나동"));
    now = detail({ version: "v2", region1: "새동" });
    await user.click(within(p).getByRole("button", { name: "고객 지우기" }));
    let ask = await screen.findByRole("alertdialog");
    await user.click(within(ask).getByRole("button", { name: "고객 지우기" }));
    expect(await within(ask).findByText("먼저 고쳤어요.")).toBeInTheDocument();
    await user.click(within(ask).getByRole("button", { name: "취소" }));
    const reload = await within(p).findByRole("button", { name: "새 정보 불러오기" });
    await waitFor(() => expect(reload).toHaveFocus());
    expect(within(p).getByRole("button", { name: "고객 지우기" })).toBeDisabled();
    await user.click(reload);
    await waitFor(() => expect(within(p).getByLabelText("행정구역")).toHaveValue("새동"));
    await user.click(within(p).getByRole("button", { name: "고객 지우기" }));
    ask = await screen.findByRole("alertdialog");
    await user.click(within(ask).getByRole("button", { name: "고객 지우기" }));
    await noPanel();
    expect(calls.filter((c) => c.url === "/api/customers/7/delete").map((c) => JSON.parse(String(c.init!.body)).version)).toEqual(["v1", "v2"]);
  });

  it("책임자는 확인 뒤 지우고, 초점은 다음 줄로 간다", async () => {
    const user = userEvent.setup();
    const { calls } = routes({
      "GET /api/customers/7": () => ({ body: { customer: detail() } }),
      "POST /api/customers/7/delete": () => ({ body: { deleted: 7 } }),
    });
    renderApp("/customers");
    await user.click(await screen.findByText("김하늘"));
    const dialog = await panel();
    await user.click(await within(dialog).findByRole("button", { name: "고객 지우기" }));
    const ask = await screen.findByRole("alertdialog", { name: "김하늘 고객을 지울까요?" });
    expect(within(ask).getByRole("button", { name: "취소" })).toHaveFocus();
    await user.click(within(ask).getByRole("button", { name: "고객 지우기" }));
    expect(await screen.findByText("고객을 지웠어요.")).toBeInTheDocument();
    await noPanel();
    await waitFor(() => expect(screen.getByText("이바다").closest("tr")).toHaveFocus());
    expect(JSON.parse(String(calls.find((c) => c.url === "/api/customers/7/delete")!.init!.body))).toEqual({ version: "v1" });
  });

  it("지우면 판이 없어져도 묻던 창과 가림막은 그 자리에서 이어서 옅어진다", async () => {
    const user = userEvent.setup();
    routes({
      "GET /api/customers/7": () => ({ body: { customer: detail() } }),
      "POST /api/customers/7/delete": () => ({ body: { deleted: 7 } }),
    });
    const { played, restore } = stubAnimate();
    const css = stubDialogStyles();
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 200, 440, 200));
    try {
      renderApp("/customers");
      await user.click(await screen.findByText("김하늘"));
      await user.click(await within(await panel()).findByRole("button", { name: "고객 지우기" }));
      await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "고객 지우기" }));
      await noPanel();
      for (const name of [".overlay", ".dialog"]) {
        const left = await waitFor(() => document.querySelector(`${name}[data-leaving]`) ?? expect.fail(`${name} 없음`));
        const fade = played.find((p) => p.el === left)!;
        expect(fade.frames).toMatchObject([{ opacity: "0.75" }, { opacity: 0 }]);
        fade.finish();
      }
      expect(document.querySelector(".overlay, .dialog")).toBeNull();
    } finally {
      css.restore();
      restore();
    }
  });
});

describe("엑셀 올리기", () => {
  const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const listFile = () =>
    new File(
      [
        writeSheet({
          sheetName: "명단",
          header: ["성명", "주민번호", "행정동", "핸드폰"],
          rows: [
            ["박구름", "500701-2", "다라동", "010-0000-0002"],
            ["최별", "", "", ""],
          ],
        }) as BlobPart,
      ],
      "명단.xlsx",
      { type: XLSX },
    );
  const summary = (over: Partial<ImportPreview["summary"]> = {}) => ({ total: 2, new: 1, update: 0, same: 0, error: 1, stop: 0, digest: "d1", ...over });
  const newRow: ImportPreview["rows"][number] = {
    row: 2,
    action: "new",
    values: { name: "박구름", birth: "1950-07-01", gender: "여", status: "지원", region1: "다라동" },
    errors: [],
    warnings: [],
  };
  const errorRow: ImportPreview["rows"][number] = { row: 3, action: "error", values: {}, errors: ["생년월일을 읽지 못했어요(예: 1948-03-12)."], warnings: [] };
  const updateRow: ImportPreview["rows"][number] = {
    row: 4,
    action: "update",
    customerId: 7,
    values: { region1: "가나동", phonePrimary: "01000000009", note: "오전만" },
    before: { region1: "다라동", phonePrimary: "01000000001", note: "" },
    errors: [],
    warnings: [],
  };
  const pick = (user: ReturnType<typeof userEvent.setup>, file: File) => user.upload(screen.getByLabelText("엑셀 파일"), file);

  it("상태 처리와 파일을 고르면 미리 보고, 확인한 결과로 반영한 뒤 목록으로 돌아간다", async () => {
    const user = userEvent.setup();
    let release = () => {};
    const committed = new Promise<void>((res) => (release = res));
    const preview: ImportPreview = { summary: summary({ update: 1, total: 3 }), rows: [newRow, errorRow, updateRow], stop: [] };
    const { calls } = routes({
      "POST /api/customers/import/preview": () => ({ body: preview }),
      "POST /api/customers/import": async () => {
        await committed;
        return { body: { result: { created: 1, updated: 1, stopped: 0 } } };
      },
    });
    const { router } = renderApp("/customers");
    await screen.findByText("김하늘");
    await user.click(screen.getByRole("button", { name: "엑셀 올리기" }));
    expect(router.state.location.pathname).toBe("/customers/import");
    // 처음 커서는 상태 고르기에, ↓로 고른다
    expect(await screen.findByRole("radio", { name: /파일의 상태를 따르기/ })).toHaveFocus();
    await user.click(screen.getByRole("radio", { name: "모두 지원으로" }));
    await pick(user, listFile());

    // 오류가 있으면 오류 묶음이 먼저 열린다
    expect(await screen.findByRole("table", { name: "오류" })).toBeInTheDocument();
    expect(screen.getByText("생년월일을 읽지 못했어요(예: 1948-03-12).")).toBeInTheDocument();
    expect(screen.getByText(/3줄 · 모두 지원으로/)).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: /새 고객 1/ }));
    expect(screen.getByRole("table", { name: "새 고객" })).toHaveTextContent("성별 여 · 상태 지원 · 행정구역 다라동");
    await user.click(screen.getByRole("tab", { name: /고칠 고객 1/ }));
    expect(screen.getByRole("table", { name: "고칠 고객" })).toHaveTextContent("행정구역 다라동 → 가나동 · 전화번호 010-0000-0001 → 010-0000-0009 · 비고 새로 적음: 오전만");
    expect(screen.queryByRole("tab", { name: /중단될 고객/ })).not.toBeInTheDocument();

    const sent = JSON.parse(String(calls.find((c) => c.url === "/api/customers/import/preview")!.init!.body));
    expect(sent.mode).toBe("all-support");
    expect(sent.rows[0]).toMatchObject({ row: 2, name: "박구름", birth: "1950-07-01", gender: "여", mobile: "010-0000-0002" });
    expect(JSON.stringify(sent)).not.toContain("500701");

    await user.keyboard("{Control>}{Enter}{/Control}");
    // 반영 중에는 다른 파일을 고르거나 닫을 수 없고, 두 번 보내지 않는다
    expect(screen.getByRole("button", { name: "다른 파일 고르기" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "고객 목록" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "2명 반영하기" }));
    await user.keyboard("{Escape}");
    expect(router.state.location.pathname).toBe("/customers/import");
    release();
    await toastShown("새 고객 1명, 고친 고객 1명을 반영했어요.");
    await waitFor(() => expect(router.state.location.pathname).toBe("/customers"));
    const commits = calls.filter((c) => c.url === "/api/customers/import");
    expect(commits).toHaveLength(1);
    const body = JSON.parse(String(commits[0]!.init!.body));
    expect(body.expected).toEqual(preview.summary);
    expect(body.mode).toBe("all-support");
  });

  it("담당자도 방식을 고르고, 중단될 고객까지 보고 승인 요청을 보낸다. 그사이 바뀌었으면 새 결과를 다시 보인다", async () => {
    const user = userEvent.setup();
    let n = 0;
    const preview = (digest: string): ImportPreview => ({
      summary: summary({ total: 1, new: 1, error: 0, stop: 1, digest }),
      rows: [newRow],
      stop: [{ id: 5, name: "문이슬", birth: "1949-10-21" }],
    });
    const { calls } = routes(
      {
        "POST /api/customers/import/preview": () => ({ body: preview(`d${n}`) }),
        "POST /api/customers/import": () =>
          ++n === 1 ? { status: 409, body: { error: "PREVIEW_STALE", message: "바뀌었어요." } } : { status: 202, body: { approval: { id: 4 } } },
      },
      staffMe(),
    );
    renderApp("/customers/import");
    expect(await screen.findByText("올리면 고른 방식 그대로 책임자에게 승인 요청이 가요.")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: /명단에 없는 지원 고객은 중단/ }));
    await pick(user, listFile());
    await user.click(await screen.findByRole("tab", { name: /중단될 고객 1/ }));
    expect(screen.getByRole("table", { name: "중단될 고객" })).toHaveTextContent("문이슬1949. 10. 21.상태 지원 → 중단");
    expect(screen.getByText("올리면 1명과 중단 1명이 책임자에게 승인 요청으로 가요. 승인하면 반영돼요.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "1명 승인 요청" }));
    expect(await screen.findByText(/결과를 새로 불러왔어요/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "1명 승인 요청" }));
    await toastShown("승인 요청을 보냈어요. 책임자가 승인하면 반영돼요.");
    const sent = calls.filter((c) => c.url === "/api/customers/import").map((c) => JSON.parse(String(c.init!.body)));
    expect(sent.map((b) => [b.mode, b.expected.digest])).toEqual([
      ["all-support-stop-others", "d0"],
      ["all-support-stop-others", "d1"],
    ]);
  });

  describe("반영하면 중단될 고객이 있을 때", () => {
    const stopping = (digest = "d1", stop = 2): ImportPreview => ({
      summary: summary({ total: 1, new: 1, error: 0, stop, digest }),
      rows: [newRow],
      stop: Array.from({ length: stop }, (_, i) => ({ id: 5 + i, name: `가상고객${i + 1}호`, birth: null })),
    });
    const commits = (calls: { url: string }[]) => calls.filter((c) => c.url === "/api/customers/import");
    const ask = (n: number) => screen.findByRole("alertdialog", { name: `지원 고객 ${n}명을 중단할까요?` });
    const gone = () => waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    /** 창이 뜬 직후의 누르기는 받지 않는다(pressGuard). */
    const readIt = () => act(() => new Promise<void>((ok) => setTimeout(ok, 450)));
    const open = async (user: ReturnType<typeof userEvent.setup>) => {
      renderApp("/customers");
      await screen.findByText("김하늘");
      await user.click(screen.getByRole("button", { name: "엑셀 올리기" }));
      await user.click(await screen.findByRole("radio", { name: /명단에 없는 지원 고객은 중단/ }));
      await pick(user, listFile());
      return screen.findByRole("button", { name: "1명 반영하기" });
    };

    it("몇 명인지 한 번 더 묻는다. 커서는 취소에 있고, 취소하면 아무것도 보내지 않고 미리 보기로 돌아온다", async () => {
      const user = userEvent.setup();
      const { calls } = routes({ "POST /api/customers/import/preview": () => ({ body: stopping() }) });
      const button = await open(user);
      await user.click(button);
      const dialog = await ask(2);
      expect(dialog).toHaveTextContent("파일에 없는 지원 고객 2명이 중단으로 바뀌어요. 새로 넣거나 고칠 고객 1명도 함께 반영돼요.");
      expect(within(dialog).getByRole("button", { name: /취소/ })).toHaveFocus();
      await user.click(within(dialog).getByRole("button", { name: /취소/ }));
      await gone();
      expect(button).toHaveFocus();
      expect(commits(calls)).toHaveLength(0);

      // 단축키로도 바로 반영하지 않고 묻는다. 이어서 눌린 Enter는 창을 닫거나 실행하지 않는다.
      await user.keyboard("{Control>}{Enter}{/Control}");
      await ask(2);
      await user.keyboard("{Enter}");
      expect(await ask(2)).toBeInTheDocument();
      // 읽고 누른 Enter는 커서가 있는 취소다.
      await readIt();
      await user.keyboard("{Enter}");
      await gone();
      expect(commits(calls)).toHaveLength(0);
    });

    it("확인하면 본 결과로 한 번만 반영하고 목록으로 돌아간다", async () => {
      const user = userEvent.setup();
      let release = () => {};
      const committed = new Promise<void>((res) => (release = res));
      const { calls } = routes({
        "POST /api/customers/import/preview": () => ({ body: stopping() }),
        "POST /api/customers/import": async () => {
          await committed;
          return { body: { result: { created: 1, updated: 0, stopped: 2 } } };
        },
      });
      await user.click(await open(user));
      const yes = within(await ask(2)).getByRole("button", { name: "2명 중단하고 반영" });
      await user.dblClick(yes);
      await user.keyboard("{Escape}");
      expect(await ask(2)).toBeInTheDocument();
      release();
      await toastShown("새 고객 1명, 고친 고객 0명, 중단 2명을 반영했어요.");
      await gone();
      expect(commits(calls)).toHaveLength(1);
      expect(JSON.parse(String(calls.find((c) => c.url === "/api/customers/import")!.init!.body)).expected).toEqual(stopping().summary);
      await waitFor(() => expect(screen.getByRole("button", { name: "엑셀 올리기" })).toHaveFocus());
    });

    it("그사이 고객이 바뀌었으면 창을 닫고 새 결과를 보이며, 반영하려면 새 숫자로 다시 묻는다", async () => {
      const user = userEvent.setup();
      let n = 0;
      const { calls } = routes({
        "POST /api/customers/import/preview": () => ({ body: n ? stopping("d2", 3) : stopping() }),
        "POST /api/customers/import": () =>
          ++n === 1 ? { status: 409, body: { error: "PREVIEW_STALE", message: "바뀌었어요." } } : { body: { result: { created: 1, updated: 0, stopped: 3 } } },
      });
      await user.click(await open(user));
      await user.click(within(await ask(2)).getByRole("button", { name: "2명 중단하고 반영" }));
      expect(await screen.findByText(/결과를 새로 불러왔어요/)).toBeInTheDocument();
      await gone();
      const button = screen.getByRole("button", { name: "1명 반영하기" });
      expect(button).toHaveFocus();
      expect(commits(calls)).toHaveLength(1);
      await user.click(button);
      await user.click(within(await ask(3)).getByRole("button", { name: "3명 중단하고 반영" }));
      await toastShown("새 고객 1명, 고친 고객 0명, 중단 3명을 반영했어요.");
      expect(commits(calls)).toHaveLength(2);
    });

    it("중단될 고객이 없으면 묻지 않고 바로 반영한다", async () => {
      const user = userEvent.setup();
      const { calls } = routes({
        "POST /api/customers/import/preview": () => ({ body: stopping("d1", 0) }),
        "POST /api/customers/import": () => ({ body: { result: { created: 1, updated: 0, stopped: 0 } } }),
      });
      await user.click(await open(user));
      await waitFor(() => expect(commits(calls)).toHaveLength(1));
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });
  });

  it("전화 칸에 넣지 않은 숫자가 있으면 그 줄에 알린다", async () => {
    const user = userEvent.setup();
    const warning = "전화 칸에 적힌 숫자 가운데 넣지 않은 것이 있어요: 053.";
    const row = { ...newRow, values: { ...newRow.values, phonePrimary: "01000000001" }, warnings: [warning] };
    routes({ "POST /api/customers/import/preview": () => ({ body: { summary: summary({ total: 1, error: 0 }), rows: [row], stop: [] } }) });
    renderApp("/customers/import");
    await screen.findByRole("heading", { name: "엑셀로 고객 올리기" });
    await pick(user, listFile());
    const line = within(await screen.findByRole("table", { name: "새 고객" })).getByRole("row", { name: /박구름/ });
    expect(line).toHaveTextContent("전화번호 010-0000-0001");
    expect(line).toHaveTextContent(warning);
  });

  it("중단될 고객이 500명을 넘어도 쪽을 넘겨 끝까지 볼 수 있다", async () => {
    const user = userEvent.setup();
    const stop = Array.from({ length: 501 }, (_, i) => ({ id: 1000 + i, name: `가상고객${i + 1}호`, birth: null }));
    routes({ "POST /api/customers/import/preview": () => ({ body: { summary: summary({ total: 1, new: 1, error: 0, stop: 501 }), rows: [newRow], stop } }) });
    renderApp("/customers/import");
    await user.click(await screen.findByRole("radio", { name: /명단에 없는 지원 고객은 중단/ }));
    await pick(user, listFile());
    await user.click(await screen.findByRole("tab", { name: /중단될 고객 501/ }));
    await user.click(screen.getByRole("button", { name: "맨 끝" }));
    expect(screen.getByRole("table", { name: "중단될 고객" })).toHaveTextContent("가상고객501호");
  });

  it("오류 줄이 있으면 중단까지 하는 방식은 막는다", async () => {
    const user = userEvent.setup();
    routes({ "POST /api/customers/import/preview": () => ({ body: { summary: summary({ stop: 3 }), rows: [newRow, errorRow], stop: [] } }) });
    renderApp("/customers/import");
    await user.click(await screen.findByRole("radio", { name: /명단에 없는 지원 고객은 중단/ }));
    await pick(user, listFile());
    expect(await screen.findByText(/오류 줄이 있으면 명단에 없는 고객을 중단할 수 없어요/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1명 반영하기" })).toBeDisabled();
    const back = screen.getByRole("button", { name: "다른 파일 고르기" });
    expect(back).toHaveFocus();
    await user.click(back);
    // 고른 방식은 그대로, 초점은 파일 고르기로
    expect(await screen.findByRole("button", { name: "엑셀 파일 고르기" })).toHaveFocus();
    expect(screen.getByRole("radio", { name: /명단에 없는 지원 고객은 중단/ })).toBeChecked();
  });

  it("파일 고르기에서 Esc로 목록으로 돌아가고, 초점은 「엑셀 올리기」 단추로 간다", async () => {
    const user = userEvent.setup();
    routes();
    const { router } = renderApp("/customers");
    await screen.findByText("김하늘");
    await user.click(screen.getByRole("button", { name: "엑셀 올리기" }));
    expect(await screen.findByRole("radio", { name: /파일의 상태를 따르기/ })).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/customers"));
    await waitFor(() => expect(screen.getByRole("button", { name: "엑셀 올리기" })).toHaveFocus());
    // 다른 화면에 다녀오면 다시 찾기 칸부터
    await act(() => router.navigate("/products"));
    await act(() => router.navigate("/customers"));
    await waitFor(() => expect(screen.getByRole("searchbox", { name: "고객 찾기" })).toHaveFocus());
  });

  it("파일을 자리 밖에 놓아도 브라우저가 앱을 떠나 그 파일을 열지 않는다. 미리 보기에서도 같다", async () => {
    const user = userEvent.setup();
    routes({ "POST /api/customers/import/preview": () => ({ body: { summary: summary({ total: 1, new: 1, error: 0 }), rows: [newRow], stop: [] } }) });
    renderApp("/customers/import");
    const heading = await screen.findByRole("heading", { name: "엑셀로 고객 올리기" });
    const dropped = () => {
      const e = createEvent.drop(heading);
      fireEvent(heading, e);
      return e.defaultPrevented;
    };
    expect(dropped()).toBe(true);
    await pick(user, listFile());
    await screen.findByRole("button", { name: "1명 반영하기" });
    expect(dropped()).toBe(true);
  });

  it("xlsx가 아니면 그 자리에서 알려 준다", async () => {
    const user = userEvent.setup();
    routes();
    renderApp("/customers/import");
    await screen.findByRole("heading", { name: "엑셀로 고객 올리기" });
    await pick(user, new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])], "옛파일.xlsx"));
    expect(await screen.findByText(/\.xlsx 파일만 올릴 수 있어요/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "엑셀 파일 고르기" })).toHaveFocus();
  });
});

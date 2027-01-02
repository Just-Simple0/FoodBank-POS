import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CustomerView } from "../api/customers";
import { me } from "../test/fixtures";
import { DUR } from "../lib/motion";
import { mockFetch } from "../test/fetchMock";
import { stubAnimate } from "../test/motion";
import { renderApp } from "../test/render";

afterEach(() => vi.unstubAllGlobals());

/** 가짜 데이터만. */
const staff = () => me({ user: { id: 2, displayName: "이사무", role: "staff", status: "active" } });
const cust = (over: Partial<CustomerView> = {}): CustomerView => ({
  id: 1,
  name: "박구름",
  birth: "1948-03-12",
  gender: "여",
  status: "지원",
  region1: "가나동",
  address: "12-3",
  phonePrimary: "01000002817",
  phoneSecondary: null,
  userType: "기초생활보장수급자",
  category: "",
  note: "계단 오르기 힘드심",
  lastVisit: "2026-11-14",
  ...over,
});
const page = (customers: CustomerView[], total = customers.length) => ({ customers, total, page: 1, pageSize: 50 });

const ctrlK = () => fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey: true });
const finder = () => screen.findByRole("combobox", { name: "고객 · 상품 · 화면 찾기" });
const options = () => within(screen.getByRole("listbox", { name: "찾은 것" })).queryAllByRole("option").map((o) => o.textContent);

describe("전체 찾기(Ctrl+K)", () => {
  it("어디서든 Ctrl+K로 열고, Esc로 닫으면 원래 칸으로 초점이 돌아간다", async () => {
    mockFetch({ "GET /api/me": () => ({ body: staff() }) });
    renderApp();
    const nav = await screen.findByRole("navigation", { name: "메뉴" });
    const link = within(nav).getByRole("link", { name: "고객" });
    link.focus();
    ctrlK();
    const input = await finder();
    expect(input).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("combobox", { name: "고객 · 상품 · 화면 찾기" })).not.toBeInTheDocument());
    await waitFor(() => expect(link).toHaveFocus());
  });

  it("아무것도 안 치면 갈 수 있는 화면이 나오고, 담당자에게는 관리 화면이 없다", async () => {
    mockFetch({ "GET /api/me": () => ({ body: staff() }) });
    renderApp();
    await userEvent.click(await screen.findByRole("button", { name: "찾기" }));
    await finder();
    const list = options();
    expect(list).toContain("창구 › 물품 교환");
    expect(list).toContain("기록 › 생명사랑");
    expect(list.some((t) => t?.startsWith("관리"))).toBe(false);
  });

  it("책임자에게는 관리 화면도 나오고, 화면을 고르면 그리로 간다", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: me() }),
      "GET /api/customers?q=%EC%95%8C%EB%A6%BC": () => ({ body: page([]) }),
      "GET /api/products/search?q=%EC%95%8C%EB%A6%BC": () => ({ body: { products: [] } }),
    });
    const { router } = renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    await userEvent.type(await finder(), "알림");
    expect(options()).toEqual(["관리 › 알림"]);
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(router.state.location.pathname + router.state.location.search).toBe("/admin/alerts"));
    expect(screen.queryByRole("combobox", { name: "고객 · 상품 · 화면 찾기" })).not.toBeInTheDocument();
  });

  it("고객을 찾으면 미리보기가 보이고, Enter로 고객 정보 창을 연다. 닫으면 원래 칸으로", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/customers?q=%EB%B0%95%EA%B5%AC": () => ({ body: page([cust(), cust({ id: 2, name: "박구영", birth: null, note: "" })]) }),
      "GET /api/products/search?q=%EB%B0%95%EA%B5%AC": () => ({ body: { products: [] } }),
      "GET /api/customers/1": () => ({ body: { customer: { ...cust(), version: "v1" } } }),
    });
    renderApp();
    const nav = await screen.findByRole("navigation", { name: "메뉴" });
    const link = within(nav).getByRole("link", { name: "오늘" });
    link.focus();
    ctrlK();
    await userEvent.type(await finder(), "박구");
    await waitFor(() => expect(options()[0]).toContain("박구름"));
    expect(options()[1]).toContain("생년월일 없음");
    const preview = screen.getByRole("complementary", { name: "고른 고객" });
    expect(preview).toHaveTextContent("최근 방문 2026. 11. 14.");
    expect(preview).toHaveTextContent("비고: 계단 오르기 힘드심");
    expect(screen.getByText("맞는 상품이 없어요")).toBeInTheDocument();
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("complementary", { name: "고른 고객" })).toHaveTextContent("박구영");
    await userEvent.keyboard("{ArrowUp}{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "고객 정보" });
    await waitFor(() => expect(within(dialog).getByLabelText(/이름/)).toHaveValue("박구름"));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(link).toHaveFocus());
  });

  it("검색어를 바꾼 직후에는 앞 검색어의 결과를 고르지 않는다", async () => {
    let release: () => void = () => {};
    const slow = new Promise<void>((r) => (release = r));
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/customers?q=%EB%B0%95%EA%B5%AC": () => ({ body: page([cust()]) }),
      "GET /api/products/search?q=%EB%B0%95%EA%B5%AC": () => ({ body: { products: [] } }),
      "GET /api/customers?q=%EA%B9%80%EB%B0%94": async () => {
        await slow;
        return { body: page([cust({ id: 3, name: "김바다", note: "" })]) };
      },
      "GET /api/products/search?q=%EA%B9%80%EB%B0%94": () => ({ body: { products: [] } }),
      "GET /api/customers/1": () => ({ body: { customer: { ...cust(), version: "v1" } } }),
      "GET /api/customers/3": () => ({ body: { customer: { ...cust({ id: 3, name: "김바다", note: "" }), version: "v1" } } }),
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    const input = await finder();
    await userEvent.type(input, "박구");
    await waitFor(() => expect(options()[0]).toContain("박구름"));
    await userEvent.clear(input);
    await userEvent.type(input, "김바");
    // 앞 결과는 바로 사라지고, 찾는 동안 누른 Enter는 앞 사람 창을 열지 않고 답을 기다린다.
    expect(options().some((t) => t?.includes("박구름"))).toBe(false);
    expect(screen.queryByRole("complementary", { name: "고른 고객" })).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    expect(screen.queryByRole("dialog", { name: "고객 정보" })).not.toBeInTheDocument();
    release();
    const dialog = await screen.findByRole("dialog", { name: "고객 정보" });
    await waitFor(() => expect(within(dialog).getByLabelText(/이름/)).toHaveValue("김바다"));
  });

  it("한쪽 검색이 실패하면 기다리던 Enter로 저절로 고르지 않고, 찾는 중 표시도 없앤다", async () => {
    let release: () => void = () => {};
    const slow = new Promise<void>((r) => (release = r));
    mockFetch({
      "GET /api/me": () => ({ body: me() }),
      "GET /api/customers?q=%EC%95%8C%EB%A6%BC": async () => {
        await slow;
        return { body: page([cust({ id: 4, name: "알림이" })]) };
      },
      "GET /api/products/search?q=%EC%95%8C%EB%A6%BC": () => ({ status: 500, body: { error: "SERVER", message: "잠시 뒤 다시 시도하세요." } }),
    });
    const { router } = renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    await userEvent.type(await finder(), "알림");
    await userEvent.keyboard("{Enter}");
    // 상품 검색이 먼저 실패해도 고객 검색을 기다린다(먼저 보이는 화면으로 가지 않는다).
    expect(await screen.findByText("찾지 못했어요. 연결을 확인해 주세요.")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
    release();
    await waitFor(() => expect(options()[0]).toContain("알림이"));
    expect(router.state.location.pathname).toBe("/");
    expect(screen.queryByRole("dialog", { name: "고객 정보" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "전체 찾기" }).querySelector(".animate-spin")).toBeNull();
  });

  it("찾는 중에 Enter를 누르고 글자를 지우면 기다리던 Enter는 버린다", async () => {
    let release: () => void = () => {};
    const slow = new Promise<void>((r) => (release = r));
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/customers?q=%EB%B0%95%EA%B5%AC": async () => {
        await slow;
        return { body: page([cust()]) };
      },
      "GET /api/products/search?q=%EB%B0%95%EA%B5%AC": () => ({ body: { products: [] } }),
    });
    const { router } = renderApp("/customers?q=x");
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    const input = await finder();
    await userEvent.type(input, "박구");
    await userEvent.keyboard("{Enter}");
    await userEvent.clear(input);
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect(router.state.location.pathname + router.state.location.search).toBe("/customers?q=x");
    expect(screen.getByRole("combobox", { name: "고객 · 상품 · 화면 찾기" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "고객 정보" })).not.toBeInTheDocument();
  });

  it("바코드로 상품을 찾아 Enter로 상품 정보 창을 연다", async () => {
    const product = { id: 5, name: "두유 190ml", category: "음료", price: 1.5, barcode: "8801234567890" };
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/customers?q=8801234567890": () => ({ body: page([]) }),
      "GET /api/products/search?q=8801234567890": () => ({ body: { products: [product] } }),
      "GET /api/products/5": () => ({ body: { product: { ...product, createdAt: "2026-12-01T00:00:00.000Z", version: "v1", duplicateBarcode: false } } }),
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    await userEvent.type(await finder(), "8801234567890");
    await waitFor(() => expect(options()[0]).toContain("두유 190ml"));
    expect(options()[0]).toContain("1.5점");
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: "상품 정보" })).toBeInTheDocument();
  });

  it("상품 수는 상품 탭에서 보게 될 수와 같고, 다 보이지 않으면 더 보기로 넘긴다", async () => {
    const products = Array.from({ length: 3 }, (_, i) => ({ id: i + 1, name: `과자 ${i}`, category: "간식", price: 1, barcode: null }));
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/customers?q=00": () => ({ body: page([]) }),
      "GET /api/products/search?q=00": () => ({ body: { products, total: 42 } }),
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    await userEvent.type(await finder(), "00");
    await waitFor(() => expect(options()).toHaveLength(4));
    expect(screen.getByRole("group", { name: /^상품/ })).toHaveTextContent(/^상품 42/);
    expect(options().at(-1)).toContain("상품 탭에서 더 보기");
  });

  it("닫았다 다시 열면 그사이 바뀌었을 수 있는 앞의 답을 보이지 않고 새로 받는다", async () => {
    const soy = { id: 5, name: "간장", category: "양념", price: 4, barcode: null };
    let answer: (() => void) | null = null;
    let deleted = false;
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      [`GET /api/customers?q=${encodeURIComponent("간장")}`]: () => ({ body: page([]) }),
      [`GET /api/products/search?q=${encodeURIComponent("간장")}`]: async () => {
        if (deleted) await new Promise<void>((r) => (answer = r));
        return { body: deleted ? { products: [], total: 0 } : { products: [soy], total: 1 } };
      },
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    await userEvent.type(await finder(), "간장");
    await waitFor(() => expect(options()[0]).toContain("간장"));
    await userEvent.keyboard("{Escape}");
    deleted = true;
    ctrlK();
    await userEvent.type(await finder(), "간장");
    await waitFor(() => expect(answer).not.toBeNull());
    expect(options()).toEqual([]);
    act(() => answer!());
    expect(await screen.findByText("‘간장’과 맞는 것이 없어요")).toBeInTheDocument();
  });

  it("맞는 게 없으면 책임자에게는 고객 등록을 권하고, Enter로 찾던 이름을 적어 둔 고객 추가 창을 연다", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: me() }),
      "GET /api/customers?q=%EA%B9%80%EB%B0%94%EB%8B%A4": () => ({ body: page([]) }),
      "GET /api/products/search?q=%EA%B9%80%EB%B0%94%EB%8B%A4": () => ({ body: { products: [] } }),
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    await userEvent.type(await finder(), "김바다");
    expect(await screen.findByText("‘김바다’와 맞는 것이 없어요")).toBeInTheDocument();
    // 고를 줄이 없으면 옮기기 안내도 없다.
    expect(screen.queryByText("옮기기")).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    const panel = await screen.findByRole("dialog", { name: "고객 추가" });
    expect(await within(panel).findByLabelText(/^이름/)).toHaveValue("김바다");
    // 옮겨 적은 이름만 있으면 고친 것이 아니라서 묻지 않고 닫힌다.
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "고객 추가" })).not.toBeInTheDocument());
  });

  it("담당자에게는 지원이 멈춘 분일 수 있다고 알리고, Enter로는 등록하지 않는다. 직접 누르면 연다", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/customers?q=%EA%B9%80%EB%B0%94%EB%8B%A4": () => ({ body: page([]) }),
      "GET /api/products/search?q=%EA%B9%80%EB%B0%94%EB%8B%A4": () => ({ body: { products: [] } }),
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    // 답이 오기 전에 누른 Enter도 등록으로 이어지지 않는다.
    await userEvent.type(await finder(), "김바다{Enter}");
    expect(await screen.findByText(/전에 오셨던 분이면 등록하지 말고 책임자에게 먼저 물어보세요/)).toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    expect(screen.queryByRole("dialog", { name: "고객 추가" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "고객 등록하기" }));
    expect(await screen.findByRole("dialog", { name: "고객 추가" })).toBeInTheDocument();
  });

  it("담당자가 책임자 화면의 이름을 치면 고객으로 등록하라고 하지 않는다", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/customers?q=%EA%B4%80%EB%A6%AC": () => ({ body: page([]) }),
      "GET /api/products/search?q=%EA%B4%80%EB%A6%AC": () => ({ body: { products: [] } }),
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    await userEvent.type(await finder(), "관리");
    expect(await screen.findByText(/그 이름의 화면은 책임자만 볼 수 있어요/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "고객 등록하기" })).toBeNull();
  });

  it("고객만 없으면 조사를 받침에 맞춰 적는다", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: me() }),
      "GET /api/customers?q=%EC%95%8C%EB%A6%BC": () => ({ body: page([]) }),
      "GET /api/products/search?q=%EC%95%8C%EB%A6%BC": () => ({ body: { products: [] } }),
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    await userEvent.type(await finder(), "알림");
    expect(await screen.findByText("‘알림’과 맞는 고객이 없어요")).toBeInTheDocument();
  });

  it.each([
    ["8801234567893", "없는 바코드예요(8801234567893)", /이 바코드로 등록한 상품이 아직 없어요/],
    ["8801234567890", "‘8801234567890’과 맞는 것이 없어요", /바코드 숫자가 맞지 않아요/],
    ["2817", "‘2817’과 맞는 것이 없어요", /전화 끝 4자리를 다시 확인해/],
  ])("숫자만(%s) 쳐서 없으면 고객 등록을 권하지 않고, 스캐너의 Enter로 고객 추가 창이 열리지 않는다", async (code, title, help) => {
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      [`GET /api/customers?q=${code}`]: () => ({ body: page([]) }),
      [`GET /api/products/search?q=${code}`]: () => ({ body: { products: [] } }),
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    // 스캐너처럼 숫자 뒤에 바로 Enter.
    await userEvent.type(await finder(), `${code}{Enter}`);
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.getByText(help)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "고객 등록하기" })).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("dialog", { name: "전체 찾기" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "고객 추가" })).not.toBeInTheDocument();
  });

  it("다섯 명이 넘으면 고객 탭에서 더 보기로 넘긴다", async () => {
    const many = Array.from({ length: 7 }, (_, i) => cust({ id: i + 1, name: `김하나${i}` }));
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/customers?q=%EA%B9%80": () => ({ body: page(many.slice(0, 7), 12) }),
      "GET /api/products/search?q=%EA%B9%80": () => ({ body: { products: [] } }),
    });
    const { router } = renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    await userEvent.type(await finder(), "김");
    await waitFor(() => expect(options()).toContain("고객 탭에서 더 보기"));
    expect(options().filter((t) => t?.includes("김하나"))).toHaveLength(5);
    await userEvent.click(screen.getByRole("option", { name: /고객 탭에서 더 보기/ }));
    await waitFor(() => expect(router.state.location.pathname + router.state.location.search).toBe("/customers?q=%EA%B9%80"));
  });

  it("띄운 고객 판도 고친 게 있으면 닫기 전에 묻고, 저장하면 닫히며 원래 칸으로 돌아간다. 책임자의 더 보기는 모든 상태로", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: me() }),
      "GET /api/customers?q=%EB%B0%95%EA%B5%AC": () => ({ body: page([cust(), ...Array.from({ length: 5 }, (_, i) => cust({ id: i + 10, name: `박구${i}` }))], 6) }),
      "GET /api/products/search?q=%EB%B0%95%EA%B5%AC": () => ({ body: { products: [] } }),
      "GET /api/customers/1": () => ({ body: { customer: { ...cust(), version: "v1" } } }),
      "PATCH /api/customers/1": () => ({ body: { customer: { id: 1 } } }),
    });
    const { router } = renderApp();
    const link = within(await screen.findByRole("navigation", { name: "메뉴" })).getByRole("link", { name: "오늘" });
    link.focus();
    ctrlK();
    await userEvent.type(await finder(), "박구");
    await waitFor(() => expect(options()[0]).toContain("박구름"));
    await userEvent.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "고객 정보" });
    await userEvent.type(await within(dialog).findByLabelText("비고"), "!");
    await userEvent.keyboard("{Escape}");
    expect(await within(dialog).findByRole("group", { name: "고친 내용을 버릴까요?" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(dialog).getByLabelText("비고")).toHaveFocus());
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(link).toHaveFocus());
    expect(router.state.location.pathname).toBe("/");

    ctrlK();
    await userEvent.type(await finder(), "박구");
    await userEvent.click(await screen.findByRole("option", { name: /고객 탭에서 더 보기/ }));
    await waitFor(() => expect(router.state.location.search).toBe("?q=%EB%B0%95%EA%B5%AC&status=all"));
  });

  const none = { "GET /api/customers?q=*": () => ({ body: page([]) }), "GET /api/products/search?q=*": () => ({ body: { products: [], total: 0 } }) };
  const visits = (names: string[]) => ({ body: { visits: names.map((name, i) => ({ key: `c${i}`, customerId: i, name, birth: null, dates: ["2026-12-01"] })), total: names.length, page: 1, pageSize: 20 } });

  it("「찾을 말 + 탭 이름」이면 그 탭에서 찾는 줄이 나오고, 기다리던 Enter로 찾은 채 연다(#103)", async () => {
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      ...none,
      "GET /api/stats/visits?*": (_i, url) => visits(new URL(url, "http://x").searchParams.get("q") === "홍길동" ? ["홍길동", "홍길동"] : ["이바다"]),
    });
    const { router } = renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    await userEvent.type(await finder(), "홍길동 방문일자");
    expect(options()).toEqual(["방문 일자에서 ‘홍길동’ 찾기"]);
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/records/visits"));
    // 이름이 같은 고객은 그 탭에서 모두 보인다. 거르지 않은 목록을 먼저 받지 않는다.
    expect(await screen.findAllByText("홍길동")).toHaveLength(2);
    expect(screen.getByRole("searchbox", { name: "기록 검색하기" })).toHaveValue("홍길동");
    expect(calls.filter((c) => c.url.startsWith("/api/stats/visits?")).every((c) => c.url.includes(encodeURIComponent("홍길동")))).toBe(true);
    // 찾던 말은 주소에 드러나지 않는다.
    expect(router.state.location.search).toBe("");
  });

  it("이미 그 탭이면 걸어 둔 거르기를 처음 상태로 돌리고 새 말로 연다. 다른 탭에 다녀오면 전처럼 비어 있다", async () => {
    mockFetch({ "GET /api/me": () => ({ body: staff() }), ...none, "GET /api/stats/visits?*": () => visits(["홍길동"]), "GET /api/stats/lifelove?*": () => ({ body: { lifelove: [], total: 0, page: 1, pageSize: 20 } }) });
    const { router } = renderApp("/records/visits");
    const box = () => screen.getByRole("searchbox", { name: "기록 검색하기" });
    await screen.findAllByText("홍길동");
    await userEvent.click(screen.getByRole("radio", { name: "지난 회계연도" }));
    await userEvent.type(box(), "김");
    await userEvent.click(screen.getByRole("checkbox", { name: "정확히 일치" }));
    ctrlK();
    await userEvent.type(await finder(), "방문 일자 홍길동");
    await userEvent.click(screen.getByRole("option", { name: "방문 일자에서 ‘홍길동’ 찾기" }));
    await waitFor(() => expect(box()).toHaveValue("홍길동"));
    expect(screen.getByRole("radio", { name: "올해 회계연도" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "정확히 일치" })).not.toBeChecked();
    await userEvent.type(box(), "이");
    await userEvent.click(screen.getByRole("tab", { name: "생명사랑" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/records/life"));
    expect(box()).toHaveValue("");
    await userEvent.click(screen.getByRole("tab", { name: "방문 일자" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/records/visits"));
    expect(box()).toHaveValue("");
  });

  it("고객과 상품 탭은 거르기 없이 그 말로, 관리의 탭은 찾기 칸에 넣어 연다. 담당자에게는 관리의 탭이 나오지 않는다", async () => {
    const routes = { ...none, "GET /api/admin/audit-logs*": () => ({ body: { logs: [], total: 0, page: 1, pageSize: 20 } }), "GET /api/admin/users": () => ({ body: { users: [] } }) };
    mockFetch({ "GET /api/me": () => ({ body: me() }), ...routes });
    const { router, unmount } = renderApp("/customers?status=all&sort=birth");
    await screen.findByRole("navigation", { name: "메뉴" });
    for (const [typed, to, label] of [
      ["홍길동 고객", "/customers?q=%ED%99%8D%EA%B8%B8%EB%8F%99", "고객 찾기"],
      ["상품 두유", "/products?q=%EB%91%90%EC%9C%A0", "상품 찾기"],
      ["직원 이사무", "/admin/users", "직원 검색하기"],
      ["이사무 감사기록", "/admin/audit", "감사 기록 검색하기"],
    ] as const) {
      ctrlK();
      await userEvent.type(await finder(), `${typed}{Enter}`);
      await waitFor(() => expect(router.state.location.pathname + router.state.location.search).toBe(to));
      await waitFor(() => expect(screen.getByRole("searchbox", { name: label })).toHaveValue(typed.replace(/고객|상품|직원|감사기록/, "").trim()));
    }
    unmount();
    mockFetch({ "GET /api/me": () => ({ body: staff() }), ...routes });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    await userEvent.type(await finder(), "이사무 감사기록");
    expect(await screen.findByText(/그 탭은 책임자만 볼 수 있어요/)).toBeInTheDocument();
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "고객 등록하기" })).not.toBeInTheDocument();
  });

  it("탭 이름이 섞인 말로는 고객 등록을 권하지 않고, Enter로도 등록하지 않는다", async () => {
    mockFetch({ "GET /api/me": () => ({ body: me() }), ...none });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    await userEvent.type(await finder(), "홍길동 창구{Enter}");
    expect(await screen.findByText(/탭 이름이 섞여 있어요/)).toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    expect(screen.queryByRole("button", { name: "고객 등록하기" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "고객 추가" })).not.toBeInTheDocument();
  });

  it("적은 말이 통째로 든 이름이 있으면 그것을 먼저, 탭에서 찾는 줄은 그 아래에 함께 보인다", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      ...none,
      "GET /api/products/search?q=*": () => ({ body: { products: [{ id: 5, name: "상품권 지갑", category: "", price: 1, barcode: null }], total: 1 } }),
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    await userEvent.type(await finder(), "상품권");
    await waitFor(() => expect(options()).toHaveLength(2));
    expect(options()[0]).toContain("상품권 지갑");
    expect(options()[1]).toBe("상품에서 ‘권’ 찾기");
  });

  it("이름이 맞는 상품이 있으면, 다른 칸이 맞아 나온 고객보다 먼저다. Enter도 그 상품을 연다", async () => {
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      ...none,
      "GET /api/customers?q=*": () => ({ body: { customers: [cust({ id: 3, name: "가람" })], total: 1, page: 1, pageSize: 20 } }),
      "GET /api/products/6": () => ({ status: 404, body: { error: "NOT_FOUND", message: "없는 상품이에요." } }),
      "GET /api/products/search?q=*": () => ({
        body: { products: ["문화 상품", "도서 상품", "생활 상품", "간식 상품", "행사 상품", "상품권 지갑"].map((name, i) => ({ id: i + 1, name, category: "", price: 1, barcode: null })), total: 6 },
      }),
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    await userEvent.type(await finder(), "상품권");
    await waitFor(() => expect(options().length).toBeGreaterThan(6));
    expect(options()[0]).toContain("상품권 지갑");
    expect(options().findIndex((o) => o.includes("가람"))).toBeGreaterThan(4);
    expect(screen.getByRole("group", { name: "탭에서 찾기" })).toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(calls.some((c) => c.url === "/api/products/6")).toBe(true));
  });

  it("초성은 여기서 찾지 않는다. 더 보기로 연 목록도 같다(#104)", async () => {
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      ...none,
      "GET /api/customers?q=*": () => ({ body: page(Array.from({ length: 6 }, (_, i) => cust({ id: i + 1, name: `가나${i}`, note: "ㅇㅇ" }))) }),
    });
    const { router } = renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    await userEvent.type(await finder(), "ㅇㅇ");
    await userEvent.click(await screen.findByRole("option", { name: /고객 탭에서 더 보기/ }));
    await waitFor(() => expect(router.state.location.search).toBe(`?q=${encodeURIComponent("ㅇㅇ")}&literal=1`));
    await screen.findByRole("table", { name: "고객 목록" });
    expect(calls.some((c) => c.url.includes("chosung"))).toBe(false);
  });

  it("다른 창이 떠 있으면 Ctrl+K로 겹쳐 열지 않는다", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/customers?q=%EA%B9%80%EB%B0%94%EB%8B%A4": () => ({ body: page([]) }),
      "GET /api/products/search?q=%EA%B9%80%EB%B0%94%EB%8B%A4": () => ({ body: { products: [] } }),
    });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    ctrlK();
    await userEvent.type(await finder(), "김바다");
    await userEvent.click(await screen.findByRole("button", { name: "고객 등록하기" }));
    await screen.findByRole("dialog", { name: "고객 추가" });
    ctrlK();
    expect(screen.queryByRole("combobox", { name: "고객 · 상품 · 화면 찾기" })).not.toBeInTheDocument();
    // 창 뒤의 옆 줄도 접히지 않는다.
    fireEvent.keyDown(window, { key: "\\", code: "Backslash", ctrlKey: true });
    expect(localStorage.getItem("fbpos.sidebar")).toBeNull();
  });
});

describe("옆 줄의 폭", () => {
  it("접고 펼 때만 폭이 이어서 바뀌고, 글자 크기를 바꾸면 글자와 함께 바로 바뀐다", async () => {
    const user = userEvent.setup();
    const { played, restore } = stubAnimate();
    try {
      mockFetch({ "GET /api/me": () => ({ body: me() }), "GET /api/me/devices": () => ({ body: { devices: [] } }) });
      renderApp("/me");
      const side = document.getElementById("side-nav") ?? (await screen.findByRole("navigation", { name: "메뉴" })).closest("aside")!;
      const widths = () => played.filter((p) => p.el === side && Array.isArray(p.frames) && "width" in p.frames[0]!);
      await user.click(await screen.findByRole("radio", { name: "크게" }));
      expect(document.documentElement.style.fontSize).toBe("112.5%");
      expect(widths()).toHaveLength(0);
      // CSS가 따로 뒤따라 움직이지도 않는다.
      expect(side.className).not.toMatch(/transition/);
      await user.click(screen.getByRole("button", { name: "옆 줄 접기" }));
      expect(widths()).toHaveLength(1);
      expect(widths()[0]!.ms).toBe(DUR.move);
      expect((widths()[0]!.frames as Keyframe[])[1]).toEqual({ width: side.style.width });
    } finally {
      restore();
    }
  });
});

describe("옆 줄 접기", () => {
  it("기본은 열려 있고, 접으면 PC에 기억해 다시 열어도 접혀 있다. Ctrl+\\로도 접고 편다", async () => {
    mockFetch({ "GET /api/me": () => ({ body: staff() }) });
    renderApp();
    const fold = await screen.findByRole("button", { name: "옆 줄 접기" });
    expect(fold).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("FoodBank POS")).toBeVisible();
    await userEvent.click(fold);
    const unfold = screen.getByRole("button", { name: "옆 줄 펴기" });
    expect(unfold).toHaveAttribute("aria-expanded", "false");
    expect(localStorage.getItem("fbpos.sidebar")).toBe("collapsed");

    fireEvent.keyDown(window, { key: "\\", code: "Backslash", ctrlKey: true });
    expect(await screen.findByRole("button", { name: "옆 줄 접기" })).toBeInTheDocument();
    expect(localStorage.getItem("fbpos.sidebar")).toBeNull();
  });

  it("키보드로 접고 펴도 초점이 그 단추에, 내 정보 줄에서 Ctrl+\\를 누르면 내 정보에 남는다", async () => {
    mockFetch({ "GET /api/me": () => ({ body: staff() }) });
    renderApp();
    (await screen.findByRole("button", { name: "옆 줄 접기" })).focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "옆 줄 펴기" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "옆 줄 접기" })).toHaveFocus();
    screen.getByRole("link", { name: /내 정보/ }).focus();
    fireEvent.keyDown(document.activeElement!, { key: "\\", code: "Backslash", ctrlKey: true });
    await screen.findByRole("button", { name: "옆 줄 펴기" });
    expect(screen.getByRole("link", { name: /내 정보/ })).toHaveFocus();
    // 메뉴처럼 그대로 있는 것의 초점은 건드리지 않는다.
    screen.getByRole("link", { name: "상품" }).focus();
    fireEvent.keyDown(document.activeElement!, { key: "\\", code: "Backslash", ctrlKey: true });
    await screen.findByRole("button", { name: "옆 줄 접기" });
    expect(screen.getByRole("link", { name: "상품" })).toHaveFocus();
  });

  it("창이 좁으면 기억한 선택과 상관없이 접고, 넓히면 기억한 대로 연다", async () => {
    let narrow = true;
    const listeners = new Set<() => void>();
    vi.stubGlobal("matchMedia", (q: string) => ({
      get matches() {
        return q.includes("max-width") && narrow;
      },
      media: q,
      addEventListener: (_: string, cb: () => void) => listeners.add(cb),
      removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
    }));
    mockFetch({ "GET /api/me": () => ({ body: staff() }) });
    renderApp();
    await screen.findByRole("navigation", { name: "메뉴" });
    // 좁은 창: 좁은 줄이고, 접기·펴기 단추가 없으며 Ctrl+\도 기억을 바꾸지 않는다.
    expect(screen.getByRole("button", { name: "찾기" })).toHaveAttribute("title", "찾기 (Ctrl+K)");
    expect(screen.queryByRole("button", { name: /옆 줄/ })).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "\\", code: "Backslash", ctrlKey: true });
    expect(localStorage.getItem("fbpos.sidebar")).toBeNull();
    // 창을 넓히면 기억한 대로(열림) 돌아간다.
    narrow = false;
    act(() => listeners.forEach((cb) => cb()));
    expect(await screen.findByRole("button", { name: "옆 줄 접기" })).toHaveAttribute("aria-expanded", "true");
  });

  it("찾기를 연 뒤 창이 좁아져 단추가 바뀌어도, 닫으면 지금의 찾기 단추로 초점이 간다", async () => {
    let narrow = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal("matchMedia", (q: string) => ({
      get matches() {
        return q.includes("max-width") && narrow;
      },
      media: q,
      addEventListener: (_: string, cb: () => void) => listeners.add(cb),
      removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
    }));
    mockFetch({ "GET /api/me": () => ({ body: staff() }) });
    renderApp();
    const find = await screen.findByRole("button", { name: "찾기" });
    find.focus();
    await userEvent.keyboard("{Enter}");
    await finder();
    narrow = true;
    act(() => listeners.forEach((cb) => cb()));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("button", { name: "찾기" })).toHaveFocus());
    expect(screen.getByRole("button", { name: "찾기" })).not.toBe(find);
  });

  it("접어 둔 PC에서는 처음부터 좁은 줄로 연다", async () => {
    localStorage.setItem("fbpos.sidebar", "collapsed");
    mockFetch({ "GET /api/me": () => ({ body: staff() }) });
    renderApp();
    expect(await screen.findByRole("button", { name: "옆 줄 펴기" })).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "메뉴" });
    expect(within(nav).getAllByRole("link").map((a) => a.textContent)).toEqual(["오늘", "창구", "고객", "상품", "기록"]);
  });

  it("사용자 줄에 역할과 잠금이 보인다", async () => {
    mockFetch({ "GET /api/me": () => ({ body: staff() }) });
    renderApp();
    expect(await screen.findByRole("button", { name: "잠금" })).toBeInTheDocument();
    expect(screen.getByText("담당자", { selector: "small" })).toBeInTheDocument();
  });
});

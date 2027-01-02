import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProductPage, ProductView } from "../../api/products";
import { mockFetch } from "../../test/fetchMock";
import { me } from "../../test/fixtures";
import { renderApp } from "../../test/render";

// 모두 지어낸 가짜 데이터. 바코드는 200으로 시작하는 매장 내부용 번호와 88로 시작하는 가짜 번호.
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const STORE = "2000000000015";
const STORE2 = "2000000000022";
const MAKER = "8800000001012";

const prod = (over: Partial<ProductView> = {}): ProductView => ({
  id: 1,
  name: "쌀 10kg",
  category: "곡물",
  price: 6,
  barcode: MAKER,
  createdAt: "2026-12-18T01:12:00.000Z",
  version: "v1",
  duplicateBarcode: false,
  ...over,
});
const rice = prod();
const kimchi = prod({ id: 2, name: "김치 소분 500g", category: "신선", price: 2, barcode: STORE });
const old = prod({ id: 3, name: "반찬 세트", category: "신선", price: 3, barcode: null });
const page = (products: ProductView[], over: Partial<ProductPage> = {}): ProductPage => ({
  products,
  total: products.length,
  page: 1,
  pageSize: 50,
  duplicateBarcodes: 0,
  duplicateBarcodeCodes: 0,
  missingBarcodes: 0,
  ...over,
});

function routes(extra: Parameters<typeof mockFetch>[0] = {}) {
  return mockFetch({
    "GET /api/me": () => ({ body: me() }),
    "GET /api/admin/summary": () => ({ body: { pendingApprovals: 0, openNotifications: 0 } }),
    "GET /api/products/categories": () => ({ body: { categories: ["곡물", "신선"] } }),
    "GET /api/products": () => ({ body: page([rice, kimchi, old], { missingBarcodes: 1 }) }),
    "GET /api/products/1": () => ({ body: { product: rice } }),
    "GET /api/products/2": () => ({ body: { product: kimchi } }),
    "GET /api/products/3": () => ({ body: { product: old } }),
    ...extra,
  });
}
const row = (id: number) => document.querySelector<HTMLElement>(`tr[data-row="${id}"]`)!;
const panel = (name = "상품 정보") => screen.findByRole("complementary", { name });
const field = (name: string) => screen.findByLabelText(name);
const noPanel = () => waitFor(() => expect(screen.queryByRole("complementary", { name: /상품 (정보|추가)/ })).not.toBeInTheDocument());

describe("상품 목록과 판", () => {
  it("들어오면 찾기 칸에 커서, ↓·Enter로 열고 Esc로 닫으면 그 줄로 돌아온다. 주소에 남는다", async () => {
    const user = userEvent.setup();
    routes();
    const { router } = renderApp("/products");
    await screen.findByText("쌀 10kg");
    expect(screen.getByLabelText("상품 찾기")).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/products/2"));
    expect(await field("상품 이름")).toHaveValue("김치 소분 500g");
    await waitFor(() => expect(screen.getByLabelText("상품 이름")).toHaveFocus());
    expect(screen.getByText(/등록 2026\. 12\. 18\. 10:12/)).toBeInTheDocument();
    // 좁아진 표는 등록일을 뺀다
    expect(screen.queryByRole("columnheader", { name: /등록일/ })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    await noPanel();
    expect(router.state.location.pathname).toBe("/products");
    await waitFor(() => expect(row(2)).toHaveFocus());
  });

  it("뒤로 가기로 닫히고, 판을 연 채 상품을 바꿔도 뒤로 가기 한 번이면 닫힌다", async () => {
    const user = userEvent.setup();
    routes();
    const { router } = renderApp("/");
    await screen.findByRole("navigation", { name: "메뉴" });
    await act(() => router.navigate("/products"));
    await user.click(await screen.findByText("쌀 10kg"));
    await panel();
    await user.click(screen.getByText("김치 소분 500g"));
    await waitFor(() => expect(router.state.location.pathname).toBe("/products/2"));
    await act(() => router.navigate(-1));
    await noPanel();
    expect(router.state.location.pathname).toBe("/products");
    // 닫기 단추로 닫아도 기록이 늘지 않는다(한 번 더 뒤로 가면 앞 화면)
    await user.click(screen.getByText("쌀 10kg"));
    await panel();
    await user.click(screen.getByRole("button", { name: "닫기" }));
    await noPanel();
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/");
  });

  it("판이 열린 동안 ↑↓로 훑으면 판이 따라 바뀌고 초점은 표에 남는다. Enter로 칸에 들어간다", async () => {
    const user = userEvent.setup();
    routes();
    const { router } = renderApp("/products/1");
    await waitFor(async () => expect(await field("상품 이름")).toHaveValue("쌀 10kg"));
    act(() => row(1).focus());
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/products/2"));
    await waitFor(() => expect(screen.getByLabelText("상품 이름")).toHaveValue("김치 소분 500g"));
    expect(row(2)).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByLabelText("상품 이름")).toHaveFocus());
  });

  it("고친 채로 다른 상품·뒤로 가기·다른 화면으로 가려 하면 판 아래에서 묻는다", async () => {
    const user = userEvent.setup();
    routes({ "GET /api/category-policies/board": () => ({ body: { version: "p", categories: [] } }) });
    const { router } = renderApp("/products");
    await user.click(await screen.findByText("쌀 10kg"));
    const price = await field("점수");
    await waitFor(() => expect(price).toHaveValue("6"));
    await user.clear(price);
    await user.type(price, "5.5");

    await act(() => router.navigate(-1));
    let ask = await screen.findByRole("group", { name: "고친 내용을 버릴까요?" });
    expect(within(ask).getByText("점수를 고쳤어요. 저장하지 않으면 사라져요.")).toBeInTheDocument();
    expect(within(ask).getByRole("button", { name: "버리고 닫기" })).toBeInTheDocument();
    expect(within(ask).getByRole("button", { name: "계속 고치기" })).toHaveFocus();
    // Esc는 계속 고치기
    await user.keyboard("{Escape}");
    await waitFor(() => expect(price).toHaveFocus());
    expect(router.state.location.pathname).toBe("/products/1");
    expect(price).toHaveValue("5.5");

    await user.click(screen.getByText("김치 소분 500g"));
    ask = await screen.findByRole("group", { name: "고친 내용을 버릴까요?" });
    expect(within(ask).getByRole("button", { name: "버리고 그 상품 열기" })).toBeInTheDocument();
    await user.click(within(ask).getByRole("button", { name: "계속 고치기" }));

    await user.click(screen.getByRole("tab", { name: "분류 정책" }));
    ask = await screen.findByRole("group", { name: "고친 내용을 버릴까요?" });
    await user.click(within(ask).getByRole("button", { name: "버리고 이동" }));
    await waitFor(() => expect(router.state.location.search).toBe("?tab=policies"));
    expect(await screen.findByText("분류가 있는 상품이 아직 없어요")).toBeInTheDocument();
  });

  it("묻는 사이 고친 것을 되돌려 적으면 띠만 걷히고 판은 그대로다", async () => {
    const user = userEvent.setup();
    routes();
    const { router } = renderApp("/products/1");
    const price = await field("점수");
    await waitFor(() => expect(price).toHaveValue("6"));
    for (const go of [() => user.click(screen.getByText("김치 소분 500g")), () => user.keyboard("{Escape}")]) {
      await user.type(price, "0");
      await go();
      await screen.findByRole("group", { name: "고친 내용을 버릴까요?" });
      await user.type(price, "{Backspace}");
      await waitFor(() => expect(screen.queryByRole("group", { name: "고친 내용을 버릴까요?" })).not.toBeInTheDocument());
      expect(router.state.location.pathname).toBe("/products/1");
      expect(price).toHaveFocus();
    }
  });

  it("띠가 뜬 채 옆 줄의 다른 화면을 누르면 초점은 다시 「계속 고치기」로 온다", async () => {
    const user = userEvent.setup();
    routes();
    renderApp("/products/1");
    const price = await field("점수");
    await waitFor(() => expect(price).toHaveValue("6"));
    await user.type(price, ".5");
    await user.keyboard("{Escape}");
    const ask = await screen.findByRole("group", { name: "고친 내용을 버릴까요?" });
    await user.click(screen.getByRole("link", { name: /고객/ }));
    expect(await within(ask).findByRole("button", { name: "버리고 이동" })).toBeInTheDocument();
    expect(within(ask).getByRole("button", { name: "계속 고치기" })).toHaveFocus();
  });

  it("열 폭은 글 길이로 정하지 않고, 판이 열려도 남는 칸들은 폭이 그대로다", async () => {
    const user = userEvent.setup();
    routes();
    renderApp("/products");
    await screen.findByText("쌀 10kg");
    const table = screen.getByRole("table", { name: "상품 목록" });
    /** 표가 놓인 자리의 폭(px)에서 그 열의 폭 클래스. 자리 폭 조건은 큰 것이 이긴다. */
    const widthsAt = (px: number) =>
      within(table)
        .getAllByRole("columnheader")
        .map((th) => {
          const all = [...th.className.matchAll(/(?:@min-\[(\d+)px\]:)?w-(\S+)/g)].map((m) => ({ from: Number(m[1] ?? 0), w: m[2]! }));
          return all.filter((x) => x.from <= px).sort((x, y) => y.from - x.from)[0]?.w ?? "auto";
        });
    expect(table).toHaveClass("table-fixed");
    // FHD에서 옆 줄을 편 폭.
    const wide = widthsAt(1644);
    expect(wide).toEqual(["[440px]", "[190px]", "[130px]", "auto", "[160px]"]);
    // 1366px에서 옆 줄을 편 폭: 바코드와 '가게용'이 한 줄에 들어갈 자리가 있고, 남는 자리는 이름이 갖는다.
    expect(widthsAt(1090)).toEqual(["auto", "[140px]", "[96px]", "[212px]", "[136px]"]);
    await user.click(screen.getByText("쌀 10kg"));
    await panel();
    expect(widthsAt(1024)).toEqual(wide.slice(0, 4));
  });

  it("저장하면 판이 닫히고 그 줄에 초점이 간다. 다시 열면 새 판(version)으로 저장하고, 실패하면 닫지 않는다", async () => {
    const user = userEvent.setup();
    let now = rice;
    let fail = false;
    const { calls } = routes({
      "GET /api/products/1": () => ({ body: { product: now } }),
      "PATCH /api/products/1": (init) => {
        const b = JSON.parse(String(init!.body));
        if (fail) return { status: 500, body: { error: "INTERNAL", message: "서버에 문제가 생겼어요." } };
        now = { ...now, ...b.product, version: `${b.version}+` };
        const { id, name, category, price, barcode } = now;
        return { body: { product: { id, name, category, price, barcode }, version: now.version } };
      },
    });
    renderApp("/products/1");
    let price = await field("점수");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect((await screen.findAllByText("바뀐 내용이 없어요.")).length).toBeGreaterThan(0);
    expect(calls.some((c) => c.init?.method === "PATCH")).toBe(false);
    for (const v of ["5", "4"]) {
      await user.clear(price);
      await user.type(price, v);
      await user.keyboard("{Control>}{Enter}{/Control}");
      await waitFor(() => expect(now.price).toBe(Number(v)));
      await noPanel();
      await waitFor(() => expect(row(1)).toHaveFocus());
      await user.keyboard("{Enter}");
      price = await field("점수");
      await waitFor(() => expect(price).toHaveValue(v));
    }
    expect(calls.filter((c) => c.init?.method === "PATCH").map((c) => JSON.parse(String(c.init!.body)).version)).toEqual(["v1", "v1+"]);
    // 저장하지 못하면 적은 내용 그대로 열려 있다
    fail = true;
    await user.clear(price);
    await user.type(price, "3");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(calls.filter((c) => c.init?.method === "PATCH")).toHaveLength(3));
    await waitFor(() => expect(screen.getByRole("button", { name: "저장" })).not.toHaveAttribute("aria-busy"));
    expect(price).toHaveValue("3");
  });

  it("불러오지 못한 상품과 모르는 주소를 알린다", async () => {
    routes({ "GET /api/products/7": () => ({ status: 404, body: { error: "PRODUCT_NOT_FOUND", message: "상품을 찾지 못했어요." } }) });
    const { router } = renderApp("/products/7");
    expect(await screen.findByText("상품을 찾지 못했어요")).toBeInTheDocument();
    await act(() => router.navigate("/products/nope"));
    expect(await screen.findByText("없는 화면이에요")).toBeInTheDocument();
  });
});

describe("초점과 새로 받기", () => {
  it("이미 열린 상품의 줄을 다시 누르거나 Enter를 누르면 초점이 칸으로 간다", async () => {
    const user = userEvent.setup();
    routes();
    renderApp("/products");
    await user.click(await screen.findByText("쌀 10kg"));
    const name = await field("상품 이름");
    await waitFor(() => expect(name).toHaveFocus());
    act(() => row(1).focus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(name).toHaveFocus());
    act(() => screen.getByLabelText("상품 찾기").focus());
    await user.click(screen.getByText("쌀 10kg"));
    await waitFor(() => expect(name).toHaveFocus());
  });

  it("고친 채 ↑↓로 가던 상품을 버리고 열면 초점은 새 판의 칸으로 간다", async () => {
    const user = userEvent.setup();
    routes();
    const { router } = renderApp("/products/1");
    await waitFor(async () => expect(await field("점수")).toHaveValue("6"));
    await user.type(screen.getByLabelText("점수"), "5");
    act(() => row(1).focus());
    await user.keyboard("{ArrowDown}");
    await user.click(await screen.findByRole("button", { name: "버리고 그 상품 열기" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/products/2"));
    await waitFor(() => expect(screen.getByLabelText("상품 이름")).toHaveValue("김치 소분 500g"));
    await waitFor(() => expect(screen.getByLabelText("상품 이름")).toHaveFocus());
  });

  it("↑↓로 지나가기만 한 상품은 받지 않고, 멈춘 줄만 연다", async () => {
    const user = userEvent.setup();
    const { calls } = routes();
    const { router } = renderApp("/products/1");
    await waitFor(async () => expect(await field("상품 이름")).toHaveValue("쌀 10kg"));
    act(() => row(1).focus());
    await user.keyboard("{ArrowDown}{ArrowDown}");
    await waitFor(() => expect(screen.getByLabelText("상품 이름")).toHaveValue("반찬 세트"));
    expect(row(3)).toHaveFocus();
    expect(calls.some((c) => c.url === "/api/products/2")).toBe(false);
    // 옮기자마자 닫으면 다시 열리지 않는다
    await user.keyboard("{ArrowUp}{Escape}");
    await noPanel();
    await new Promise((r) => setTimeout(r, 200));
    expect(router.state.location.pathname).toBe("/products");
  });

  it("저장한 줄이 거르기에서 빠지면 초점은 그 자리에 온 줄로 간다", async () => {
    const user = userEvent.setup();
    let saved = false;
    const url = `/api/products?category=${encodeURIComponent("신선")}`;
    routes({
      [`GET ${url}`]: () => ({ body: page(saved ? [old] : [kimchi, old]) }),
      "PATCH /api/products/2": () => {
        saved = true;
        return { body: { product: { ...kimchi, category: "반찬" }, version: "v2" } };
      },
    });
    renderApp(`/products?category=${encodeURIComponent("신선")}`);
    await user.click(await screen.findByText("김치 소분 500g"));
    const category = await within(await panel()).findByLabelText(/^분류/);
    await user.clear(category);
    await user.type(category, "반찬");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await noPanel();
    await waitFor(() => expect(row(2)).not.toBeInTheDocument());
    expect(row(3)).toHaveFocus();
  });

  it("지우기 창을 취소하면 초점은 「상품 지우기」로 돌아온다", async () => {
    const user = userEvent.setup();
    routes();
    renderApp("/products/1");
    const button = await screen.findByRole("button", { name: "상품 지우기" });
    await user.click(button);
    await screen.findByRole("alertdialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("다른 자리에서 먼저 고쳤으면 새로 불러올 때까지 저장을 막는다. 지우려다 알게 돼도 새로 불러올 수 있다", async () => {
    const user = userEvent.setup();
    let now = rice;
    const stale = { status: 409, body: { error: "STALE", message: "먼저 고쳤어요." } };
    const { calls } = routes({
      "GET /api/products/1": () => ({ body: { product: now } }),
      "PATCH /api/products/1": () => stale,
      "POST /api/products/1/delete": () => stale,
    });
    renderApp("/products/1");
    const price = await field("점수");
    await waitFor(() => expect(price).toHaveValue("6"));
    now = prod({ price: 7, version: "v2" });
    await user.type(price, "5");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await user.click(await screen.findByRole("button", { name: "새 정보 불러오기" }));
    await waitFor(() => expect(screen.getByLabelText("점수")).toHaveValue("7"));
    // 저장이 막힌 동안에는 단추가 꺼져 있고 단축키로도 다시 보내지 않는다
    now = prod({ price: 8, version: "v3" });
    await user.type(screen.getByLabelText("점수"), "5");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await screen.findByRole("button", { name: "새 정보 불러오기" });
    expect(screen.getByRole("button", { name: "저장" })).toBeDisabled();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(calls.filter((c) => c.init?.method === "PATCH")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "새 정보 불러오기" }));
    await waitFor(() => expect(screen.getByLabelText("점수")).toHaveValue("8"));

    now = prod({ price: 9, version: "v4" });
    await user.click(screen.getByRole("button", { name: "상품 지우기" }));
    const ask = await screen.findByRole("alertdialog");
    await user.click(within(ask).getByRole("button", { name: "상품 지우기" }));
    expect(await within(ask).findByText("먼저 고쳤어요.")).toBeInTheDocument();
    await user.click(within(ask).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "새 정보 불러오기" })).toHaveFocus());
  });
});

describe("바코드 필수와 가게용 바코드", () => {
  it("목록에 가게용·바코드 없음 꼬리표, 바코드 없음만 거르고, 다 정리하면 알리고 전체 목록으로", async () => {
    const user = userEvent.setup();
    let fixed = false;
    routes({
      "GET /api/products": () => ({ body: page([rice, kimchi, { ...old, barcode: fixed ? STORE2 : null }], { missingBarcodes: fixed ? 0 : 1 }) }),
      "GET /api/products?nobc=1&sort=created&dir=asc": () => ({ body: fixed ? page([]) : page([old], { missingBarcodes: 1 }) }),
      "POST /api/products/store-barcode": () => ({ body: { barcode: STORE2 } }),
      "PATCH /api/products/3": () => {
        fixed = true;
        return { body: { product: { id: 3, name: old.name, category: old.category, price: 3, barcode: STORE2 }, version: "v2" } };
      },
    });
    const { router } = renderApp("/products");
    await screen.findByText("쌀 10kg");
    expect(within(row(2)).getByText("가게용")).toBeInTheDocument();
    expect(within(row(1)).queryByText("가게용")).not.toBeInTheDocument();
    expect(within(row(3)).getByText("바코드 없음")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "바코드 없음 1" }));
    await waitFor(() => expect(router.state.location.search).toBe("?nobc=1&sort=created&dir=asc"));
    expect(await screen.findByText(/이제 바코드가 꼭 있어야 저장돼요/)).toBeInTheDocument();
    expect(await screen.findByText("바코드 없는 상품 1개")).toBeInTheDocument();
    await user.click(screen.getByText("반찬 세트"));

    // 바코드 칸이 빨갛게 비어 있고, 넣어야 저장된다
    const barcode = await field("바코드");
    expect(barcode).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("바코드를 찍거나 바코드 만들기를 눌러 주세요.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "저장" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "바코드 만들기" }));
    await waitFor(() => expect(barcode).toHaveValue(STORE2));
    await user.click(screen.getByRole("button", { name: "저장" }));
    expect((await screen.findAllByText("바코드 없는 상품을 모두 정리했어요.")).length).toBeGreaterThan(0);
    await waitFor(() => expect(router.state.location.search).toBe(""));
    await waitFor(() => expect(screen.queryByRole("button", { name: /바코드 없음/ })).not.toBeInTheDocument());
  });

  it("추가할 때 바코드를 만들면 안내가 뜨고 커서는 다음 빈 칸으로, 비워 두면 저장되지 않는다", async () => {
    const user = userEvent.setup();
    const { calls } = routes({ "POST /api/products/store-barcode": () => ({ body: { barcode: STORE2 } }) });
    renderApp("/products/new");
    await user.type(await field("상품 이름"), "콩나물 소분");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(screen.getByText("점수를 적어 주세요.")).toBeInTheDocument();
    expect(screen.getByText("바코드를 찍거나 바코드 만들기를 눌러 주세요.")).toBeInTheDocument();
    expect(screen.getByLabelText("점수")).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "바코드 만들기" }));
    expect(await screen.findByText("가게 안에서만 쓰는 번호예요. 시중 상품·등록된 바코드와 겹치지 않아요.")).toBeInTheDocument();
    expect(screen.getByLabelText("바코드")).toHaveValue(STORE2);
    await waitFor(() => expect(screen.getByLabelText("점수")).toHaveFocus());
    expect(calls.some((c) => c.init?.method === "POST" && c.url === "/api/products")).toBe(false);
    // 번호를 고치면 안내는 사라지고, 끝 숫자가 틀리면 알린다
    await user.clear(screen.getByLabelText("바코드"));
    await user.type(screen.getByLabelText("바코드"), "2000000000023");
    expect(screen.queryByText(/가게 안에서만 쓰는 번호예요/)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("점수"), "1");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(screen.getByText("바코드 끝 숫자(검사 숫자)가 맞지 않아요. 다시 찍어 주세요.")).toBeInTheDocument();
  });

  it("번호를 기다리는 사이 바코드를 찍었으면 늦게 온 번호로 덮지 않는다", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    routes({
      "POST /api/products/store-barcode": async () => {
        await gate;
        return { body: { barcode: STORE2 } };
      },
    });
    renderApp("/products/new");
    await field("상품 이름");
    await user.click(screen.getByRole("button", { name: "바코드 만들기" }));
    await user.type(screen.getByLabelText("바코드"), MAKER);
    release();
    await waitFor(() => expect(screen.getByRole("button", { name: "바코드 만들기" })).not.toHaveAttribute("aria-busy"));
    expect(screen.getByLabelText("바코드")).toHaveValue(MAKER);
  });

  it("빈 추가 판을 열고 바로 찍은 바코드는 이름 칸이 아니라 바코드 칸으로 간다", async () => {
    const user = userEvent.setup();
    routes();
    renderApp("/products/new");
    const name = await field("상품 이름");
    await waitFor(() => expect(name).toHaveFocus());
    await user.keyboard(`${MAKER}{Enter}`);
    expect(screen.getByLabelText("바코드")).toHaveValue(MAKER);
    expect(name).toHaveValue("");
    expect(name).toHaveFocus();
    expect(screen.getByText("바코드를 읽었어요. 상품 이름과 점수를 적어 주세요.")).toBeInTheDocument();
  });

  it("바코드가 겹쳤다는 띠에서 버리고 그 상품을 연다", async () => {
    const user = userEvent.setup();
    routes({
      "POST /api/products": () => ({
        status: 409,
        body: { error: "BARCODE_EXISTS", message: "이미 등록된 바코드예요.", details: { product: { id: 2, name: kimchi.name, category: "신선", price: 2, barcode: STORE, createdAt: kimchi.createdAt } } },
      }),
    });
    const { router } = renderApp("/products/new");
    await user.type(await field("상품 이름"), "김치");
    await user.type(screen.getByLabelText("점수"), "2");
    await user.type(screen.getByLabelText("바코드"), STORE);
    await user.keyboard("{Control>}{Enter}{/Control}");
    const bar = await screen.findByRole("group", { name: "이 바코드는 ‘김치 소분 500g’ 상품이 쓰고 있어요" });
    expect(within(bar).getByText("김치 소분 500g · 신선 · 2점 · 등록 2026. 12. 18.")).toBeInTheDocument();
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("button", { name: "버리고 그 상품 열기" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/products/2"));
    await waitFor(() => expect(screen.getByLabelText("상품 이름")).toHaveValue("김치 소분 500g"));
  });
});

describe("상품 지우기", () => {
  it("묻는 사이 다른 자리에서 고치면, 물었던 판으로 보내 서버가 막게 한다", async () => {
    const user = userEvent.setup();
    let now = rice;
    const { calls } = routes({
      "GET /api/products/1": () => ({ body: { product: now } }),
      "POST /api/products/1/delete": () => ({ status: 409, body: { error: "STALE", message: "먼저 고쳤어요." } }),
    });
    renderApp("/products/1");
    await waitFor(async () => expect(await field("상품 이름")).toHaveValue("쌀 10kg"));
    await user.click(screen.getByRole("button", { name: "상품 지우기" }));
    const dialog = await screen.findByRole("alertdialog", { name: "쌀 10kg 상품을 지울까요?" });
    now = prod({ name: "쌀 20kg", version: "v2" });
    act(() => void window.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(document.querySelector<HTMLInputElement>("input[value='쌀 20kg']")).not.toBeNull());
    expect(dialog).toHaveAccessibleName("쌀 10kg 상품을 지울까요?");
    await user.click(within(dialog).getByRole("button", { name: "상품 지우기" }));
    expect(await within(dialog).findByText("먼저 고쳤어요.")).toBeInTheDocument();
    expect(JSON.parse(String(calls.find((c) => c.init?.method === "POST")!.init!.body))).toEqual({ version: "v1" });
  });
});

describe("바코드 인쇄", () => {
  const many = Array.from({ length: 26 }, (_, i) => ({ id: 100 + i, name: `소분 ${i + 1}호`, category: "", price: 1, barcode: i % 2 ? STORE : STORE2 }));

  it("모두 골라진 채로 열리고, 찾기·고르기·장 수가 맞고, Ctrl+P로 인쇄한다", async () => {
    const user = userEvent.setup();
    const print = vi.fn();
    vi.stubGlobal("print", print);
    routes({ "GET /api/products/store-barcodes": () => ({ body: { products: many } }) });
    const { router } = renderApp("/products");
    await screen.findByText("쌀 10kg");
    await user.click(screen.getByRole("button", { name: "바코드 인쇄" }));
    expect(await screen.findByText("고른 바코드 26개 · A4 2장 · 한 장에 24칸(3×8)")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "인쇄" })).toHaveFocus());
    const preview = screen.getByRole("region", { name: "인쇄 미리 보기" });
    expect(within(preview).getAllByRole("group")).toHaveLength(2);
    expect(within(preview).getAllByRole("img")).toHaveLength(26);
    // 종이에 찍히는 사본도 같은 수
    expect(document.querySelectorAll("body > .desk > .print-sheets svg")).toHaveLength(26);

    // 찾기 칸에서 ↓로 들어가 ↑↓·Space로 뺀다
    await user.click(screen.getByLabelText("상품 찾기"));
    await user.keyboard("{ArrowDown}{ArrowDown} ");
    expect(screen.getByRole("checkbox", { name: /소분 2호/ })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /소분 2호/ })).toHaveFocus();
    expect(screen.getByText("가게용 바코드 26개 · 고른 것 25개")).toBeInTheDocument();
    // 다시 고르면 고른 순서대로 맨 뒤로 간다
    await user.keyboard(" ");
    const labels = () => within(preview).getAllByRole("img").map((x) => x.parentElement!.querySelector("b")!.textContent);
    expect(labels().at(-1)).toBe("소분 2호");

    // 거른 동안의 모두 고르기는 보이는 것만
    await user.type(screen.getByLabelText("상품 찾기"), "26호");
    await user.click(screen.getByRole("checkbox", { name: "모두 고르기" }));
    expect(screen.getByText("가게용 바코드 26개 · 고른 것 25개")).toBeInTheDocument();
    // 앱의 × 로 지우면 커서는 찾기 칸에 남는다.
    await user.click(screen.getByRole("button", { name: "찾는 말 지우기" }));
    expect(screen.getByLabelText("상품 찾기")).toHaveValue("");
    expect(screen.getByLabelText("상품 찾기")).toHaveFocus();

    await user.keyboard("{Control>}p{/Control}");
    expect(print).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("checkbox", { name: "모두 고르기" }));
    await user.click(screen.getByRole("checkbox", { name: "모두 고르기" }));
    expect(screen.getByText("인쇄할 바코드를 왼쪽에서 골라 주세요.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "인쇄" })).toBeDisabled();
    await user.keyboard("{Control>}p{/Control}");
    expect(print).toHaveBeenCalledTimes(1);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/products"));
    await waitFor(() => expect(screen.getByRole("button", { name: "바코드 인쇄" })).toHaveFocus());
    expect(document.querySelector(".print-sheets")).toBeNull();
  });

  it("초성으로도 찾고, 「ㅅ」을 막 친 동안에는 목록을 비우지 않는다(#104)", async () => {
    const user = userEvent.setup();
    const two = [{ ...many[0]!, name: "신 라면" }, { ...many[1]!, name: "두유" }];
    routes({ "GET /api/products/store-barcodes": () => ({ body: { products: two } }) });
    renderApp("/products/print-barcodes");
    const box = await screen.findByLabelText("상품 찾기");
    await screen.findByRole("checkbox", { name: /신 라면/ });
    await user.type(box, "ㅅ");
    expect(screen.getAllByRole("checkbox", { name: /신 라면|두유/ })).toHaveLength(2);
    await user.type(box, "ㄹㅁ");
    expect(screen.getByRole("checkbox", { name: /신 라면/ })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /두유/ })).not.toBeInTheDocument();
  });

  it("번호가 겹치는 상품은 빼고, 정리하는 곳을 알려 준다", async () => {
    routes({ "GET /api/products/store-barcodes": () => ({ body: { products: many.slice(0, 1), duplicates: 2 } }) });
    renderApp("/products/print-barcodes");
    expect(await screen.findByText(/바코드가 겹치는 상품 2개는 뺐어요/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "겹친 상품 정리하기" })).toHaveAttribute("href", "/products?dup=1");
  });

  it("가게용 바코드가 없으면 상품 추가를 권한다", async () => {
    const user = userEvent.setup();
    routes({ "GET /api/products/store-barcodes": () => ({ body: { products: [] } }) });
    const { router } = renderApp("/products/print-barcodes");
    expect(await screen.findByText("아직 만든 바코드가 없어요")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "상품 추가" }));
    await panel("상품 추가");
    expect(router.state.location.pathname).toBe("/products/new");
  });
});

describe("전체 찾기에서 연 상품", () => {
  it("고친 것이 있으면 새로 고침·창 닫기를 브라우저가 묻는다", async () => {
    const user = userEvent.setup();
    routes({
      "GET /api/customers?q=%EC%8C%80": () => ({ body: { customers: [], total: 0, page: 1, pageSize: 50 } }),
      "GET /api/products/search?q=%EC%8C%80": () => ({ body: { products: [rice] } }),
    });
    renderApp("/products");
    await screen.findByText("쌀 10kg");
    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByRole("combobox", { name: "고객 · 상품 · 화면 찾기" }), "쌀");
    await screen.findByRole("option", { name: /쌀 10kg/ });
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "상품 정보" });
    await user.type(await within(dialog).findByLabelText("점수"), "5");
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });

  it("다른 화면 위에 판으로 뜨고, 고친 채 닫으면 묻고, 닫으면 원래 칸으로 돌아간다", async () => {
    const user = userEvent.setup();
    routes({
      "GET /api/customers?q=%EC%8C%80": () => ({ body: { customers: [], total: 0, page: 1, pageSize: 50 } }),
      "GET /api/products/search?q=%EC%8C%80": () => ({ body: { products: [rice] } }),
    });
    const { router } = renderApp("/products/2");
    await waitFor(async () => expect(await field("상품 이름")).toHaveValue("김치 소분 500g"));
    screen.getByLabelText("점수").focus();
    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByRole("combobox", { name: "고객 · 상품 · 화면 찾기" }), "쌀");
    await screen.findByRole("option", { name: /쌀 10kg/ });
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "상품 정보" });
    const price = await within(dialog).findByLabelText("점수");
    await waitFor(() => expect(within(dialog).getByLabelText("상품 이름")).toHaveFocus());
    await user.clear(price);
    await user.type(price, "5");
    await user.keyboard("{Escape}");
    const ask = await within(dialog).findByRole("group", { name: "고친 내용을 버릴까요?" });
    await user.click(within(ask).getByRole("button", { name: "버리고 닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // 아래 판은 그대로이고 초점도 그 칸으로
    expect(router.state.location.pathname).toBe("/products/2");
    await waitFor(() => expect(screen.getByLabelText("점수")).toHaveFocus());
    expect(screen.getByLabelText("점수")).toHaveValue("2");
  });

  it("고치던 판이 있는데 찾기로 다른 화면을 고르면, 판에서 묻고 초점은 그 단추에 있다", async () => {
    const user = userEvent.setup();
    routes({
      "GET /api/customers?q=%EA%B8%B0%EB%A1%9D": () => ({ body: { customers: [], total: 0, page: 1, pageSize: 50 } }),
      "GET /api/products/search?q=%EA%B8%B0%EB%A1%9D": () => ({ body: { products: [] } }),
    });
    const { router } = renderApp("/products/1");
    await user.type(await field("점수"), "5");
    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByRole("combobox", { name: "고객 · 상품 · 화면 찾기" }), "기록");
    await waitFor(() => expect(screen.getAllByRole("option")[0]).toHaveTextContent("기록 › 제공 내역"));
    await user.click(screen.getAllByRole("option")[0]!);
    const ask = await screen.findByRole("group", { name: "고친 내용을 버릴까요?" });
    await new Promise((r) => setTimeout(r, 30));
    expect(within(ask).getByRole("button", { name: "계속 고치기" })).toHaveFocus();
    expect(router.state.location.pathname).toBe("/products/1");
  });
});

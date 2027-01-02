import { act, cleanup, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PolicyBoard, ProductImportPreview, ProductPage, ProductView } from "../../api/products";
import { writeSheet } from "../../lib/xlsx";
import { mockFetch } from "../../test/fetchMock";
import { me } from "../../test/fixtures";
import { stubAnimate, stubDialogStyles } from "../../test/motion";
import { renderApp } from "../../test/render";

// 모두 지어낸 가짜 데이터. 바코드는 200으로 시작하는 매장 내부용 번호.
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const B1 = "2000000000015";
const B2 = "2000000000022";

const prod = (over: Partial<ProductView> = {}): ProductView => ({
  id: 1,
  name: "쌀 10kg",
  category: "곡류",
  price: 5,
  barcode: B1,
  createdAt: "2026-12-01T01:00:00.000Z",
  version: "v1",
  duplicateBarcode: false,
  ...over,
});
const page = (products: ProductView[], duplicateBarcodes = 0, over: Partial<ProductPage> = {}): ProductPage => ({
  products,
  total: products.length,
  page: 1,
  pageSize: 50,
  duplicateBarcodes,
  duplicateBarcodeCodes: duplicateBarcodes / 2,
  missingBarcodes: 0,
  ...over,
});
/** 오른쪽 판. */
const panel = (name: string) => screen.findByRole("complementary", { name });
const openRow = async (user: ReturnType<typeof userEvent.setup>, name: string) => user.click(await screen.findByText(name));
const row = (id: number) => document.querySelector<HTMLElement>(`tr[data-row="${id}"]`);

async function toastShown(text: string) {
  expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
}

const staffMe = () => me({ user: { id: 2, displayName: "이사무", role: "staff", status: "active" } });

function routes(extra: Parameters<typeof mockFetch>[0] = {}, who = me()) {
  return mockFetch({
    "GET /api/me": () => ({ body: who }),
    "GET /api/admin/summary": () => ({ body: { pendingApprovals: 0, openNotifications: 0 } }),
    "GET /api/products/categories": () => ({ body: { categories: ["곡류", "면류"] } }),
    "GET /api/products": () =>
      ({
        body: page(
          [
            prod(),
            prod({ id: 2, name: "두부", category: "", price: 1.5, barcode: B2, duplicateBarcode: true }),
            prod({ id: 3, name: "옛 두부", category: "", price: 1.5, barcode: B2, duplicateBarcode: true }),
          ],
          2,
        ),
      }),
    ...extra,
  });
}

describe("상품 목록", () => {
  it("분류 없음·바코드 겹침을 보여 주고, 거르면 주소와 요청이 바뀐다", async () => {
    const user = userEvent.setup();
    const { calls } = routes({
      "GET /api/products?category=%EB%A9%B4%EB%A5%98": () => ({ body: page([prod({ id: 4, name: "라면", category: "면류", price: 1 })]) }),
      "GET /api/products?dup=1&sort=barcode&dir=asc": () => ({ body: page([], 2) }),
    });
    const { router } = renderApp("/products");
    const table = await screen.findByRole("table", { name: "상품 목록" });
    expect(await within(table).findByText("쌀 10kg")).toBeInTheDocument();
    expect(within(table).getAllByText("겹침")).toHaveLength(2);
    expect(within(table).getAllByText("1.5점")).toHaveLength(2);
    expect(within(table).getAllByText("2026. 12. 1.")).toHaveLength(3);

    await user.selectOptions(screen.getByLabelText("분류 필터"), "면류");
    await waitFor(() => expect(router.state.location.search).toBe("?category=%EB%A9%B4%EB%A5%98"));
    expect(await within(table).findByText("라면")).toBeInTheDocument();

    // 분류 정책 탭에 다녀와도 거르기가 남는다
    await user.click(screen.getByRole("tab", { name: "분류 정책" }));
    await waitFor(() => expect(router.state.location.search).toBe("?category=%EB%A9%B4%EB%A5%98&tab=policies"));
    await user.click(screen.getByRole("tab", { name: "상품" }));
    await waitFor(() => expect(router.state.location.search).toBe("?category=%EB%A9%B4%EB%A5%98"));
    expect(screen.getByLabelText("분류 필터")).toHaveValue("면류");

    await user.selectOptions(screen.getByLabelText("분류 필터"), "모든 분류");
    await user.click(await screen.findByRole("button", { name: /바코드 겹침/ }));
    await waitFor(() => expect(router.state.location.search).toBe("?dup=1&sort=barcode&dir=asc"));
    expect(calls.some((c) => c.url === "/api/products?dup=1&sort=barcode&dir=asc")).toBe(true);
  });

  it("새로 찾는 동안 앞의 빈 결과에 새 낱말을 붙여 '없어요'라고 하지 않는다", async () => {
    const user = userEvent.setup();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    routes({
      "GET /api/products?q=zz": () => ({ body: page([]) }),
      "GET /api/products?q=%EB%9D%BC%EB%A9%B4": async () => {
        await gate;
        return { body: page([prod({ id: 4, name: "라면" })]) };
      },
    });
    const { router } = renderApp("/products?q=zz");
    expect(await screen.findByText(/^‘zz’.* 찾은 상품이 없어요$/)).toBeInTheDocument();
    const q = screen.getByLabelText("상품 찾기");
    await user.clear(q);
    await user.type(q, "라면");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(router.state.location.search).toBe("?q=%EB%9D%BC%EB%A9%B4"));
    expect(screen.queryByText(/‘라면’/)).not.toBeInTheDocument();
    release();
    expect(await screen.findByText("라면")).toBeInTheDocument();
  });

  describe("다른 PC에서 등록한 뒤 같은 바코드를 다시 찍으면(#97)", () => {
    const NEW = "8800000000013";
    const none = new RegExp(`^‘${NEW}’.* 찾은 상품이 없어요$`);
    /** 없는 바코드를 한 번 찍은 화면. register로 다른 PC에서 등록한다. */
    async function missed(reply: () => ReturnType<Parameters<typeof mockFetch>[0][string]> | null = () => null) {
      const user = userEvent.setup();
      let there = false;
      const { calls } = routes({
        [`GET /api/products?q=${NEW}`]: () => reply() ?? { body: page(there ? [prod({ id: 4, name: "라면", barcode: NEW })] : []) },
      });
      renderApp("/products");
      await screen.findByText("쌀 10kg");
      const box = screen.getByRole("searchbox", { name: "상품 찾기" });
      await user.type(box, `${NEW}{Enter}`);
      expect(await screen.findByText(none)).toBeInTheDocument();
      const asked = () => calls.filter((c) => c.url === `/api/products?q=${NEW}`).length;
      return { user, box, asked, register: () => (there = true) };
    }

    it("서버에서 새로 받아 바로 보인다. 누르고 있어도 한 번만 받는다", async () => {
      const { user, box, asked, register } = await missed();
      expect(asked()).toBe(1);
      register();
      // 앞의 바코드가 골라져 있어 덮어쓰인다.
      await user.keyboard(`${NEW}{Enter}`);
      expect(box).toHaveValue(NEW);
      expect(await screen.findByText("라면")).toBeInTheDocument();
      expect(asked()).toBe(2);
      fireEvent.keyDown(box, { key: "Enter", repeat: true });
      expect(asked()).toBe(2);
    });

    it("찾는 말을 지웠다가 바로 다시 찍어도 옛 답을 보이지 않는다", async () => {
      const { user, asked, register } = await missed();
      await user.click(screen.getByRole("button", { name: "찾는 말 지우기" }));
      expect(await screen.findByText("쌀 10kg")).toBeInTheDocument();
      register();
      const seen: boolean[] = [];
      const watch = new MutationObserver(() => seen.push(screen.queryByText(none) !== null));
      watch.observe(document.body, { subtree: true, childList: true, characterData: true });
      await user.keyboard(`${NEW}{Enter}`);
      expect(await screen.findByText("라면")).toBeInTheDocument();
      watch.disconnect();
      expect(seen).not.toContain(true);
      expect(asked()).toBe(2);
    });

    it("다시 찾는 동안 가는 줄이 흐르고, 받지 못하면 없다고 하지 않는다", async () => {
      let next: (() => Promise<{ status: number; body: unknown }>) | null = null;
      let release = () => {};
      const gate = new Promise<void>((r) => (release = r));
      const { user } = await missed(() => next?.() ?? null);
      next = async () => (await gate, { status: 409, body: { error: "BUSY", message: "잠깐" } });
      expect(screen.queryByRole("status", { name: "새로 불러오는 중" })).not.toBeInTheDocument();
      await user.keyboard("{Enter}");
      expect(await screen.findByRole("status", { name: "새로 불러오는 중" })).toBeInTheDocument();
      expect(screen.getByText(none)).toBeInTheDocument();
      release();
      expect(await screen.findByText("상품 목록을 불러오지 못했어요")).toBeInTheDocument();
      expect(screen.queryByText(none)).not.toBeInTheDocument();
    });
  });

  it("분류를 건 채 찾은 상품이 없으면 찾던 말은 두고 분류만 풀 수 있다", async () => {
    const user = userEvent.setup();
    const q = `q=${encodeURIComponent("두유")}`;
    const category = `category=${encodeURIComponent("간식")}`;
    routes({
      [`GET /api/products?${q}&${category}`]: () => ({ body: page([]) }),
      [`GET /api/products?${q}`]: () => ({ body: page([prod({ name: "두유 190ml" })]) }),
      [`GET /api/products?q=zz`]: () => ({ body: page([]) }),
    });
    const { router } = renderApp(`/products?${q}&${category}`);
    await user.click(await screen.findByRole("button", { name: "필터 해제" }));
    expect(await screen.findByText("두유 190ml")).toBeInTheDocument();
    expect(router.state.location.search).toBe(`?${q}`);
    expect(screen.getByRole("searchbox", { name: "상품 찾기" })).toHaveValue("두유");
    // 거른 것이 없으면 필터 이야기를 하지 않는다
    await act(() => router.navigate("/products?q=zz"));
    expect(await screen.findByText(/다른 낱말로 찾아보세요/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "필터 해제" })).not.toBeInTheDocument();
  });

  it("다시 받지 못해도 보이던 목록은 그대로 둔다", async () => {
    let fail = false;
    routes({ "GET /api/products": () => (fail ? { status: 500, body: { error: "INTERNAL", message: "x" } } : { body: page([prod()]) }) });
    const { qc } = renderApp("/products");
    await screen.findByText("쌀 10kg");
    fail = true;
    await act(() => qc.refetchQueries({ queryKey: ["products", "list"] }));
    await waitFor(() => expect(qc.isFetching()).toBe(0));
    expect(screen.getByText("쌀 10kg")).toBeInTheDocument();
    expect(screen.queryByText("상품 목록을 불러오지 못했어요")).not.toBeInTheDocument();
  });

  it("엑셀 파일을 자리 밖에 놓아도 브라우저가 앱을 떠나 그 파일을 열지 않는다", async () => {
    routes();
    renderApp("/products/import");
    const heading = await screen.findByRole("heading", { name: "엑셀로 상품 올리기" });
    const e = createEvent.drop(heading);
    fireEvent(heading, e);
    expect(e.defaultPrevented).toBe(true);
  });

  it("고치면 불러온 판으로 저장하고, 바코드가 겹치면 그 상품을 알려 준다", async () => {
    const user = userEvent.setup();
    let n = 0;
    const { calls } = routes({
      "GET /api/products/1": () => ({ body: { product: prod() } }),
      "GET /api/products/2": () => ({ body: { product: prod({ id: 2, name: "두부", barcode: B2, version: "v2" }) } }),
      "PATCH /api/products/1": () =>
        ++n === 1
          ? { status: 409, body: { error: "BARCODE_EXISTS", message: "이미 등록된 바코드예요.", details: { product: { id: 2, name: "두부", category: "", price: 1.5, barcode: B2 } } } }
          : { body: { product: prod({ price: 4.5 }), version: "v2" } },
    });
    renderApp("/products");
    await openRow(user, "쌀 10kg");
    const dialog = await panel("상품 정보");
    const price = await within(dialog).findByLabelText("점수");
    await user.clear(price);
    await user.type(price, "4.3");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(await within(dialog).findByText("0.5점 단위로 적어 주세요.")).toBeInTheDocument();
    expect(calls.some((c) => c.init?.method === "PATCH")).toBe(false);

    await user.clear(price);
    await user.type(price, "4.5");
    const barcode = within(dialog).getByLabelText("바코드");
    await user.clear(barcode);
    await user.type(barcode, B2);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(await within(dialog).findByText("이 바코드는 ‘두부’ 상품이 쓰고 있어요")).toBeInTheDocument();
    expect(within(dialog).getByText("이미 다른 상품이 쓰는 바코드예요.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "그 상품 열기" })).toHaveFocus();
    // 고친 내용이 있으면 그 상품을 열기 전에 묻는다(그 자리의 띠에서)
    await user.click(within(dialog).getByRole("button", { name: "그 상품 열기" }));
    const ask = within(dialog).getByRole("group", { name: "적은 내용을 버리고 그 상품을 열까요?" });
    expect(within(ask).getByRole("button", { name: "버리고 그 상품 열기" })).toBeInTheDocument();
    expect(within(ask).getByRole("button", { name: "계속 고치기" })).toHaveFocus();
    await user.click(within(ask).getByRole("button", { name: "계속 고치기" }));
    await waitFor(() => expect(barcode).toHaveFocus());
    expect(calls.some((c) => c.url === "/api/products/2")).toBe(false);

    await user.clear(barcode);
    await user.type(barcode, B1);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await toastShown("상품을 저장했어요.");
    const patches = calls.filter((c) => c.init?.method === "PATCH").map((c) => JSON.parse(String(c.init!.body)));
    expect(patches[1]).toEqual({ version: "v1", product: { name: "쌀 10kg", category: "곡류", price: 4.5, barcode: B1 } });
  });

  it("점수만 고치면 옛 분류 글자(겹친 띄어쓰기)를 그대로 보낸다", async () => {
    const user = userEvent.setup();
    const { calls } = routes({
      "GET /api/products/1": () => ({ body: { product: prod({ name: "쌀  10kg", category: "곡  류" }) } }),
      "PATCH /api/products/1": () => ({ body: { product: prod({ name: "쌀  10kg", category: "곡  류", price: 6 }), version: "v2" } }),
    });
    renderApp("/products");
    await openRow(user, "쌀 10kg");
    const dialog = await panel("상품 정보");
    const price = await within(dialog).findByLabelText("점수");
    await user.clear(price);
    await user.type(price, "6");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await toastShown("상품을 저장했어요.");
    const patch = calls.find((c) => c.init?.method === "PATCH")!;
    expect(JSON.parse(String(patch.init!.body)).product).toEqual({ name: "쌀  10kg", category: "곡  류", price: 6, barcode: B1 });
  });

  it("새 정보를 받아 오는 동안에는 입력·저장을 막고, 받아 온 판으로 채운다", async () => {
    const user = userEvent.setup();
    let gets = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { calls } = routes({
      "GET /api/products/1": async () => {
        if (++gets === 1) return { body: { product: prod() } };
        if (gets > 2) return { body: { product: prod({ price: 7, version: "v3" }) } };
        await gate;
        return { body: { product: prod({ price: 6, version: "v2" }) } };
      },
      "PATCH /api/products/1": (init) =>
        JSON.parse(String(init!.body)).version === "v1"
          ? { status: 409, body: { error: "STALE", message: "먼저 고쳤어요." } }
          : { body: { product: prod({ price: 7 }), version: "v3" } },
    });
    renderApp("/products");
    await openRow(user, "쌀 10kg");
    const dialog = await panel("상품 정보");
    const price = await within(dialog).findByLabelText("점수");
    await user.clear(price);
    await user.type(price, "4.5");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await user.click(await within(dialog).findByRole("button", { name: "새 정보 불러오기" }));
    // 받아 오는 중: 입력칸과 저장이 막혀 있어 적은 값이 받아 온 값에 덮이지 않는다.
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "새 정보 불러오기" })).toHaveAttribute("aria-busy", "true"));
    expect(within(dialog).getByLabelText("점수")).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "저장" })).toBeDisabled();
    await user.type(within(dialog).getByLabelText("점수"), "9");
    release();
    await waitFor(() => expect(within(dialog).getByLabelText("점수")).toHaveValue("6"));
    expect(within(dialog).getByLabelText("점수")).toBeEnabled();
    await waitFor(() => expect(within(dialog).getByLabelText("상품 이름")).toHaveFocus());
    await user.clear(within(dialog).getByLabelText("점수"));
    await user.type(within(dialog).getByLabelText("점수"), "7");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await toastShown("상품을 저장했어요.");
    const patches = calls.filter((c) => c.init?.method === "PATCH").map((c) => JSON.parse(String(c.init!.body)));
    expect(patches.map((b) => [b.version, b.product.price])).toEqual([
      ["v1", 4.5],
      ["v2", 7],
    ]);
  });

  it("담당자는 추가·고치기는 바로 되고, 지우기는 승인 요청을 보낸다", async () => {
    const user = userEvent.setup();
    const { calls } = routes(
      {
        "GET /api/products/1": () => ({ body: { product: prod() } }),
        "POST /api/products": () => ({ status: 201, body: { product: prod({ id: 9, name: "라면" }) } }),
      },
      staffMe(),
    );
    const { router } = renderApp("/products");
    await openRow(user, "쌀 10kg");
    let dialog = await panel("상품 정보");
    await within(dialog).findByLabelText("점수");
    expect(within(dialog).queryByRole("button", { name: "상품 지우기" })).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "삭제 요청" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "상품 정보" })).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "상품 추가" }));
    dialog = await panel("상품 추가");
    expect(within(dialog).getByLabelText("상품 이름")).toHaveFocus();
    // 바코드부터 찍으면 리더기의 Enter로 저장하지 않고 이름 칸으로 간다
    await user.type(within(dialog).getByLabelText("바코드"), `${B2}{Enter}`);
    expect(within(dialog).getByLabelText("상품 이름")).toHaveFocus();
    expect(calls.some((c) => c.init?.method === "POST" && c.url === "/api/products")).toBe(false);
    expect(within(dialog).getByText("바코드를 읽었어요. 상품 이름과 점수를 적어 주세요.")).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("상품 이름"), "  라면  ");
    await user.type(within(dialog).getByLabelText(/^분류/), "면류");
    await user.type(within(dialog).getByLabelText("점수"), "1");
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    await toastShown("상품을 추가했어요.");
    const post = calls.find((c) => c.init?.method === "POST" && c.url === "/api/products")!;
    expect(JSON.parse(String(post.init!.body))).toEqual({ name: "라면", category: "면류", price: 1, barcode: B2 });
    // 판은 닫힌다
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "상품 추가" })).not.toBeInTheDocument());
    expect(router.state.location.pathname).toBe("/products");
  });

  it("담당자의 지우기 승인 요청: 확인 뒤 보내고, 이미 기다리는 요청이 있으면 알린다", async () => {
    const user = userEvent.setup();
    let posts = 0;
    const { calls } = routes(
      {
        "GET /api/products/1": () => ({ body: { product: prod() } }),
        "POST /api/products/1/delete": () =>
          posts++ === 0
            ? { status: 202, body: { approval: { id: 5 } } }
            : { status: 409, body: { error: "ALREADY_REQUESTED", message: "이 상품을 지우는 승인 요청이 이미 기다리고 있어요." } },
      },
      staffMe(),
    );
    renderApp("/products");
    await openRow(user, "쌀 10kg");
    let dialog = await panel("상품 정보");
    await user.click(await within(dialog).findByRole("button", { name: "삭제 요청" }));
    let confirm = await screen.findByRole("alertdialog", { name: "쌀 10kg 상품 삭제를 요청할까요?" });
    expect(within(confirm).getByText(/책임자가 승인하면 지워져요/)).toBeInTheDocument();
    await user.click(within(confirm).getByRole("button", { name: "삭제 요청" }));
    await toastShown("승인 요청을 보냈어요. 책임자가 승인하면 지워져요.");
    expect(JSON.parse(String(calls.find((c) => c.url === "/api/products/1/delete")!.init!.body))).toEqual({ version: "v1" });
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "상품 정보" })).not.toBeInTheDocument());
    await waitFor(() => expect(row(1)).toHaveFocus());

    // 다시 보내면 서버 안내가 확인 창에 보인다
    await openRow(user, "쌀 10kg");
    dialog = await panel("상품 정보");
    await user.click(await within(dialog).findByRole("button", { name: "삭제 요청" }));
    confirm = await screen.findByRole("alertdialog", { name: "쌀 10kg 상품 삭제를 요청할까요?" });
    await user.click(within(confirm).getByRole("button", { name: "삭제 요청" }));
    expect(await within(confirm).findByText("이 상품을 지우는 승인 요청이 이미 기다리고 있어요.")).toBeInTheDocument();
    expect(within(confirm).getByRole("button", { name: "삭제 요청" })).toBeDisabled();
    await waitFor(() => expect(within(confirm).getByRole("button", { name: "닫기" })).toHaveFocus());
  });

  it("책임자는 확인 뒤 지운다", async () => {
    const user = userEvent.setup();
    const { calls } = routes({
      "GET /api/products/1": () => ({ body: { product: prod() } }),
      "POST /api/products/1/delete": () => ({ body: { deleted: 1 } }),
    });
    renderApp("/products");
    await openRow(user, "쌀 10kg");
    const dialog = await panel("상품 정보");
    await user.click(await within(dialog).findByRole("button", { name: "상품 지우기" }));
    const confirm = await screen.findByRole("alertdialog", { name: "쌀 10kg 상품을 지울까요?" });
    await user.click(within(confirm).getByRole("button", { name: "상품 지우기" }));
    await toastShown("상품을 지웠어요.");
    const del = calls.find((c) => c.url === "/api/products/1/delete")!;
    expect(JSON.parse(String(del.init!.body))).toEqual({ version: "v1" });
    // 판이 닫히고 초점은 다음 줄로
    await waitFor(() => expect(row(2)).toHaveFocus());
  });

  it("지우면 판이 없어져도 묻던 창과 가림막은 그 자리에서 이어서 옅어진다", async () => {
    const user = userEvent.setup();
    routes({
      "GET /api/products/1": () => ({ body: { product: prod() } }),
      "POST /api/products/1/delete": () => ({ body: { deleted: 1 } }),
    });
    const { played, restore } = stubAnimate();
    const css = stubDialogStyles();
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 200, 440, 200));
    try {
      renderApp("/products");
      await openRow(user, "쌀 10kg");
      await user.click(await within(await panel("상품 정보")).findByRole("button", { name: "상품 지우기" }));
      await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "상품 지우기" }));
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

  it("엑셀을 미리 보고, 바뀌는 값을 보여 준 뒤 반영한다", async () => {
    const user = userEvent.setup();
    const preview: ProductImportPreview = {
      summary: { total: 3, new: 1, update: 1, same: 0, error: 1, digest: "d1" },
      rows: [
        { row: 2, action: "update", productId: 1, values: { price: 4 }, before: { name: "쌀 10kg", price: 5 }, errors: [] },
        { row: 3, action: "new", values: { name: "라면", category: "면류", price: 1, barcode: B2 }, errors: [] },
        { row: 4, action: "error", values: {}, errors: ["바코드가 비어 있어요."] },
      ],
    };
    const { calls } = routes({
      "POST /api/products/import/preview": () => ({ body: preview }),
      "POST /api/products/import": () => ({ body: { result: { created: 1, updated: 1 } } }),
    });
    const { router } = renderApp("/products");
    await screen.findByText("쌀 10kg");
    await user.click(screen.getByRole("button", { name: "엑셀 올리기" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/products/import"));
    expect(await screen.findByRole("button", { name: "엑셀 파일 고르기" })).toHaveFocus();
    expect(screen.getByText("오류로 빼요. 바코드가 없는 상품은 상품 추가에서 바코드를 만들어 넣어 주세요.")).toBeInTheDocument();
    const bytes = writeSheet({
      sheetName: "상품",
      header: ["상품명", "분류", "점수", "바코드"],
      rows: [
        ["쌀 10kg", "곡류", "4", B1],
        ["라면", "면류", "1", B2],
        ["김", "", "1", ""],
      ],
    });
    const file = new File([bytes as BlobPart], "상품.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    await user.upload(screen.getByLabelText("상품 엑셀 파일"), file);

    // 오류가 있으면 오류 탭이 먼저 열린다
    const bad = await screen.findByRole("table", { name: "오류" });
    expect(within(bad).getByText("바코드가 비어 있어요.")).toBeInTheDocument();
    expect(within(bad).getByText("비어 있음")).toBeInTheDocument();
    expect(screen.getByText("오류 1줄은 빼고 반영해요. 고치려면 파일을 고친 뒤 다시 올려 주세요.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "2개 반영하기" })).toHaveFocus();
    await user.click(screen.getByRole("tab", { name: /고칠 상품/ }));
    const updates = await screen.findByRole("table", { name: "고칠 상품" });
    expect(within(updates).getByText("점수").closest("li")).toHaveTextContent("5점 → , 새 값 4점");
    const sent = JSON.parse(String(calls.find((c) => c.url === "/api/products/import/preview")!.init!.body));
    expect(sent.rows[0]).toEqual({ row: 2, name: "쌀 10kg", category: "곡류", price: "4", barcode: B1, broken: [] });

    await user.keyboard("{Control>}{Enter}{/Control}");
    await toastShown("새 상품 1개, 고친 상품 1개를 반영했어요.");
    const commit = JSON.parse(String(calls.find((c) => c.url === "/api/products/import")!.init!.body));
    expect(commit.expected).toEqual(preview.summary);
    await waitFor(() => expect(router.state.location.pathname).toBe("/products"));
    await waitFor(() => expect(screen.getByRole("button", { name: "엑셀 올리기" })).toHaveFocus());
  });
});

describe("분류 정책", () => {
  const board = (over: Partial<PolicyBoard> = {}): PolicyBoard => ({
    version: "pv1",
    categories: [
      { category: "곡류", products: 3, policy: { mode: "category", limit: 1, active: true } },
      { category: "면류", products: 2, policy: null },
      { category: "옛분류", products: 0, policy: { mode: "price", limit: 2, active: true } },
    ],
    ...over,
  });

  it("켜고 한도를 적고 빼고 저장하면 정책 전체를 보낸다", async () => {
    const user = userEvent.setup();
    const { calls } = routes({
      "GET /api/category-policies/board": () => ({ body: board() }),
      "PUT /api/category-policies": () => ({
        body: board({
          version: "pv2",
          categories: [
            { category: "곡류", products: 3, policy: { mode: "category", limit: 1, active: true } },
            { category: "면류", products: 2, policy: { mode: "price", limit: 3, active: true } },
          ],
        }),
      }),
    });
    renderApp("/products?tab=policies");
    const table = await screen.findByRole("table", { name: "분류 정책" });
    expect(within(table).getByText("상품 없음")).toBeInTheDocument();
    const limit = within(table).getByLabelText("면류 한 번에 줄 수 있는 개수");
    expect(limit).toBeDisabled();

    const card = table.closest(".rounded-panel")!;
    const places = card.parentElement!.childElementCount;
    await user.click(within(table).getByRole("switch", { name: "면류 정책 사용" }));
    // 저장 줄은 표 아래 줄의 자리에 보인다. 새 상자가 끼어들어 표가 줄지 않는다
    expect(card).toContainElement(screen.getByRole("button", { name: "저장" }));
    expect(card.parentElement!.childElementCount).toBe(places);
    await user.click(within(within(table).getByRole("radiogroup", { name: "면류 세는 방법" })).getByRole("radio", { name: "점수당" }));
    await user.clear(limit);
    expect(await screen.findByText("한도를 1부터 999까지 적어 주세요.")).toBeInTheDocument();
    expect(limit).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "저장" })).toBeDisabled();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(calls.some((c) => c.init?.method === "PUT")).toBe(false);

    await user.type(limit, "3");
    await user.click(within(table).getByRole("button", { name: "옛분류 정책 빼기" }));
    expect(within(table).getByText("저장하면 이 정책을 빼요.")).toBeInTheDocument();
    expect(screen.getByText(/고친 분류/)).toHaveTextContent("고친 분류 2개");
    await user.click(screen.getByRole("button", { name: "저장" }));
    await toastShown("분류 정책을 저장했어요.");
    const put = JSON.parse(String(calls.find((c) => c.init?.method === "PUT")!.init!.body));
    expect(put).toEqual({
      version: "pv1",
      policies: [
        { category: "곡류", mode: "category", limit: 1, active: true },
        { category: "면류", mode: "price", limit: 3, active: true },
      ],
    });
    await waitFor(() => expect(within(table).queryByText("옛분류")).not.toBeInTheDocument());
    expect(screen.queryByText(/고친 분류/)).not.toBeInTheDocument();
  });

  it("정책이 없던 분류를 켰다 다시 끄면 고친 것이 아니다", async () => {
    const user = userEvent.setup();
    routes({ "GET /api/category-policies/board": () => ({ body: board() }) });
    renderApp("/products?tab=policies");
    const on = await screen.findByRole("switch", { name: "면류 정책 사용" });
    await user.click(on);
    expect(screen.getByText(/고친 분류/)).toHaveTextContent("고친 분류 1개");
    await user.click(on);
    expect(screen.queryByText(/고친 분류/)).not.toBeInTheDocument();
    expect(on).toHaveFocus();
  });

  it("고치던 정책을 뺐다가 되돌리면 고치던 내용이 그대로 남는다", async () => {
    const user = userEvent.setup();
    routes({ "GET /api/category-policies/board": () => ({ body: board() }) });
    renderApp("/products?tab=policies");
    const table = await screen.findByRole("table", { name: "분류 정책" });
    const limit = within(table).getByLabelText("옛분류 한 번에 줄 수 있는 개수");
    await user.clear(limit);
    await user.type(limit, "5");
    await user.click(within(table).getByRole("button", { name: "옛분류 정책 빼기" }));
    await user.click(within(table).getByRole("button", { name: "옛분류 정책 되돌리기" }));
    expect(within(table).getByLabelText("옛분류 한 번에 줄 수 있는 개수")).toHaveValue("5");
    expect(screen.getByText(/고친 분류/)).toHaveTextContent("고친 분류 1개");
  });

  it("저장하지 않고 상품 탭으로 가려 하면 묻고, 그사이 바뀌었으면 새로 불러오게 한다", async () => {
    const user = userEvent.setup();
    routes({
      "GET /api/category-policies/board": () => ({ body: board() }),
      "PUT /api/category-policies": () => ({ status: 409, body: { error: "STALE", message: "다른 자리에서 먼저 고쳤어요." } }),
    });
    const { router } = renderApp("/products?tab=policies");
    const table = await screen.findByRole("table", { name: "분류 정책" });
    await user.click(within(table).getByRole("switch", { name: "곡류 정책 사용" }));

    await user.click(screen.getByRole("tab", { name: "상품" }));
    const ask = await screen.findByRole("alertdialog", { name: "고친 분류 정책을 버릴까요?" });
    await user.click(within(ask).getByRole("button", { name: "계속 고치기" }));
    expect(router.state.location.search).toBe("?tab=policies");

    await user.click(screen.getByRole("button", { name: "저장" }));
    expect(await screen.findByText(/다른 자리에서 분류 정책을 먼저 바꿨어요/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "새로 불러오기" }));
    await waitFor(() => expect(within(table).getByRole("switch", { name: "곡류 정책 사용" })).toBeChecked());
    await user.click(screen.getByRole("tab", { name: "상품" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("버릴지 묻는 창에서 「계속 고치기」를 누르면 초점은 고치던 칸으로 돌아온다", async () => {
    const user = userEvent.setup();
    routes({ "GET /api/category-policies/board": () => ({ body: board() }) });
    renderApp("/products?tab=policies");
    const table = await screen.findByRole("table", { name: "분류 정책" });
    const limit = within(table).getByRole("textbox", { name: "곡류 한 번에 줄 수 있는 개수" });
    await user.type(limit, "2");
    await user.click(screen.getByRole("tab", { name: "상품" }));
    await screen.findByRole("alertdialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(limit).toHaveFocus());
  });

  it("고치는 사이 다른 자리에서 바꾼 판이 새로 오면 덮어 저장하지 않고 다시 불러오게 한다", async () => {
    const user = userEvent.setup();
    let n = 0;
    const { calls } = routes({
      // 두 번째로 받을 때는 다른 자리에서 곡류 정책을 점수당으로 바꿨다.
      "GET /api/category-policies/board": () =>
        ++n === 1
          ? { body: board() }
          : {
              body: board({
                version: "pv2",
                categories: [
                  { category: "곡류", products: 3, policy: { mode: "price", limit: 1, active: true } },
                  { category: "면류", products: 2, policy: null },
                  { category: "옛분류", products: 0, policy: { mode: "price", limit: 2, active: true } },
                ],
              }),
            },
    });
    const { qc } = renderApp("/products?tab=policies");
    const table = await screen.findByRole("table", { name: "분류 정책" });
    const limit = within(table).getByRole("textbox", { name: "곡류 한 번에 줄 수 있는 개수" });
    await user.clear(limit);
    await user.type(limit, "3");
    await qc.invalidateQueries({ queryKey: ["category-policies", "board"] });
    expect(await screen.findByText(/다른 자리에서 분류 정책을 먼저 바꿨어요/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "저장" }));
    expect(calls.some((c) => c.init?.method === "PUT")).toBe(false);
  });
});

describe("분류 합치기·이름 바꾸기(#113)", () => {
  const rule = (limit: number, mode: "category" | "price" = "category", active = true) => ({ mode, limit, active });
  const board = (categories: PolicyBoard["categories"], version = "pv1"): PolicyBoard => ({ version, categories });
  const messy = () =>
    board([
      { category: "곡류", products: 3, policy: rule(1) },
      { category: "라 면", products: 1, policy: rule(3, "price") },
      { category: "라면", products: 14, policy: rule(2) },
      { category: "라면류", products: 3, policy: null },
      { category: "명절 선물", products: 0, policy: rule(1) },
      { category: "분유", products: 0, policy: rule(1, "category", false) },
    ]);
  const open = async (extra: Parameters<typeof mockFetch>[0] = {}, who = me()) => {
    const user = userEvent.setup();
    const r = routes({ "GET /api/category-policies/board": () => ({ body: messy() }), ...extra }, who);
    renderApp("/products?tab=policies");
    const table = await screen.findByRole("table", { name: "분류 정책" });
    await within(table).findByText("곡류");
    return { user, table, ...r };
  };
  const card = () => screen.getByRole("region", { name: "정리할 분류" });
  const sent = (calls: { url: string; init: RequestInit | undefined }[], method: string) => calls.filter((c) => c.init?.method === method && c.url.startsWith("/api/category-policies")).map((c) => JSON.parse(String(c.init!.body)));

  it("비슷한 분류를 한도까지 골라야 합칠 수 있고, 본 상품 수를 함께 보낸다", async () => {
    const { user, table, calls } = await open({
      "POST /api/category-policies/merge": () => ({ body: board([{ category: "곡류", products: 3, policy: rule(1) }, { category: "라면", products: 18, policy: rule(3, "price") }], "pv2") }),
    });
    expect(within(card()).getByText("라␣면")).toBeInTheDocument();
    expect(within(card()).getByText("명절␣선물")).toBeInTheDocument();
    await user.click(within(card()).getByRole("button", { name: /라면류.* 합치기$/ }));
    const ask = await screen.findByRole("alertdialog", { name: "3개 분류를 하나로 합칠까요?" });
    const name = within(ask).getByLabelText("남길 이름");
    expect(name).toHaveValue("라면");
    await waitFor(() => expect(name).toHaveFocus());
    expect(ask).toHaveTextContent("상품 4개의 분류가 바뀌어요. 이미 끝난 제공 기록의 분류 이름은 그대로예요.");
    const go = within(ask).getByRole("button", { name: "합치기" });
    expect(go).toBeDisabled();
    expect(within(ask).getAllByRole("radio").map((r) => r.closest("label")!.textContent)).toEqual(["점수당 3개까지", "분류당 2개까지", "한도 없음"]);
    await user.click(within(ask).getByRole("button", { name: "라면류" }));
    expect(name).toHaveValue("라면류");
    expect(ask).toHaveTextContent("상품 15개의 분류가 바뀌어요.");
    // 이름을 모두 지워도 적던 칸에 초점이 남는다
    await user.click(within(ask).getByRole("radio", { name: "점수당 3개까지" }));
    await user.clear(name);
    expect(go).toBeDisabled();
    expect(name).toHaveFocus();
    await user.type(name, " 라면 ");
    await user.keyboard("{Control>}{Enter}{/Control}");

    await toastShown("분류 3개를 ‘라면’ 하나로 합쳤어요.");
    expect(sent(calls, "POST")).toEqual([
      {
        version: "pv1",
        from: [
          { category: "라 면", products: 1 },
          { category: "라면", products: 14 },
          { category: "라면류", products: 3 },
        ],
        to: "라면",
        policy: rule(3, "price"),
      },
    ]);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(within(table).queryByText("라면류")).not.toBeInTheDocument();
    // 정리할 것이 없으면 칸도 없다
    expect(screen.queryByRole("region", { name: "정리할 분류" })).not.toBeInTheDocument();
  });

  it("표에서 하나를 고르면 이름 바꾸기. 이미 있는 이름을 적으면 합치기라고 알리고 한도도 고르게 한다", async () => {
    const { user, table, calls } = await open({ "POST /api/category-policies/merge": () => ({ body: messy() }) });
    const places = table.closest(".rounded-panel")!.parentElement!.childElementCount;
    await user.click(within(table).getByRole("checkbox", { name: "곡류 고르기" }));
    expect(table.closest(".rounded-panel")!.parentElement!.childElementCount).toBe(places);
    await user.click(screen.getByRole("button", { name: "이름 바꾸기" }));
    let ask = await screen.findByRole("alertdialog", { name: "분류 이름을 바꿀까요?" });
    expect(within(ask).getByRole("button", { name: "이름 바꾸기" })).toBeDisabled();
    const name = within(ask).getByLabelText("새 이름");
    await user.clear(name);
    await user.type(name, "라면류");
    ask = await screen.findByRole("alertdialog", { name: "2개 분류를 하나로 합칠까요?" });
    expect(within(ask).getByText("‘라면류’는 이미 있는 분류예요. 그 분류까지 하나로 합쳐져요.")).toBeInTheDocument();
    expect(within(ask).getByRole("button", { name: "합치기" })).toBeDisabled();
    await user.clear(name);
    await user.type(name, "쌀  잡곡");
    expect(within(ask).queryByText(/이미 있는 분류예요/)).not.toBeInTheDocument();
    await user.click(within(ask).getByRole("button", { name: "이름 바꾸기" }));
    await toastShown("분류 이름을 ‘쌀 잡곡’으로 바꿨어요.");
    expect(sent(calls, "POST")).toEqual([{ version: "pv1", from: [{ category: "곡류", products: 3 }], to: "쌀 잡곡", policy: rule(1) }]);
    expect(within(table).getByRole("checkbox", { name: "곡류 고르기" })).not.toBeChecked();
  });

  it("그사이 다른 PC에서 바꿨으면 창을 닫고 새로 불러온다", async () => {
    let n = 0;
    const { user, table } = await open({
      "GET /api/category-policies/board": () => ({ body: ++n === 1 ? messy() : board([{ category: "곡류", products: 3, policy: null }], "pv2") }),
      "POST /api/category-policies/merge": () => ({ status: 409, body: { error: "STALE", message: "다른 자리에서 먼저 고쳤어요." } }),
    });
    await user.click(within(table).getByRole("checkbox", { name: "라면 고르기" }));
    await user.click(within(table).getByRole("checkbox", { name: "라면류 고르기" }));
    await user.click(screen.getByRole("button", { name: "하나로 합치기" }));
    const ask = await screen.findByRole("alertdialog");
    await user.click(within(ask).getByRole("radio", { name: "한도 없음" }));
    await user.click(within(ask).getByRole("button", { name: "합치기" }));
    await toastShown("그사이 분류가 바뀌어 새로 불러왔어요. 다시 골라 주세요.");
    await waitFor(() => expect(within(table).queryByText("라면")).not.toBeInTheDocument());
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("상품 없는 분류는 한 번 묻고 모두 뺀다. 취소하면 초점이 누른 단추로 돌아온다", async () => {
    const { user, calls } = await open({ "PUT /api/category-policies": () => ({ body: board([{ category: "곡류", products: 3, policy: rule(1) }], "pv2") }) });
    const all = within(card()).getByRole("button", { name: "2개 모두 빼기" });
    await user.click(all);
    await screen.findByRole("alertdialog", { name: "상품이 없는 분류의 정책을 뺄까요?" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(all).toHaveFocus());
    expect(sent(calls, "PUT")).toEqual([]);
    await user.click(all);
    const ask = await screen.findByRole("alertdialog");
    expect(ask).toHaveTextContent("명절 선물, 분유 정책이 사라져요.");
    await user.click(within(ask).getByRole("button", { name: "정책 빼기" }));
    await toastShown("상품이 없는 분류 2개의 정책을 뺐어요.");
    expect(sent(calls, "PUT")[0].policies.map((p: { category: string }) => p.category)).toEqual(["곡류", "라 면", "라면"]);
  });

  it("「다른 분류예요」는 이 브라우저에 기억하고, 새 이름이 더해지면 다시 보인다", async () => {
    const { user } = await open();
    await user.click(within(card()).getByRole("button", { name: /다른 분류예요$/ }));
    expect(within(card()).queryByText("라면류")).not.toBeInTheDocument();
    cleanup();
    await open();
    expect(within(card()).queryByText("라면류")).not.toBeInTheDocument();
    cleanup();
    await open({ "GET /api/category-policies/board": () => ({ body: board([...messy().categories, { category: "컵라면", products: 1, policy: null }]) }) });
    expect(within(card()).getByText("컵라면")).toBeInTheDocument();
  });

  it("정책을 고치는 동안에는 정리할 수 없다", async () => {
    const { user, table } = await open();
    await user.click(within(table).getByRole("checkbox", { name: "라면 고르기" }));
    await user.click(within(table).getByRole("switch", { name: "곡류 정책 사용" }));
    expect(within(card()).getByText("고친 내용을 저장하거나 버린 뒤에 정리할 수 있어요.")).toBeInTheDocument();
    expect(within(card()).getByRole("button", { name: "2개 모두 빼기" })).toBeDisabled();
    expect(within(table).getByRole("checkbox", { name: "곡류 고르기" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "이름 바꾸기" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "고친 내용 버리기" }));
    expect(screen.getByRole("button", { name: "이름 바꾸기" })).toBeEnabled();
    await user.keyboard("{Escape}");
    expect(within(table).getByRole("checkbox", { name: "라면 고르기" })).not.toBeChecked();
  });

  it("빈칸만 다른 이름을 표에서도 가려 보고 고를 수 있다", async () => {
    const two = board([{ category: "곡류", products: 3, policy: null }, { category: "라면", products: 2, policy: null }, { category: "라면 ", products: 1, policy: null }, { category: " 라면", products: 1, policy: null }, { category: "라면  ", products: 1, policy: null }]);
    const { user, table } = await open({ "GET /api/category-policies/board": () => ({ body: two }) });
    expect(["라면␣", "␣라면", "라면␣␣"].every((t) => within(table).getByText(t))).toBe(true);
    await user.click(within(table).getByRole("checkbox", { name: "라면 빈칸 고르기" }));
    expect(within(table).getByRole("checkbox", { name: "빈칸 라면 고르기" })).not.toBeChecked();
    expect(within(table).getByRole("checkbox", { name: "라면 빈칸 빈칸 고르기" })).not.toBeChecked();
    expect(within(table).getByRole("checkbox", { name: "라면 고르기" })).not.toBeChecked();
  });

  it("담당자에게는 지금처럼 표만 보인다", async () => {
    const { table } = await open({}, staffMe());
    expect(screen.queryByRole("region", { name: "정리할 분류" })).not.toBeInTheDocument();
    expect(within(table).queryByRole("checkbox")).not.toBeInTheDocument();
    expect(within(table).getAllByRole("button", { name: /정책 빼기$/ })).toHaveLength(2);
  });
});

describe("비슷한 분류가 있는 새 분류(#113)", () => {
  it("상품 추가: 저장하기 전에 한 번 묻고, 그대로 한 번 더 누르면 추가한다", async () => {
    const user = userEvent.setup();
    const { calls } = routes({ "POST /api/products": () => ({ status: 201, body: { product: prod({ id: 9 }) } }) });
    renderApp("/products/new");
    const side = within(await panel("상품 추가"));
    await user.type(side.getByLabelText("상품 이름"), "메밀면");
    await user.type(side.getByLabelText("점수"), "1");
    await user.type(side.getByLabelText("바코드"), B2);
    await user.type(side.getByLabelText(/^분류/), "면");
    const posted = () => calls.filter((c) => c.url === "/api/products" && c.init?.method === "POST");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(side.getByText(/‘면’은 아직 없는 분류예요. 있는 분류: 면류\./)).toBeInTheDocument();
    expect(side.getByLabelText(/^분류/)).toHaveFocus();
    expect(posted()).toHaveLength(0);
    // 고치면 물음이 사라진다
    await user.type(side.getByLabelText(/^분류/), "류");
    expect(side.queryByText(/아직 없는 분류예요/)).not.toBeInTheDocument();
    await user.keyboard("{Backspace}{Control>}{Enter}{/Control}");
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(JSON.parse(String(posted()[0]!.init!.body)).category).toBe("면");
  });

  it("상품 추가: 있는 이름에 빈칸이 더 들어 있으면 새 이름이 된다고 묻는다", async () => {
    const user = userEvent.setup();
    const { calls } = routes({ "GET /api/products/categories": () => ({ body: { categories: ["라면 "] } }) });
    renderApp("/products/new");
    const side = within(await panel("상품 추가"));
    await user.type(side.getByLabelText("상품 이름"), "컵라면");
    await user.type(side.getByLabelText("점수"), "1");
    await user.type(side.getByLabelText("바코드"), B2);
    await user.type(side.getByLabelText(/^분류/), "라면");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(await side.findByText(/‘라면’은 아직 없는 분류예요. 있는 분류: 라면␣\./)).toBeInTheDocument();
    expect(calls.some((c) => c.init?.method === "POST" && c.url === "/api/products")).toBe(false);
  });

  it("상품 추가: 분류 목록을 받지 못했으면 견줄 수 없다고 알리고 묻는다. 그사이 받으면 물음도 바뀐다", async () => {
    const user = userEvent.setup();
    let down = true;
    const { calls } = routes({ "GET /api/products/categories": () => (down ? { status: 500, body: { error: "SERVER_ERROR", message: "서버 오류" } } : { body: { categories: ["라면류"] } }) });
    const { qc } = renderApp("/products/new");
    const side = within(await panel("상품 추가"));
    await user.type(side.getByLabelText("상품 이름"), "컵라면");
    await user.type(side.getByLabelText("점수"), "1");
    await user.type(side.getByLabelText("바코드"), B2);
    await user.type(side.getByLabelText(/^분류/), "라면");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(await side.findByText(/분류 목록을 받지 못해, ‘라면’이 이미 있는 분류인지 확인하지 못했어요\./)).toBeInTheDocument();
    const posted = () => calls.filter((c) => c.init?.method === "POST" && c.url === "/api/products");
    expect(posted()).toHaveLength(0);
    down = false;
    await act(() => qc.refetchQueries());
    expect(await side.findByText(/‘라면’은 아직 없는 분류예요. 있는 분류: 라면류\./)).toBeInTheDocument();
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(posted()).toHaveLength(1));
  });

  it("상품 고치기: 분류를 그대로 두거나 비슷한 것이 없으면 묻지 않는다", async () => {
    const user = userEvent.setup();
    const old = prod({ category: "면  류" });
    const { calls } = routes({
      "GET /api/products": () => ({ body: page([old]) }),
      "GET /api/products/1": () => ({ body: { product: old } }),
      "PATCH /api/products/1": () => ({ body: { product: old, version: "v2" } }),
    });
    renderApp("/products/1");
    let side = within(await panel("상품 정보"));
    const patched = () => calls.filter((c) => c.init?.method === "PATCH").map((c) => JSON.parse(String(c.init!.body)).product);
    await user.type(await side.findByLabelText("점수"), ".5");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(patched()).toHaveLength(1));
    expect(patched()[0].category).toBe("면  류");

    await openRow(user, "쌀 10kg");
    side = within(await panel("상품 정보"));
    await user.clear(await side.findByLabelText(/^분류/));
    await user.type(side.getByLabelText(/^분류/), "간식");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(patched()).toHaveLength(2));
    expect(patched()[1].category).toBe("간식");
  });
});

describe("상품 탭의 초성 찾기(#104)", () => {
  it("초성이 든 말은 서버에 초성으로도 묻는다. 전체 찾기의 더 보기로 열었으면 묻지 않는다", async () => {
    const user = userEvent.setup();
    const { calls } = routes({ "GET /api/products?q=*": () => ({ body: page([prod({ name: "신 라면" })]) }) });
    renderApp(`/products?q=${encodeURIComponent("ㅇㅇ")}&literal=1`);
    await screen.findByText("신 라면");
    expect(calls.map((c) => c.url)).toContain(`/api/products?q=${encodeURIComponent("ㅇㅇ")}`);
    const box = screen.getByRole("searchbox", { name: "상품 찾기" });
    await user.clear(box);
    await user.type(box, "ㅅㄹㅁ{Enter}");
    await waitFor(() => expect(calls.map((c) => c.url)).toContain(`/api/products?q=${encodeURIComponent("ㅅㄹㅁ")}&chosung=1`));
  });
});

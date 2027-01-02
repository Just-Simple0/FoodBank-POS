import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProductView } from "../../api/products";
import { mockFetch } from "../../test/fetchMock";
import { me } from "../../test/fixtures";
import { stubGlow } from "../../test/motion";
import { renderApp } from "../../test/render";

// 모두 지어낸 가짜 데이터.
let glow: ReturnType<typeof stubGlow> | null = null;
afterEach(() => {
  glow?.restore();
  glow = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const [A, B, C, D] = ["2000000000015", "2000000000022", "2000000000039", "2000000000046"] as const;
const TUNA = "8800000001012";
const prod = (id: number, name: string, barcode: string): ProductView => ({ id, name, category: "통조림", price: 1.5, barcode, createdAt: "2026-12-18T01:12:00.000Z", version: "v1", duplicateBarcode: false });
const tuna = prod(1, "참치캔", TUNA);
const listed = (products: ProductView[]) => ({ products, total: products.length, page: 1, pageSize: 50, duplicateBarcodes: 0, duplicateBarcodeCodes: 0, missingBarcodes: 0 });
type Sent = { name: string; barcode: string };

function routes(extra: Parameters<typeof mockFetch>[0] = {}) {
  return mockFetch({
    "GET /api/me": () => ({ body: me() }),
    "GET /api/admin/summary": () => ({ body: { pendingApprovals: 0, openNotifications: 0 } }),
    "GET /api/products/categories": () => ({ body: { categories: ["신선", "통조림"] } }),
    "GET /api/products": () => ({ body: listed([tuna]) }),
    "GET /api/category-policies/board": () => ({ body: { version: "p", categories: [] } }),
    "POST /api/products/batch/check": (init) => ({
      body: {
        rows: (JSON.parse(String(init!.body)).products as Sent[]).map((p) => ({ barcodeOwner: p.barcode === TUNA ? tuna : null, sameName: p.name === "참치캔" ? tuna : null })),
      },
    }),
    ...extra,
  });
}
const side = () => within(document.querySelector<HTMLElement>("aside.side-panel")!);
const input = (name: string) => side().getByLabelText<HTMLInputElement>(name === "분류" ? /^분류/ : name);
const pills = () => within(screen.getByRole("list", { name: /적어 둔/ }));
const rows = () => within(screen.getByRole("list", { name: "점검할 상품" })).getAllByRole("listitem");
const ALT_ENTER = "{Alt>}{Enter}{/Alt}";
const CTRL_ENTER = "{Control>}{Enter}{/Control}";
const posts = (calls: { url: string; init: RequestInit | undefined }[], url: string) => calls.filter((c) => c.url === url && c.init?.method === "POST").map((c) => JSON.parse(String(c.init!.body)));

async function open(path = "/products/new") {
  const user = userEvent.setup();
  const r = renderApp(path);
  await screen.findByRole("complementary", { name: "상품 추가" });
  await waitFor(() => expect(input("상품 이름")).toHaveFocus());
  return { user, ...r };
}
/** 이름 칸에 커서가 있을 때부터 키보드만으로 한 건을 적고 쌓는다. 바코드는 리더기처럼 끝에 Enter. */
async function jot(user: ReturnType<typeof userEvent.setup>, name: string, price: string, barcode: string, category = "") {
  await user.keyboard(`${name}{Enter}${category}{Enter}${price}{Enter}${barcode}{Enter}`);
  await user.keyboard(ALT_ENTER);
}

describe("상품 여러 개 이어서 추가(#38)", () => {
  it("키보드만으로 쌓고 점검하고 한 번에 추가한다. 분류는 앞과 같게 남고, 끝나면 새 상품이 맨 위에서 초록으로 물든다", async () => {
    glow = stubGlow();
    let saved = false;
    const { calls } = routes({
      "GET /api/products": () => ({ body: listed(saved ? [prod(12, "깍두기", B), tuna, prod(11, "콩나물", A)] : [tuna]) }),
      "GET /api/products?first=11%2C12": () => ({ body: listed([prod(12, "깍두기", B), prod(11, "콩나물", A), tuna]) }),
      "POST /api/products/batch": () => {
        saved = true;
        return { status: 201, body: { ids: [11, 12] } };
      },
    });
    const { user, router } = await open();
    expect(screen.getByRole("button", { name: "추가" })).toBeInTheDocument();
    // 리더기의 Enter는 쌓지 않는다
    await user.keyboard(`콩나물{Enter}신선{Enter}1{Enter}${A}{Enter}`);
    expect(screen.queryByRole("list", { name: /적어 둔/ })).not.toBeInTheDocument();
    await user.keyboard(ALT_ENTER);
    expect(pills().getAllByRole("listitem")).toHaveLength(1);
    expect(input("상품 이름")).toHaveFocus();
    expect(input("상품 이름")).toHaveValue("");
    expect(input("바코드")).toHaveValue("");
    expect(input("분류")).toHaveValue("신선");
    expect(screen.getByText("앞과 같게")).toBeInTheDocument();
    // 지금 칸이 비어 있으면 빼고 센다
    expect(screen.getByRole("button", { name: "1건 점검하기" })).toBeInTheDocument();
    await user.keyboard("깍두기{Enter}{Enter}2");
    expect(screen.getByRole("button", { name: "2건 점검하기" })).toBeInTheDocument();
    await user.type(input("분류"), "!");
    expect(screen.queryByText("앞과 같게")).not.toBeInTheDocument();
    await user.type(input("바코드"), B);
    await user.keyboard(CTRL_ENTER);
    // 비슷한 분류가 있는 새 분류라 한 번 묻는다. 그대로 한 번 더 누르면 지나간다
    expect(screen.getByText(/‘신선!’은\(는\) 아직 없는 분류예요. 있는 분류: 신선\./)).toBeInTheDocument();
    expect(input("분류")).toHaveFocus();
    await user.keyboard(CTRL_ENTER);

    // 점검: 지금 적던 것까지. 처음 커서는 주 단추
    await screen.findByRole("complementary", { name: "추가할 상품 점검" });
    expect(rows()).toHaveLength(2);
    const go = screen.getByRole("button", { name: "2건 추가" });
    await waitFor(() => expect(go).toHaveFocus());
    expect(screen.getByText("좋아요 2")).toBeInTheDocument();
    await user.keyboard(CTRL_ENTER);
    expect((await screen.findAllByText("상품 2개를 추가했어요.")).length).toBeGreaterThan(0);
    await waitFor(() => expect(router.state.location.pathname).toBe("/products"));
    const sent = posts(calls, "/api/products/batch");
    expect(sent).toHaveLength(1);
    expect(sent[0].products).toEqual([
      { name: "콩나물", category: "신선", price: 1, barcode: A },
      { name: "깍두기", category: "신선!", price: 2, barcode: B },
    ]);
    await waitFor(() => expect(glow!.ids()).toEqual(["11", "12"]));
    expect(calls.some((c) => c.url === "/api/products?first=11%2C12")).toBe(true);
    await waitFor(() => expect(screen.getByRole("button", { name: "상품 추가" })).toHaveFocus());
  });

  it("「하나 더」는 빈 칸·형식만 보고, 틀리면 쌓지 않고 그 칸으로 간다", async () => {
    routes();
    const { user } = await open();
    await user.keyboard(`콩나물{Enter}{Enter}{Enter}${A}`);
    await user.click(screen.getByRole("button", { name: "하나 더" }));
    expect(screen.getByText("점수를 적어 주세요.")).toBeInTheDocument();
    expect(input("점수")).toHaveFocus();
    expect(screen.queryByRole("list", { name: /적어 둔/ })).not.toBeInTheDocument();
  });

  it("알약은 Shift+Tab으로 가서 Delete·×로 바로 빼고 되돌린다. 초점은 옆 알약으로, 다 빼면 이름 칸으로", async () => {
    routes();
    const { user } = await open();
    await jot(user, "가지", "1", A);
    await jot(user, "나물", "1", B);
    await jot(user, "다시마", "1", C);
    await user.tab({ shift: true });
    const pill = (name: string) => pills().getByRole("button", { name: new RegExp(`${name}$`) });
    expect(pill("다시마")).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(pill("나물")).toHaveFocus();
    await user.keyboard("{Delete}");
    expect(pill("다시마")).toHaveFocus();
    expect(pills().getAllByRole("listitem")).toHaveLength(2);
    await user.click(await screen.findByRole("button", { name: "되돌리기" }));
    expect(pills().getAllByRole("listitem").map((li) => li.textContent)).toEqual(["1가지", "2나물", "3다시마"]);
    // 초점은 되돌리기를 누르기 전 자리로 돌아온다
    expect(pill("다시마")).toHaveFocus();
    await user.keyboard("{Backspace}");
    expect(pill("나물")).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "가지 빼기" }));
    expect(pill("나물")).toHaveFocus();
    await user.keyboard("{Delete}");
    expect(screen.queryByRole("list", { name: /적어 둔/ })).not.toBeInTheDocument();
    expect(input("상품 이름")).toHaveFocus();
    expect(screen.getByRole("button", { name: "추가" })).toBeInTheDocument();
  });

  it("알약을 불러와 고치면 같은 자리로 돌아간다. 적던 것이 있으면 먼저 묻고, 처음 커서는 「계속 적기」", async () => {
    routes();
    const { user } = await open();
    await jot(user, "가지", "1", A);
    await jot(user, "나물", "1", B);
    await user.keyboard("밀가루");
    await user.click(pills().getByRole("button", { name: /가지$/ }));
    const ask = screen.getByRole("group", { name: "‘가지’를 불러올까요?" });
    expect(within(ask).getByText("아래 칸에 적던 ‘밀가루’ 내용이 사라져요.")).toBeInTheDocument();
    expect(within(ask).getByRole("button", { name: "계속 적기" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(input("상품 이름")).toHaveValue("밀가루");
    await waitFor(() => expect(input("상품 이름")).toHaveFocus());
    await user.click(pills().getByRole("button", { name: /가지$/ }));
    await user.click(screen.getByRole("button", { name: "지우고 불러오기" }));

    await screen.findByRole("complementary", { name: "적어 둔 상품 고치기" });
    expect(screen.getByText("1번째 상품이에요. 고치면 같은 자리로 돌아가요.")).toBeInTheDocument();
    expect(input("상품 이름")).toHaveValue("가지");
    expect(screen.queryByRole("button", { name: "하나 더" })).not.toBeInTheDocument();
    await waitFor(() => expect(input("상품 이름")).toHaveFocus());
    await user.keyboard("전");
    await user.keyboard(CTRL_ENTER);
    expect(pills().getAllByRole("listitem").map((li) => li.textContent)).toEqual(["1가지전", "2나물"]);
    expect(input("상품 이름")).toHaveValue("");

    // 적던 것이 없으면 바로 불러오고, Esc는 고치지 않기
    await user.click(pills().getByRole("button", { name: /나물$/ }));
    expect(input("상품 이름")).toHaveValue("나물");
    await user.type(input("상품 이름"), "x");
    await user.keyboard("{Escape}");
    expect(input("상품 이름")).toHaveValue("");
    expect(pills().getAllByRole("listitem")[1]).toHaveTextContent("2나물");
  });

  it("점검: 오류가 있으면 막고 그 줄로 간다. Enter로 그 자리에서 고치고, Delete로 빼면 추가할 수 있다", async () => {
    const { calls } = routes({ "POST /api/products/batch": () => ({ status: 201, body: { ids: [11, 12] } }) });
    const { user } = await open();
    await jot(user, "참치캔", "1", A);
    await jot(user, "밀가루", "2", TUNA);
    await jot(user, "현미", "3", B);
    await user.keyboard("보리");
    await user.keyboard(CTRL_ENTER);
    await screen.findByText("‘참치캔’이 쓰는 바코드예요. 다시 찍거나 바코드 만들기를 눌러 주세요.");
    expect(screen.getByText(/이름이 같은 상품이 이미 있어요\(바코드 끝 1012\)/)).toBeInTheDocument();
    expect(screen.getByText("오류 2")).toBeInTheDocument();
    expect(screen.getByText("살펴볼 것 1")).toBeInTheDocument();
    expect(screen.getByText("좋아요 1")).toBeInTheDocument();
    expect(screen.getByText("오류 2건을 고치거나 빼면 추가할 수 있어요.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "4건 추가" })).toBeDisabled();
    await user.keyboard(CTRL_ENTER);
    expect(posts(calls, "/api/products/batch")).toHaveLength(0);

    // 첫 오류가 견준 뒤에 나타나면 그 줄로 옮겨 온다. 어디에 있든 ↑↓로 옮긴다
    act(() => rows()[3]!.focus());
    await user.keyboard("{Delete}");
    await waitFor(() => expect(rows()[2]).toHaveFocus());
    await user.keyboard("{ArrowUp}");
    expect(rows()[1]).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByText("2번째 상품 고치기")).toBeInTheDocument();
    expect(input("바코드")).toHaveFocus();
    expect(screen.getByRole("button", { name: "3건 추가" })).toBeDisabled();
    expect(screen.getByText("고치는 줄을 닫으면 추가할 수 있어요.")).toBeInTheDocument();
    // Esc는 그 줄만 닫는다
    await user.keyboard("{Escape}");
    expect(rows()[1]).toHaveFocus();
    await user.keyboard("{Enter}");
    // 남의 바코드를 그대로 두면 고치기를 끝낼 수 없다
    await user.keyboard(CTRL_ENTER);
    expect(screen.getByText("2번째 상품 고치기")).toBeInTheDocument();
    expect(input("바코드")).toHaveFocus();
    await user.clear(input("바코드"));
    await user.keyboard(CTRL_ENTER);
    expect(screen.getByText("바코드를 찍거나 바코드 만들기를 눌러 주세요.")).toBeInTheDocument();
    await user.keyboard(`${C}{Enter}`);
    await user.keyboard(CTRL_ENTER);
    const go = screen.getByRole("button", { name: "3건 추가" });
    await waitFor(() => expect(go).toHaveFocus());
    expect(screen.getByText("살펴볼 것이 있는 줄도 그대로 추가돼요.")).toBeInTheDocument();
    await user.keyboard(CTRL_ENTER);
    await waitFor(() => expect(posts(calls, "/api/products/batch")).toHaveLength(1));
    expect(posts(calls, "/api/products/batch")[0].products.map((p: Sent) => [p.name, p.barcode])).toEqual([["참치캔", A], ["밀가루", C], ["현미", B]]);
  });

  it("점검에서 모두 좋아요라 초점이 추가 단추에 있어도 ↑↓로 줄에 들어간다", async () => {
    routes();
    const { user } = await open();
    await jot(user, "가지", "1", A);
    await jot(user, "나물", "1", B);
    await user.keyboard(CTRL_ENTER);
    await waitFor(() => expect(screen.getByRole("button", { name: "2건 추가" })).toHaveFocus());
    await user.keyboard("{ArrowUp}");
    expect(rows()[1]).toHaveFocus();
    await user.keyboard("{Delete}");
    expect(rows()).toHaveLength(1);
    act(() => screen.getByRole("button", { name: "1건 추가" }).focus());
    await user.keyboard("{ArrowDown}");
    expect(rows()[0]).toHaveFocus();
  });

  it("저장하는 사이 바코드를 빼앗겼으면 점검에 남아 그 줄을 오류로 보여 준다", async () => {
    let taken = false;
    routes({
      "POST /api/products/batch/check": (init) => ({
        body: { rows: (JSON.parse(String(init!.body)).products as Sent[]).map((p) => ({ barcodeOwner: taken && p.barcode === B ? tuna : null, sameName: null })) },
      }),
      "POST /api/products/batch": () => {
        taken = true;
        return { status: 409, body: { error: "BATCH_BLOCKED", message: "살펴볼 줄이 있어서 아직 하나도 저장하지 않았어요.", details: { rows: [{ row: 2, code: "BARCODE_EXISTS", product: tuna }] } } };
      },
    });
    const { user, router } = await open();
    await jot(user, "가지", "1", A);
    await jot(user, "나물", "1", B);
    await user.keyboard(CTRL_ENTER);
    const go = await screen.findByRole("button", { name: "2건 추가" });
    await waitFor(() => expect(go).toHaveFocus());
    await user.keyboard(CTRL_ENTER);
    await screen.findByText("‘참치캔’이 쓰는 바코드예요. 다시 찍거나 바코드 만들기를 눌러 주세요.");
    expect((await screen.findAllByText("살펴볼 줄이 있어서 아직 하나도 저장하지 않았어요.")).length).toBeGreaterThan(0);
    await waitFor(() => expect(rows()[1]).toHaveFocus());
    expect(go).toBeDisabled();
    expect(router.state.location.pathname).toBe("/products/new");
    // 사이에 줄표만 넣은 것은 같은 바코드다. 고친 것으로 보고 돌려놓지 않는다.
    await user.keyboard("{Enter}");
    const code = input("바코드");
    await user.clear(code);
    await user.type(code, `${B.slice(0, 3)}-${B.slice(3)}`);
    await user.click(side().getByRole("button", { name: "고치기 끝" }));
    expect(side().getByRole("button", { name: "고치기 끝" })).toBeInTheDocument();
    expect(code).toHaveFocus();
  });

  it("답을 못 받으면 같은 요청 번호로 다시 보내고, 두 번 누름은 한 번만 보낸다", async () => {
    let n = 0;
    let fail = () => {};
    const { calls } = routes({
      "POST /api/products/batch": () => (++n === 1 ? new Promise((_, no) => (fail = () => no(new TypeError("끊김")))) : { status: 201, body: { ids: [11] } }),
    });
    const { user, router } = await open();
    await jot(user, "가지", "1", A);
    await user.keyboard(CTRL_ENTER);
    const go = await screen.findByRole("button", { name: "1건 추가" });
    await waitFor(() => expect(go).toHaveFocus());
    await user.keyboard(CTRL_ENTER);
    await user.keyboard(CTRL_ENTER);
    await user.click(go);
    // 저장하는 동안에는 닫히지도, 적는 곳으로 가지도, 줄이 빠지지도 않는다
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "가지 빼기" }));
    await user.click(side().getByRole("button", { name: "닫기" }));
    expect(rows()).toHaveLength(1);
    expect(n).toBe(1);
    const asked = posts(calls, "/api/products/batch/check").length;
    act(() => fail());
    expect(await screen.findByText(/^저장됐는지 아직 몰라요\./)).toBeInTheDocument();
    // 결과를 알 때까지는 빼거나 고치거나 적는 곳으로 갈 수 없다(고쳐서 새 번호로 보내면 겹친다)
    rows()[0]!.focus();
    await user.keyboard("{Delete}{Enter}{Escape}");
    expect(rows()).toHaveLength(1);
    expect(screen.queryByText("1번째 상품 고치기")).not.toBeInTheDocument();
    for (const name of ["가지 빼기", "가지 고치기"]) expect(screen.getByRole("button", { name })).toBeDisabled();
    expect(screen.getByRole("button", { name: "적는 곳으로" })).toBeDisabled();
    // 이미 저장됐을 수 있으니 자기 자신과 겹쳤다고 막히지 않게 다시 견주지 않는다
    expect(posts(calls, "/api/products/batch/check")).toHaveLength(asked);
    await user.click(go);
    await waitFor(() => expect(router.state.location.pathname).toBe("/products"));
    const [first, second] = posts(calls, "/api/products/batch");
    expect(second).toEqual(first);
  });

  it("견주지 못했으면 막고 다시 살펴본다. 모두 빼면 빈 안내, 「적는 곳으로」 가면 적던 것이 칸에 돌아온다", async () => {
    let down = true;
    routes({ "POST /api/products/batch/check": () => (down ? { status: 400, body: { error: "X", message: "안 됨" } } : { body: { rows: [{ barcodeOwner: null, sameName: null }] } }) });
    const { user } = await open();
    await jot(user, "가지", "1", A);
    await user.keyboard(CTRL_ENTER);
    expect(await screen.findByText("등록된 것과 견주지 못했어요. 다시 살펴봐 주세요.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1건 추가" })).toBeDisabled();
    down = false;
    await user.click(screen.getByRole("button", { name: "다시 살펴보기" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "1건 추가" })).toBeEnabled());
    await user.keyboard("{Escape}");
    expect(pills().getAllByRole("listitem")).toHaveLength(1);

    await user.type(input("상품 이름"), "반만");
    await user.keyboard(CTRL_ENTER);
    expect(rows()).toHaveLength(2);
    await user.keyboard("{Escape}");
    expect(input("상품 이름")).toHaveValue("반만");
    expect(pills().getAllByRole("listitem")).toHaveLength(1);

    await user.keyboard(CTRL_ENTER);
    await user.click(screen.getByRole("button", { name: "반만 빼기" }));
    await user.click(screen.getByRole("button", { name: "가지 빼기" }));
    expect(screen.getByText("점검할 상품이 없어요.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /건 추가/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "적는 곳으로" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("complementary", { name: "상품 추가" })).toBeInTheDocument();
    expect(input("상품 이름")).toHaveValue("");
  });

  it("적어 둔 채로 닫거나 다른 화면으로 가면 모두 버릴지 묻는다(점검에서도)", async () => {
    routes();
    const { user, router } = await open();
    await jot(user, "가지", "1", A);
    await jot(user, "나물", "1", B);
    await user.keyboard("{Escape}");
    let ask = screen.getByRole("group", { name: "적어 둔 2건까지 버릴까요?" });
    expect(within(ask).getByText("아직 저장하지 않았어요. 닫으면 적어 둔 2건이 모두 사라져요.")).toBeInTheDocument();
    expect(within(ask).getByRole("button", { name: "계속 고치기" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await user.keyboard("현미");
    await act(() => router.navigate("/customers"));
    ask = await screen.findByRole("group", { name: "적어 둔 2건까지 버릴까요?" });
    expect(within(ask).getByText("아직 저장하지 않았어요. 닫으면 적어 둔 2건과 지금 적은 내용이 모두 사라져요.")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/products/new");
    await user.keyboard("{Escape}");

    await user.keyboard(CTRL_ENTER);
    await screen.findByRole("complementary", { name: "추가할 상품 점검" });
    await user.click(side().getByRole("button", { name: "닫기" }));
    ask = await screen.findByRole("group", { name: "적어 둔 3건까지 버릴까요?" });
    await user.keyboard("{Escape}");
    expect(rows()).toHaveLength(3);
    await waitFor(() => expect(rows()[2]).toHaveFocus());
    await user.click(side().getByRole("button", { name: "닫기" }));
    await user.click(await screen.findByRole("button", { name: "버리고 닫기" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/products"));
  });

  it("한 번에 50건까지만 쌓인다", async () => {
    routes();
    const { user } = await open();
    // 하나씩 적는 대신 칸을 바로 채워 빨리 쌓는다
    for (let i = 0; i < 50; i++) {
      await user.click(input("상품 이름"));
      await user.paste(`상품${i}`);
      await user.click(input("점수"));
      await user.paste("1");
      await user.click(input("바코드"));
      await user.paste(D);
      await user.keyboard(ALT_ENTER);
    }
    expect(pills().getAllByRole("listitem")).toHaveLength(49);
    expect((await screen.findAllByText("한 번에 50건까지예요. 점검해서 추가한 뒤 이어서 적어 주세요.")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "50건 점검하기" })).toBeInTheDocument();
  }, 20_000);

  it("줄표만 다른 바코드로 적은 두 상품도 펼치면 바코드 칸에 겹쳤다고 보인다", async () => {
    routes();
    const { user } = await open();
    await jot(user, "콩나물", "1", A);
    await jot(user, "깍두기", "2", `${A.slice(0, 3)}-${A.slice(3)}`);
    await user.keyboard(CTRL_ENTER);
    await waitFor(() => expect(rows()[0]).toHaveFocus());
    await user.keyboard("{Enter}");
    expect(input("바코드")).toHaveFocus();
    expect(input("바코드")).toHaveAccessibleDescription(/적어 둔 2번째 상품과 바코드가 같아요/);
  });

  it("점검에서 고치고 돌아오면 채운 칸에 오류가 남지 않고, 모두 뺐으면 묻지 않고 닫힌다", async () => {
    routes();
    const { user, router } = await open();
    await jot(user, "콩나물", "1", A);
    await user.keyboard("깍두기");
    await user.keyboard(ALT_ENTER);
    expect(screen.getByText("점수를 적어 주세요.")).toBeInTheDocument();
    await user.keyboard(CTRL_ENTER);
    await waitFor(() => expect(rows()[1]).toHaveFocus());
    await user.keyboard("{Enter}");
    await user.type(input("점수"), "2");
    await user.type(input("바코드"), B);
    await user.click(side().getByRole("button", { name: "고치기 끝" }));
    await user.click(side().getByRole("button", { name: "적는 곳으로" }));
    await screen.findByRole("complementary", { name: "상품 추가" });
    expect(input("점수")).toHaveValue("2");
    expect(side().queryByText("점수를 적어 주세요.")).not.toBeInTheDocument();
    expect(side().queryByText("바코드를 찍거나 바코드 만들기를 눌러 주세요.")).not.toBeInTheDocument();

    await user.keyboard(CTRL_ENTER);
    await screen.findByRole("list", { name: "점검할 상품" });
    for (const what of ["콩나물", "깍두기"]) await user.click(side().getByRole("button", { name: `${what} 빼기` }));
    await screen.findByText("점검할 상품이 없어요.");
    await user.click(side().getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/products"));
  });
});

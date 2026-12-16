import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CustomerHit, Product, Provision, ProvisionStatus } from "../../api/provision";
import { todayKst } from "../../lib/format";
import { mockFetch } from "../../test/fetchMock";
import { me } from "../../test/fixtures";
import { renderApp } from "../../test/render";
import { draftKey } from "./draft";

// 모두 지어낸 가짜 데이터.
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const hit = (over: Partial<CustomerHit> = {}): CustomerHit => ({
  id: 7,
  name: "김하늘",
  birth: "1948-03-12",
  gender: "여",
  region1: "가나동",
  phone: "01000000001",
  ...over,
});
const status = (over: Partial<ProvisionStatus> = {}): ProvisionStatus => ({
  customer: { ...hit(), status: "지원", userType: "", category: "", note: "" },
  visitedThisMonth: null,
  lifeloveThisQuarter: false,
  quarter: "2026-Q4",
  lastProvision: null,
  ...over,
});
const rice: Product = { id: 1, name: "쌀 4kg", category: "곡류", price: 7, barcode: "2000000000015" };
const ramen: Product = { id: 2, name: "봉지라면", category: "라면", price: 2, barcode: null };
const cupRamen: Product = { id: 3, name: "컵라면", category: "라면", price: 1, barcode: null };

function routes(extra: Record<string, Parameters<typeof mockFetch>[0][string]> = {}) {
  return mockFetch({
    "GET /api/me": () => ({ body: me() }),
    "GET /api/admin/notifications?open=1": () => ({ body: { notifications: [] } }),
    "GET /api/customers/search?q=%EA%B9%80%ED%95%98": () => ({ body: { customers: [hit()] } }),
    "GET /api/customers/7/provision-status": () => ({ body: status() }),
    "GET /api/category-policies": () => ({ body: { policies: [{ category: "라면", mode: "category", limit: 2, active: true }] } }),
    "GET /api/products/barcode/2000000000015": () => ({ body: { product: rice } }),
    "GET /api/products/search?q=%EB%9D%BC%EB%A9%B4": () => ({ body: { products: [ramen, cupRamen] } }),
    ...extra,
  });
}

async function addCustomer() {
  const user = userEvent.setup();
  renderApp("/provision");
  await user.type(await screen.findByRole("textbox", { name: "고객 이름" }), "김하{Enter}");
  expect(await screen.findByRole("heading", { name: "김하늘" })).toBeInTheDocument();
  return user;
}

const entry = () => screen.getByRole("combobox", { name: "바코드 또는 상품 이름" });

describe("물품 제공", () => {
  it("손님을 찾아 넣고, 바코드로 담고, 이름 후보는 골라야 담긴다", async () => {
    routes();
    const user = await addCustomer();
    expect(entry()).toHaveFocus();
    await user.type(entry(), "2000000000015{Enter}");
    const table = await screen.findByRole("table", { name: "담은 물건" });
    expect(within(table).getByText("쌀 4kg")).toBeInTheDocument();
    expect(screen.getByRole("meter", { name: "합계 점수" })).toHaveAttribute("aria-valuenow", "7");

    await user.type(entry(), "라면");
    await screen.findByRole("option", { name: /봉지라면/ });
    await user.keyboard("{Enter}");
    // 후보가 둘이라 저절로 담지 않는다.
    expect(within(table).queryByText("봉지라면")).not.toBeInTheDocument();
    expect(screen.getByText(/2개가 맞아요/)).toBeInTheDocument();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(await within(table).findByText("컵라면")).toBeInTheDocument();
    expect(screen.getByRole("meter", { name: "합계 점수" })).toHaveAttribute("aria-valuenow", "8");
  });

  it("분류 한도를 넘으면 표시하고, 서버가 확인을 요청하면 확인 뒤 다시 보낸다", async () => {
    const bodies: unknown[] = [];
    routes({
      "GET /api/products/barcode/2000000000015": () => ({ body: { product: { ...ramen, barcode: "2000000000015" } } }),
      "POST /api/provisions": (init) => {
        const body = JSON.parse(String(init?.body));
        bodies.push(body);
        if (!body.confirm.categoryLimits) {
          return {
            status: 409,
            body: {
              error: "CONFIRM_REQUIRED",
              message: "확인이 필요한 내용이 있어요.",
              details: { violations: [{ category: "라면", mode: "category", limit: 2, quantity: 3 }], lifeloveRepeat: null },
            },
          };
        }
        return { status: 201, body: { provision: { id: 1, total: 6 } } };
      },
    });
    const user = await addCustomer();
    await user.clear(screen.getByRole("spinbutton", { name: "수량" }));
    await user.type(screen.getByRole("spinbutton", { name: "수량" }), "3");
    await user.type(entry(), "2000000000015{Enter}");
    expect(await screen.findByRole("list", { name: "분류 한도를 넘은 것" })).toHaveTextContent("라면 3개 (한도 2개)");

    await user.click(screen.getByRole("button", { name: /제공 기록하기/ }));
    const dialog = await screen.findByRole("alertdialog", { name: "이대로 기록할까요?" });
    expect(dialog).toHaveTextContent("라면 3개 (한도 2개)");
    await user.click(within(dialog).getByRole("button", { name: "확인하고 기록" }));
    expect(await screen.findByText("김하늘님 제공을 기록했어요(6점).")).toBeInTheDocument();
    expect(bodies).toHaveLength(2);
    const [first, second] = bodies as { requestId: string; items: unknown; confirm: object }[];
    expect(first!.items).toEqual([{ productId: 2, quantity: 3 }]);
    // 확인하고 다시 보낼 때도 같은 요청 번호(두 번 기록 방지).
    expect(second!.requestId).toBe(first!.requestId);
    expect(second!.confirm).toEqual({ categoryLimits: true, lifeloveRepeat: true });
    // 기록하면 대기에서 빠진다.
    await waitFor(() => expect(screen.queryByRole("heading", { name: "김하늘" })).not.toBeInTheDocument());
  });

  it("이번 달에 이미 받은 고객은 기록할 수 없다", async () => {
    routes({ "GET /api/customers/7/provision-status": () => ({ body: status({ visitedThisMonth: "2026-12-02" }) }) });
    const user = await addCustomer();
    expect(await screen.findByRole("alert")).toHaveTextContent("이번 달 12월 2일에 이미 받아 갔어요");
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물건" });
    expect(screen.getByRole("button", { name: /제공 기록하기/ })).toBeDisabled();
  });

  it("30점을 넘으면 기록할 수 없다", async () => {
    routes();
    const user = await addCustomer();
    await user.clear(screen.getByRole("spinbutton", { name: "수량" }));
    await user.type(screen.getByRole("spinbutton", { name: "수량" }), "5");
    await user.type(entry(), "2000000000015{Enter}");
    expect(await screen.findByText("5점 넘음")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /제공 기록하기/ })).toBeDisabled();
    expect(screen.getByText("합계가 30점을 넘어요. 물건을 빼세요.")).toBeInTheDocument();
  });

  it("없는 바코드는 바로 등록 창이 뜨고, 등록하면 담긴다", async () => {
    let created: unknown;
    routes({
      "GET /api/products/barcode/4006381333931": () => ({ status: 404, body: { error: "PRODUCT_NOT_FOUND", message: "등록되지 않은 바코드예요." } }),
      "GET /api/products/categories": () => ({ body: { categories: ["통조림"] } }),
      "POST /api/products": (init) => {
        created = JSON.parse(String(init?.body));
        return { status: 201, body: { product: { id: 9, name: "참치캔", category: "통조림", price: 2.5, barcode: "4006381333931" } } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "4006381333931{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "새 상품 등록" });
    expect(within(dialog).getByRole("textbox", { name: /바코드/ })).toHaveValue("4006381333931");
    await user.type(within(dialog).getByRole("textbox", { name: "상품 이름" }), "참치캔");
    await user.type(within(dialog).getByRole("combobox", { name: /분류/ }), "통조림");
    await user.type(within(dialog).getByRole("spinbutton", { name: "점수" }), "2.3");
    await user.click(within(dialog).getByRole("button", { name: "등록하고 담기" }));
    expect(await within(dialog).findByText("점수는 0.5점 단위로 적으세요(예: 1, 1.5).")).toBeInTheDocument();
    await user.clear(within(dialog).getByRole("spinbutton", { name: "점수" }));
    await user.type(within(dialog).getByRole("spinbutton", { name: "점수" }), "2.5");
    await user.click(within(dialog).getByRole("button", { name: "등록하고 담기" }));
    const table = await screen.findByRole("table", { name: "담은 물건" });
    expect(within(table).getByText("참치캔")).toBeInTheDocument();
    expect(created).toEqual({ name: "참치캔", category: "통조림", price: 2.5, barcode: "4006381333931" });
  });

  it("담아 둔 것은 새로 고쳐도 남는다(고객 번호와 상품 줄만 저장)", async () => {
    routes();
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물건" });
    const key = draftKey(1, 1, todayKst());
    const saved = localStorage.getItem(key)!;
    expect(saved).toContain('"customerId":7');
    expect(saved).not.toContain("김하늘");
    expect(saved).not.toContain("01000000001");
  });

  it("저장해 둔 대기 목록을 되살리고, 다른 날 것은 지운다", async () => {
    localStorage.setItem("pos.provision.draft:1:1:2000-01-01", "{}");
    localStorage.setItem(
      draftKey(1, 1, todayKst()),
      JSON.stringify({
        v: 1,
        active: 7,
        visitors: [{ customerId: 7, lifelove: true, lines: [{ key: "p1", productId: 1, name: "쌀 4kg", category: "곡류", price: 7, quantity: 2 }] }],
      }),
    );
    routes();
    renderApp("/provision");
    expect(await screen.findByRole("heading", { name: "김하늘" })).toBeInTheDocument();
    expect(screen.getByRole("meter", { name: "합계 점수" })).toHaveAttribute("aria-valuenow", "14");
    expect(screen.getByRole("checkbox", { name: /생명사랑/ })).toBeChecked();
    expect(localStorage.getItem("pos.provision.draft:1:1:2000-01-01")).toBeNull();
  });

  it("Ctrl+Z로 되돌린다(글자 칸 밖에서)", async () => {
    routes();
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    const table = await screen.findByRole("table", { name: "담은 물건" });
    expect(within(table).getByText("쌀 4kg")).toBeInTheDocument();
    await user.click(screen.getByRole("heading", { name: "김하늘" }));
    await user.keyboard("{Control>}z{/Control}");
    expect(await screen.findByText("바코드를 찍거나 상품 이름을 적어 담으세요.")).toBeInTheDocument();
  });
});

describe("물품 교환", () => {
  const provision = (over: Partial<Provision> = {}): Provision => ({
    id: 50,
    customerId: 7,
    customerName: "김하늘",
    total: 9,
    providedAt: "2026-12-10T01:00:00.000Z",
    handledBy: "lee.staff@example.com",
    lifelove: false,
    quarter: "2026-Q4",
    updatedAt: null,
    version: 0,
    exchanges: 0,
    items: [
      { id: 501, productId: 1, name: "쌀 4kg", category: "곡류", price: 7, quantity: 1 },
      { id: 502, productId: null, name: "옛 두유", category: "음료", price: 1, quantity: 2 },
    ],
    ...over,
  });

  it("고른 제공을 원래 합계 이상으로 바꾸고, 비교를 확인한 뒤 기록한다", async () => {
    let sent: unknown;
    routes({
      "GET /api/provisions/exchangeable?customerId=7": () => ({ body: { provisions: [provision()], days: 50 } }),
      "GET /api/products/barcode/2000000000022": () => ({ body: { product: { ...cupRamen, barcode: "2000000000022" } } }),
      "POST /api/provisions/50/exchange": (init) => {
        sent = JSON.parse(String(init?.body));
        return { body: { provision: provision({ total: 10, version: 1 }) } };
      },
    });
    const user = userEvent.setup();
    renderApp("/provision?tab=exchange");
    expect(await screen.findByRole("heading", { name: "물품 교환" })).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "고객 이름" }), "김하{Enter}");
    await user.click(await screen.findByRole("button", { name: /교환하기/ }));

    const save = screen.getByRole("button", { name: /교환 기록하기/ });
    expect(save).toBeDisabled();
    // 두유를 하나 빼면 원래보다 적다.
    await user.click(screen.getByRole("button", { name: "옛 두유 하나 빼기" }));
    expect(screen.getByText("원래 합계(9점)보다 적을 수 없어요.")).toBeInTheDocument();
    await user.type(entry(), "2000000000022{Enter}");
    await waitFor(() => expect(save).toBeEnabled());
    expect(screen.getByText("새로 담음")).toBeInTheDocument();
    expect(screen.getByText("원래 2개")).toBeInTheDocument();

    await user.click(save);
    const dialog = await screen.findByRole("alertdialog", { name: "교환을 기록할까요?" });
    expect(dialog).toHaveTextContent("기존 9점 → 교환 9점 (차액 0점)");
    await user.click(within(dialog).getByRole("button", { name: "교환 기록" }));
    expect(await screen.findByText("교환을 기록했어요(9점 → 10점).")).toBeInTheDocument();
    expect(sent).toEqual({
      version: 0,
      items: [
        { productId: 1, quantity: 1 },
        { originalItemId: 502, quantity: 1 },
        { productId: 3, quantity: 1 },
      ],
      confirm: {},
    });
  });
});

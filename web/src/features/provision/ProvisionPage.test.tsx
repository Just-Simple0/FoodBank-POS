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
  vi.restoreAllMocks();
  localStorage.clear();
});

/** 바코드 스캐너 흉내: 시계를 멈춰 두면 그동안 친 글자는 한꺼번에 들어온 것으로 보인다. pause()로만 시간이 흐른다. */
function scannerClock() {
  let t = 1_000_000;
  vi.spyOn(performance, "now").mockImplementation(() => t);
  return { pause: () => void (t += 1000) };
}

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
  customer: { ...hit(), status: "지원", note: "" },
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
    "GET /api/admin/summary": () => ({ body: { pendingUsers: 0, pendingApprovals: 0, openNotifications: 0 } }),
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
  it("고객을 찾아 넣고, 바코드로 담고, 이름 후보는 골라야 담긴다", async () => {
    routes();
    const user = await addCustomer();
    // 고객을 넣으면 다음 그림 때 상품 칸으로 초점이 간다.
    await waitFor(() => expect(entry()).toHaveFocus(), { timeout: 3000 });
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
        // 두 번째에는 그사이 다른 자리에서 한도를 1로 바꿨다고 친다.
        const limit = bodies.length === 1 ? 2 : 1;
        const seen = (body.confirm.categoryLimits ?? []) as { limit: number }[];
        if (seen[0]?.limit !== limit) {
          return {
            status: 409,
            body: {
              error: "CONFIRM_REQUIRED",
              message: "확인이 필요한 내용이 있어요.",
              details: { violations: [{ category: "라면", mode: "category", limit, quantity: 3 }], lifeloveRepeat: null },
            },
          };
        }
        return { status: 201, body: { provision: { id: 1, total: 6 } } };
      },
    });
    const user = await addCustomer();
    await user.clear(screen.getByRole("textbox", { name: "수량" }));
    await user.type(screen.getByRole("textbox", { name: "수량" }), "3");
    await user.type(entry(), "2000000000015{Enter}");
    expect(await screen.findByRole("list", { name: "분류 한도를 넘은 것" })).toHaveTextContent("라면 3개 (한도 2개)");

    await user.click(screen.getByRole("button", { name: /제공 기록하기/ }));
    const dialog = await screen.findByRole("alertdialog", { name: "이대로 기록할까요?" });
    expect(dialog).toHaveTextContent("라면 3개 (한도 2개)");
    await user.click(within(dialog).getByRole("button", { name: "확인하고 기록" }));
    // 확인하는 사이 정책이 바뀌어 경고가 달라지면 창을 닫지 않고 새 경고로 다시 묻는다.
    expect(await within(dialog).findByText(/경고가 달라졌어요/)).toBeInTheDocument();
    expect(dialog).toHaveTextContent("라면 3개 (한도 1개)");
    await user.click(within(dialog).getByRole("button", { name: "확인하고 기록" }));
    expect(await screen.findByText("김하늘님 제공을 기록했어요(6점).")).toBeInTheDocument();
    expect(bodies).toHaveLength(3);
    const [first, second, third] = bodies as { requestId: string; items: unknown; confirm: object }[];
    expect(first!.items).toEqual([{ productId: 2, quantity: 3 }]);
    // 확인하고 다시 보낼 때도 같은 요청 번호(두 번 기록 방지).
    expect(second!.requestId).toBe(first!.requestId);
    expect(third!.requestId).toBe(first!.requestId);
    // 보여 준 경고만 승인한다.
    expect(second!.confirm).toEqual({ categoryLimits: [{ category: "라면", mode: "category", limit: 2, quantity: 3 }], lifeloveRepeat: false });
    expect(third!.confirm).toEqual({ categoryLimits: [{ category: "라면", mode: "category", limit: 1, quantity: 3 }], lifeloveRepeat: false });
    // 기록하면 대기에서 빠진다.
    await waitFor(() => expect(screen.queryByRole("heading", { name: "김하늘" })).not.toBeInTheDocument());
  });

  it("이번 달에 이미 받은 고객은 대기에 넣을 수 없다", async () => {
    routes({ "GET /api/customers/7/provision-status": () => ({ body: status({ visitedThisMonth: "2026-12-02" }) }) });
    const user = userEvent.setup();
    renderApp("/provision");
    const search = await screen.findByRole("textbox", { name: "고객 이름" });
    await user.type(search, "김하{Enter}");
    expect(await screen.findByText("김하늘 고객은 이번 달 12월 2일에 이미 받아 갔어요. 한 달에 한 번만 제공할 수 있어요.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "김하늘" })).not.toBeInTheDocument();
    expect(search).toHaveFocus();
  });

  it("대기에 넣은 뒤 다른 자리에서 먼저 제공했으면 기록할 수 없다", async () => {
    localStorage.setItem(
      draftKey(1, 1, todayKst()),
      JSON.stringify({ v: 1, active: 7, visitors: [{ customerId: 7, lifelove: false, lines: [{ key: "p1", productId: 1, name: "쌀 4kg", category: "곡류", price: 7, quantity: 1 }] }] }),
    );
    routes({ "GET /api/customers/7/provision-status": () => ({ body: status({ visitedThisMonth: "2026-12-02" }) }) });
    renderApp("/provision");
    expect(await screen.findByRole("alert")).toHaveTextContent("이번 달 12월 2일에 이미 받아 갔어요");
    expect(screen.getByRole("button", { name: /제공 기록하기/ })).toBeDisabled();
  });

  it("고객을 찾는 사이 이름을 고치면 앞 검색 결과는 넣지 않는다", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    routes({
      "GET /api/customers/search?q=%EA%B9%80%ED%95%98": async () => {
        await gate;
        return { body: { customers: [hit()] } };
      },
    });
    const user = userEvent.setup();
    renderApp("/provision");
    const search = await screen.findByRole("textbox", { name: "고객 이름" });
    await user.type(search, "김하{Enter}");
    await user.type(search, "나");
    release();
    await waitFor(() => expect(screen.getByRole("textbox", { name: "고객 이름" })).toBeEnabled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("heading", { name: "김하늘" })).not.toBeInTheDocument();
    expect(search).toHaveValue("김하나");
  });

  it("상품 이름 검색이 실패하면 기다림을 풀고, Enter로 다시 찾아 담는다", async () => {
    let fail = true;
    routes({
      "GET /api/products/search?q=%EB%9D%BC%EB%A9%B4": () =>
        fail ? { status: 500, body: { error: "INTERNAL", message: "잠깐 문제가 생겼어요." } } : { body: { products: [ramen] } },
    });
    const user = await addCustomer();
    await user.type(entry(), "라면{Enter}");
    expect(await screen.findByText("상품을 찾지 못했어요. 연결을 확인하고 Enter를 다시 누르세요.")).toBeInTheDocument();
    expect(screen.queryByText(/결과가 오면 이어서 담을게요/)).not.toBeInTheDocument();
    fail = false;
    await user.type(entry(), "{Enter}");
    const table = await screen.findByRole("table", { name: "담은 물건" });
    expect(within(table).getByText("봉지라면")).toBeInTheDocument();
  });

  it("보내는 동안에는 담은 내용을 바꿀 수 없고, 확인하면 처음 보낸 내용 그대로 보낸다", async () => {
    const bodies: { items: unknown; lifelove: boolean; confirm: object }[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    routes({
      "GET /api/products/barcode/2000000000015": () => ({ body: { product: { ...ramen, barcode: "2000000000015" } } }),
      "POST /api/provisions": async (init) => {
        const body = JSON.parse(String(init?.body));
        bodies.push(body);
        if (bodies.length === 1) {
          await gate;
          return {
            status: 409,
            body: {
              error: "CONFIRM_REQUIRED",
              message: "확인이 필요한 내용이 있어요.",
              details: { violations: [{ category: "라면", mode: "category", limit: 2, quantity: 3 }], lifeloveRepeat: null },
            },
          };
        }
        return { status: 201, body: { provision: { id: 1, total: 5 } } };
      },
    });
    const user = await addCustomer();
    await user.clear(screen.getByRole("textbox", { name: "수량" }));
    await user.type(screen.getByRole("textbox", { name: "수량" }), "3");
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물건" });

    await user.click(screen.getByRole("button", { name: /제공 기록하기/ }));
    const lifelove = screen.getByRole("checkbox", { name: /생명사랑/ });
    await waitFor(() => expect(lifelove).toBeDisabled());
    expect(entry()).toBeDisabled();
    await user.click(lifelove);
    expect(lifelove).not.toBeChecked();
    release();

    const dialog = await screen.findByRole("alertdialog", { name: "이대로 기록할까요?" });
    await user.click(within(dialog).getByRole("button", { name: "확인하고 기록" }));
    expect(await screen.findByText("김하늘님 제공을 기록했어요(5점).")).toBeInTheDocument();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]!.items).toEqual(bodies[0]!.items);
    expect(bodies[1]!.lifelove).toBe(false);
    expect(bodies[1]!.confirm).toEqual({ categoryLimits: [{ category: "라면", mode: "category", limit: 2, quantity: 3 }], lifeloveRepeat: false });
  });

  it("고객 확인을 기다리는 사이 이름을 고치면 앞서 고른 고객은 넣지 않는다", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    routes({
      "GET /api/customers/7/provision-status": async () => {
        await gate;
        return { body: status() };
      },
    });
    const user = userEvent.setup();
    renderApp("/provision");
    const search = await screen.findByRole("textbox", { name: "고객 이름" });
    await user.type(search, "김하{Enter}");
    await user.type(search, "나");
    release();
    await waitFor(() => expect(screen.getByRole("button", { name: "추가" })).not.toHaveAttribute("aria-busy", "true"));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("heading", { name: "김하늘" })).not.toBeInTheDocument();
    expect(search).toHaveValue("김하나");
  });

  it("한 글자 상품도 이름으로 찾아 담는다", async () => {
    routes({ "GET /api/products/search?q=%EC%8C%80": () => ({ body: { products: [{ id: 4, name: "쌀", category: "곡류", price: 5, barcode: null }] } }) });
    const user = await addCustomer();
    await user.type(entry(), "쌀{Enter}");
    const table = await screen.findByRole("table", { name: "담은 물건" });
    expect(within(table).getByText("쌀")).toBeInTheDocument();
  });

  it("자정을 넘겨도 열어 둔 날의 임시 저장에만 적는다", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // 12월 16일 23:59 KST
      vi.setSystemTime(new Date("2026-12-16T14:59:00Z"));
      routes();
      const user = await addCustomer();
      await user.type(entry(), "2000000000015{Enter}");
      await screen.findByRole("table", { name: "담은 물건" });
      vi.setSystemTime(new Date("2026-12-16T15:01:00Z"));
      await user.click(screen.getByRole("button", { name: "되돌리기" }));
      // 임시 저장은 화면이 바뀐 뒤에 적히므로 적힐 때까지 기다린다(느린 PC에서는 늦게 적힌다).
      await waitFor(() => {
        const saved = JSON.parse(localStorage.getItem(draftKey(1, 1, "2026-12-16")) ?? "null");
        expect(saved.visitors).toHaveLength(1);
        expect(saved.visitors[0].lines).toEqual([]);
      });
      expect(localStorage.getItem(draftKey(1, 1, "2026-12-17"))).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("30점을 넘으면 기록할 수 없다", async () => {
    routes();
    const user = await addCustomer();
    await user.clear(screen.getByRole("textbox", { name: "수량" }));
    await user.type(screen.getByRole("textbox", { name: "수량" }), "5");
    await user.type(entry(), "2000000000015{Enter}");
    expect(await screen.findByText("5점 넘음")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /제공 기록하기/ })).toBeDisabled();
    expect(screen.getByText("합계가 30점을 넘어요. 물건을 빼세요.")).toBeInTheDocument();
  });

  it("없는 바코드는 바로 등록 창이 뜨고, 등록하면 담긴다", async () => {
    let created: unknown;
    routes({
      "GET /api/products/barcode/2000000099026": () => ({ status: 404, body: { error: "PRODUCT_NOT_FOUND", message: "등록되지 않은 바코드예요." } }),
      "GET /api/products/categories": () => ({ body: { categories: ["통조림"] } }),
      "POST /api/products": (init) => {
        created = JSON.parse(String(init?.body));
        return { status: 201, body: { product: { id: 9, name: "참치캔", category: "통조림", price: 2.5, barcode: "2000000099026" } } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000099026{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "새 상품 등록" });
    expect(within(dialog).getByRole("textbox", { name: /바코드/ })).toHaveValue("2000000099026");
    await user.type(within(dialog).getByRole("textbox", { name: "상품 이름" }), "참치캔");
    await user.type(within(dialog).getByRole("combobox", { name: /분류/ }), "통조림");
    await user.type(within(dialog).getByRole("textbox", { name: "점수" }), "2.3");
    await user.click(within(dialog).getByRole("button", { name: "등록하고 담기" }));
    expect(await within(dialog).findByText("점수는 0부터 999.5까지 0.5점 단위로 적으세요(예: 1, 1.5).")).toBeInTheDocument();
    await user.clear(within(dialog).getByRole("textbox", { name: "점수" }));
    await user.type(within(dialog).getByRole("textbox", { name: "점수" }), "2.5");
    await user.click(within(dialog).getByRole("button", { name: "등록하고 담기" }));
    const table = await screen.findByRole("table", { name: "담은 물건" });
    expect(within(table).getByText("참치캔")).toBeInTheDocument();
    expect(created).toEqual({ name: "참치캔", category: "통조림", price: 2.5, barcode: "2000000099026" });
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

  it("답을 못 받으면 같은 요청 번호로 다시 보낼 수 있다(그사이 기록돼 보여도 막지 않는다)", async () => {
    const bodies: { requestId: string }[] = [];
    let landed = false;
    routes({
      "GET /api/customers/7/provision-status": () => ({ body: status({ visitedThisMonth: landed ? todayKst() : null }) }),
      "POST /api/provisions": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        landed = true;
        if (bodies.length === 1) throw new TypeError("network");
        return { status: 201, body: { provision: { id: 1, total: 7 } } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물건" });
    const save = screen.getByRole("button", { name: /제공 기록하기/ });
    await user.click(save);
    expect(await screen.findByText(/두 번 기록되지 않아요/)).toBeInTheDocument();
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    expect(await screen.findByText("김하늘님 제공을 기록했어요(7점).")).toBeInTheDocument();
    expect(bodies[1]!.requestId).toBe(bodies[0]!.requestId);
  });

  it("다시 보낸 사이 그 제공이 지워졌으면 알리고, 다음에는 새 요청 번호로 보낸다", async () => {
    const bodies: { requestId: string }[] = [];
    routes({
      "GET /api/customers/7/provision-status": () => ({ body: status({ visitedThisMonth: null }) }),
      "POST /api/provisions": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        if (bodies.length === 1) throw new TypeError("network");
        if (bodies.length === 2) return { status: 409, body: { error: "REQUEST_DELETED", message: "이 제공은 기록된 뒤 다른 자리에서 지워졌어요. 통계에서 제공 내역을 확인해 주세요." } };
        return { status: 201, body: { provision: { id: 2, total: 7 } } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물건" });
    const save = screen.getByRole("button", { name: /제공 기록하기/ });
    await user.click(save);
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    expect((await screen.findAllByText(/다른 자리에서 지워졌어요/)).length).toBeGreaterThan(0);
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    expect((await screen.findAllByText("김하늘님 제공을 기록했어요(7점).")).length).toBeGreaterThan(0);
    expect(bodies[1]!.requestId).toBe(bodies[0]!.requestId);
    expect(bodies[2]!.requestId).not.toBe(bodies[0]!.requestId);
  });

  it("경고 확인 뒤 답을 못 받고 그사이 지워졌으면 확인창을 닫고, 다음에는 새 요청 번호로 보낸다", async () => {
    const bodies: { requestId: string; confirm: { categoryLimits?: unknown[] } }[] = [];
    routes({
      "GET /api/customers/7/provision-status": () => ({ body: status({ visitedThisMonth: null }) }),
      "GET /api/products/barcode/2000000000015": () => ({ body: { product: { ...ramen, barcode: "2000000000015" } } }),
      "POST /api/provisions": (init) => {
        const body = JSON.parse(String(init?.body));
        bodies.push(body);
        if (!body.confirm.categoryLimits?.length) {
          return {
            status: 409,
            body: {
              error: "CONFIRM_REQUIRED",
              message: "확인이 필요한 내용이 있어요.",
              details: { violations: [{ category: "라면", mode: "category", limit: 2, quantity: 3 }], lifeloveRepeat: null },
            },
          };
        }
        if (bodies.length === 2) throw new TypeError("network");
        if (bodies.length === 3) return { status: 409, body: { error: "REQUEST_DELETED", message: "이 제공은 기록된 뒤 다른 자리에서 지워졌어요. 통계에서 제공 내역을 확인해 주세요." } };
        return { status: 201, body: { provision: { id: 2, total: 6 } } };
      },
    });
    const user = await addCustomer();
    await user.clear(screen.getByRole("textbox", { name: "수량" }));
    await user.type(screen.getByRole("textbox", { name: "수량" }), "3");
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("list", { name: "분류 한도를 넘은 것" });
    await user.click(screen.getByRole("button", { name: /제공 기록하기/ }));
    const dialog = await screen.findByRole("alertdialog", { name: "이대로 기록할까요?" });
    await user.click(within(dialog).getByRole("button", { name: "확인하고 기록" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "확인하고 기록" })).toBeEnabled());
    // 같은 확인창에서 다시 누른다 → 그사이 지워졌다는 답 → 창을 닫고 알린다.
    await user.click(within(dialog).getByRole("button", { name: "확인하고 기록" }));
    expect((await screen.findAllByText(/다른 자리에서 지워졌어요/)).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(bodies[2]!.requestId).toBe(bodies[0]!.requestId);
    // 새로 시작하면 새 요청 번호로, 경고도 다시 묻는다.
    await user.click(screen.getByRole("button", { name: /제공 기록하기/ }));
    const again = await screen.findByRole("alertdialog", { name: "이대로 기록할까요?" });
    await user.click(within(again).getByRole("button", { name: "확인하고 기록" }));
    expect((await screen.findAllByText("김하늘님 제공을 기록했어요(6점).")).length).toBeGreaterThan(0);
    expect(bodies.at(-1)!.requestId).not.toBe(bodies[0]!.requestId);
  });

  it("수량 칸에서 바로 Ctrl+Enter를 눌러도 고친 수량으로 기록한다", async () => {
    let body: { items: unknown } | undefined;
    routes({
      "POST /api/provisions": (init) => {
        body = JSON.parse(String(init?.body));
        return { status: 201, body: { provision: { id: 1, total: 21 } } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    const table = await screen.findByRole("table", { name: "담은 물건" });
    const qty = within(table).getByRole("textbox", { name: /쌀 4kg/ });
    await user.clear(qty);
    await user.type(qty, "3{Control>}{Enter}{/Control}");
    expect(await screen.findByText("김하늘님 제공을 기록했어요(21점).")).toBeInTheDocument();
    expect(body!.items).toEqual([{ productId: 1, quantity: 3 }]);
  });

  it("바코드를 찾는 동안에는 기록하지 않는다", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    routes({
      "GET /api/customers/search?q=%EA%B9%80%EB%B0%94": () => ({ body: { customers: [hit({ id: 8, name: "김바다" })] } }),
      "GET /api/products/barcode/2000000000022": async () => {
        await gate;
        return { body: { product: { ...cupRamen, barcode: "2000000000022" } } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물건" });
    await user.type(entry(), "2000000000022{Enter}");
    const save = screen.getByRole("button", { name: /제공 기록하기/ });
    await waitFor(() => expect(save).toBeDisabled());
    expect(screen.getByText("바코드를 찾는 중이에요. 다 담기면 기록할 수 있어요.")).toBeInTheDocument();
    // 찾는 동안에는 다른 고객으로 바꾸거나 이 고객을 뺄 수 없다(바꾸면 찾던 물건이 빠진다).
    await user.type(screen.getByRole("textbox", { name: "고객 이름" }), "김바{Enter}");
    expect(await screen.findByText("바코드를 찾거나 기록하는 중이에요. 끝난 뒤에 고객을 바꿀 수 있어요.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "김하늘" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "김하늘 대기에서 빼기" })).toBeDisabled();
    release();
    await waitFor(() => expect(save).toBeEnabled());
    expect(within(screen.getByRole("table", { name: "담은 물건" })).getByText("컵라면")).toBeInTheDocument();
  });

  it("다른 고객을 확인하는 사이 바코드 조회가 시작되면 고객을 바꾸지 않는다", async () => {
    let releaseStatus!: () => void;
    const statusGate = new Promise<void>((r) => (releaseStatus = r));
    let releaseScan!: () => void;
    const scanGate = new Promise<void>((r) => (releaseScan = r));
    routes({
      "GET /api/customers/search?q=%EA%B9%80%EB%B0%94": () => ({ body: { customers: [hit({ id: 8, name: "김바다" })] } }),
      "GET /api/customers/8/provision-status": async () => {
        await statusGate;
        return { body: status({ customer: { ...hit({ id: 8, name: "김바다" }), status: "지원", note: "" } }) };
      },
      "GET /api/products/barcode/2000000000022": async () => {
        await scanGate;
        return { body: { product: { ...cupRamen, barcode: "2000000000022" } } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물건" });
    // 김바다를 넣으려고 확인을 보낸 뒤, 답이 오기 전에 김하늘 칸에서 바코드를 찍는다.
    await user.type(screen.getByRole("textbox", { name: "고객 이름" }), "김바{Enter}");
    await user.type(entry(), "2000000000022{Enter}");
    await waitFor(() => expect(screen.getByRole("button", { name: /제공 기록하기/ })).toBeDisabled());
    releaseStatus();
    expect(await screen.findByText("바코드를 찾거나 기록하는 중이에요. 끝난 뒤에 고객을 바꿀 수 있어요.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "김하늘" })).toBeInTheDocument();
    releaseScan();
    expect(await within(screen.getByRole("table", { name: "담은 물건" })).findByText("컵라면")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "김하늘" })).toBeInTheDocument();
  });

  it("여러 고객 중 고른 뒤 답을 기다리는 사이 창을 닫으면 그 고객은 넣지 않는다", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let answered = false;
    const cloud = hit({ id: 9, name: "김구름", birth: "1950-07-01", phone: "01000000009" });
    routes({
      "GET /api/customers/search?q=%EA%B9%80": () => ({ body: { customers: [hit(), cloud] } }),
      "GET /api/customers/9/provision-status": async () => {
        await gate;
        answered = true;
        return { body: status({ customer: { ...cloud, status: "지원", note: "" } }) };
      },
    });
    const user = userEvent.setup();
    renderApp("/provision");
    const name = await screen.findByRole("textbox", { name: "고객 이름" });
    await user.type(name, "김{Enter}");
    const dialog = await screen.findByRole("dialog", { name: /고객 2명/ });
    await user.click(within(dialog).getByRole("button", { name: /김구름/ }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.clear(name);
    await user.type(name, "박");
    release();
    await waitFor(() => expect(answered).toBe(true));
    // 늦은 답이 처리될 틈을 준다.
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("heading", { name: "김구름" })).not.toBeInTheDocument();
    expect(screen.getByText("고객 이름을 찾아 대기에 넣으세요.")).toBeInTheDocument();
    expect(name).toHaveValue("박");
  });

  it("상품 수량 칸에 바코드가 찍히면 친 수량은 두고 바코드만 넘긴다", async () => {
    routes();
    const user = await addCustomer();
    const clock = scannerClock();
    const qty = screen.getByRole("textbox", { name: "수량" });
    await user.clear(qty);
    await user.type(qty, "3");
    clock.pause();
    await user.type(qty, "2000000000015{Enter}", { initialSelectionStart: 1, initialSelectionEnd: 1 });
    const table = await screen.findByRole("table", { name: "담은 물건" });
    expect(within(table).getByRole("textbox", { name: /쌀 4kg/ })).toHaveValue("3");
  });

  it("없는 바코드가 연달아 나오면 하나씩 등록 창을 연다", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const notFound = { status: 404, body: { error: "PRODUCT_NOT_FOUND", message: "등록되지 않은 바코드예요." } };
    routes({
      "GET /api/products/barcode/2000000099026": async () => {
        await gate;
        return notFound;
      },
      "GET /api/products/barcode/2000000099019": () => notFound,
      "GET /api/products/categories": () => ({ body: { categories: ["통조림"] } }),
      "POST /api/products": () => ({ status: 201, body: { product: { id: 9, name: "참치캔", category: "통조림", price: 2.5, barcode: "2000000099026" } } }),
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000099026{Enter}2000000099019{Enter}");
    release();
    let dialog = await screen.findByRole("dialog", { name: "새 상품 등록" });
    expect(within(dialog).getByRole("textbox", { name: /바코드/ })).toHaveValue("2000000099026");
    await user.type(within(dialog).getByRole("textbox", { name: "상품 이름" }), "참치캔");
    await user.type(within(dialog).getByRole("combobox", { name: /분류/ }), "통조림");
    await user.type(within(dialog).getByRole("textbox", { name: "점수" }), "2.5");
    await user.click(within(dialog).getByRole("button", { name: "등록하고 담기" }));
    await waitFor(() => expect(within(screen.getByRole("dialog", { name: "새 상품 등록" })).getByRole("textbox", { name: /바코드/ })).toHaveValue("2000000099019"));
    dialog = screen.getByRole("dialog", { name: "새 상품 등록" });
    expect(within(dialog).getByRole("textbox", { name: "상품 이름" })).toHaveValue("");
    // 첫 상품은 담겼다(창이 열려 있어 뒤 화면은 보조기기에서 가려져 있다).
    expect(within(screen.getByRole("table", { name: "담은 물건", hidden: true })).getByText("참치캔")).toBeInTheDocument();
  });

  it("생명사랑을 누른 뒤 찍은 바코드도 상품 칸으로 간다", async () => {
    routes();
    const user = await addCustomer();
    await user.click(screen.getByRole("checkbox", { name: /생명사랑/ }));
    await user.keyboard("2000000000015{Enter}");
    const table = await screen.findByRole("table", { name: "담은 물건" });
    expect(within(table).getByText("쌀 4kg")).toBeInTheDocument();
  });

  it("수량 칸에 바코드가 찍히면 수량을 바꾸지 않고 상품으로 담는다", async () => {
    routes({ "GET /api/products/barcode/2000000000022": () => ({ body: { product: { ...cupRamen, barcode: "2000000000022" } } }) });
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    const table = await screen.findByRole("table", { name: "담은 물건" });
    const qty = within(table).getByRole("textbox", { name: /쌀 4kg/ });
    // 칸에 원래 수(1)가 남아 있는 채로 찍혀도 바코드만 골라낸다.
    scannerClock().pause();
    await user.type(qty, "2000000000022{Enter}", { initialSelectionStart: 1, initialSelectionEnd: 1 });
    expect(await within(table).findByText("컵라면")).toBeInTheDocument();
    expect(within(table).getByRole("textbox", { name: /쌀 4kg/ })).toHaveValue("1");
  });
});

describe("이번 제공 비고(#33)", () => {
  const noteBox = () => screen.getByRole("textbox", { name: /이번 제공 비고/ });

  it("적은 비고를 제공과 함께 보내고(앞뒤 빈칸은 지움), 200자까지만 적힌다", async () => {
    let sent: { note?: string } | undefined;
    routes({
      "POST /api/provisions": (init) => {
        sent = JSON.parse(String(init?.body));
        return { status: 201, body: { provision: { id: 1, total: 7 } } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물건" });
    expect(noteBox()).toHaveAttribute("maxLength", "200");
    expect(noteBox()).toHaveValue("");
    await user.type(noteBox(), "  쌀은 다음 방문 때 드리기로 함 ");
    expect(screen.getByText(/\/200자/)).toHaveTextContent("20/200자");
    // 비고 칸에서 친 숫자는 상품 칸으로 가지 않는다.
    await user.type(noteBox(), "2");
    expect(noteBox()).toHaveValue("  쌀은 다음 방문 때 드리기로 함 2");
    await user.click(screen.getByRole("button", { name: /제공 기록하기/ }));
    await waitFor(() => expect(sent?.note).toBe("쌀은 다음 방문 때 드리기로 함 2"));
  });

  it("비워 두면 빈 글자로 보내고, 적던 비고는 새로 고쳐도 남는다", async () => {
    let sent: { note?: string } | undefined;
    routes({
      "POST /api/provisions": (init) => {
        sent = JSON.parse(String(init?.body));
        return { status: 201, body: { provision: { id: 1, total: 7 } } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물건" });
    await user.type(noteBox(), "다음에 두부");
    expect(localStorage.getItem(draftKey(1, 1, todayKst()))).toContain('"note":"다음에 두부"');
    await user.clear(noteBox());
    await user.click(screen.getByRole("button", { name: /제공 기록하기/ }));
    await waitFor(() => expect(sent?.note).toBe(""));
  });

  it("비고에 주민번호 모양을 적으면 칸 아래에 알리고, 그 부분은 이 PC에 남기지 않는다", async () => {
    routes({});
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물건" });
    await user.type(noteBox(), "보호자 900101-1234567 연락");
    expect(screen.getByText("주민등록번호는 적지 않아요.")).toBeInTheDocument();
    expect(noteBox()).toHaveAttribute("aria-invalid", "true");
    const saved = localStorage.getItem(draftKey(1, 1, todayKst())) ?? "";
    expect(saved).toContain('"note":"보호자 연락"');
    expect(saved).not.toContain("1234567");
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
    note: "",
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
    expect(await screen.findByRole("tab", { name: "물품 교환", selected: true })).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "고객 이름" }), "김하{Enter}");
    await user.click(await screen.findByRole("button", { name: /교환하기/ }));

    const save = screen.getByRole("button", { name: /교환 기록하기/ });
    expect(save).toBeDisabled();
    // 두유를 하나 빼면 원래보다 적다.
    await user.click(screen.getByRole("button", { name: "옛 두유 하나 빼기" }));
    expect(screen.getByText("원래 합계(9점)보다 적을 수 없어요. 물건을 더 담으세요.")).toBeInTheDocument();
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
      note: "",
      confirm: {},
    });
  });

  async function openEditor(extra: Parameters<typeof routes>[0] = {}) {
    routes({
      "GET /api/provisions/exchangeable?customerId=7": () => ({ body: { provisions: [provision()], days: 50 } }),
      ...extra,
    });
    const user = userEvent.setup();
    renderApp("/provision?tab=exchange");
    await user.type(await screen.findByRole("textbox", { name: "고객 이름" }), "김하{Enter}");
    await user.click(await screen.findByRole("button", { name: /교환하기/ }));
    await waitFor(() => expect(entry()).toHaveFocus(), { timeout: 3000 });
    return user;
  }

  it("원래 받은 상품을 더 담으면 그때 점수로 센다. 지워진 상품은 원래 수량까지만", async () => {
    // 그사이 쌀 점수가 8점으로 올랐다.
    const user = await openEditor({ "GET /api/products/barcode/2000000000015": () => ({ body: { product: { ...rice, price: 8 } } }) });
    await user.type(entry(), "2000000000015{Enter}");
    await waitFor(() => expect(screen.getByRole("meter", { name: "교환 후 합계 점수" })).toHaveAttribute("aria-valuenow", "16"));
    expect(screen.getByRole("button", { name: "옛 두유 하나 더" })).toHaveAttribute("aria-disabled", "true");
  });

  it("바꾼 내용이 있으면 목록으로 가거나 탭을 바꾸기 전에 묻는다", async () => {
    const user = await openEditor();
    await user.click(screen.getByRole("button", { name: "옛 두유 하나 빼기" }));

    await user.click(screen.getByRole("button", { name: "목록으로" }));
    let dialog = await screen.findByRole("alertdialog", { name: "바꾼 내용을 버릴까요?" });
    await user.click(within(dialog).getByRole("button", { name: "계속 고치기" }));
    expect(screen.getByRole("heading", { name: /제공 교환/ })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "물품 제공" }));
    dialog = await screen.findByRole("alertdialog", { name: "바꾼 내용을 버릴까요?" });
    await user.click(within(dialog).getByRole("button", { name: "계속 고치기" }));
    expect(screen.getByRole("tab", { name: "물품 교환", selected: true })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "목록으로" }));
    dialog = await screen.findByRole("alertdialog", { name: "바꾼 내용을 버릴까요?" });
    await user.click(within(dialog).getByRole("button", { name: "버리기" }));
    const back = await screen.findByRole("button", { name: /교환하기/ });
    await waitFor(() => expect(back).toHaveFocus());
  });

  it("목록에 제공 비고가 보이고, 품목은 그대로 두고 비고만 고칠 수 있다", async () => {
    let sent: unknown;
    routes({
      "GET /api/provisions/exchangeable?customerId=7": () => ({ body: { provisions: [provision({ note: "두유 하나 더 원하심" })], days: 50 } }),
      "POST /api/provisions/50/exchange": (init) => {
        sent = JSON.parse(String(init?.body));
        return { body: { provision: provision({ note: "두유 대신 두부로 바꿔 달라고 하심", version: 1 }) } };
      },
    });
    const user = userEvent.setup();
    renderApp("/provision?tab=exchange");
    await user.type(await screen.findByRole("textbox", { name: "고객 이름" }), "김하{Enter}");
    expect(await screen.findByText("두유 하나 더 원하심")).toBeInTheDocument();
    expect(screen.getByText("제공 비고")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /교환하기/ }));

    const box = screen.getByRole("textbox", { name: /이번 제공 비고/ });
    expect(box).toHaveValue("두유 하나 더 원하심");
    expect(screen.getByRole("button", { name: /교환 기록하기/ })).toBeDisabled();
    // 같은 내용(앞뒤 빈칸만 다름)은 바뀐 게 아니다.
    await user.type(box, " ");
    expect(screen.getByRole("button", { name: /교환 기록하기/ })).toBeDisabled();
    await user.clear(box);
    await user.type(box, "두유 대신 두부로 바꿔 달라고 하심");
    const save = screen.getByRole("button", { name: /비고 고치기/ });
    expect(save).toBeEnabled();
    await user.click(save);
    const dialog = await screen.findByRole("alertdialog", { name: "이번 제공 비고를 고칠까요?" });
    expect(dialog).toHaveTextContent("품목은 그대로 두고 비고만 고쳐요.");
    await user.click(within(dialog).getByRole("button", { name: "비고 고치기" }));
    expect(await screen.findByText("이번 제공 비고를 고쳤어요.")).toBeInTheDocument();
    expect(sent).toEqual({
      version: 0,
      items: [
        { productId: 1, quantity: 1 },
        { originalItemId: 502, quantity: 2 },
      ],
      note: "두유 대신 두부로 바꿔 달라고 하심",
      confirm: {},
    });
  });

  it("비고만 고쳐도 목록으로 가기 전에 묻는다", async () => {
    const user = await openEditor();
    await user.type(screen.getByRole("textbox", { name: /이번 제공 비고/ }), "고침");
    await user.click(screen.getByRole("button", { name: "목록으로" }));
    expect(await screen.findByRole("alertdialog", { name: "바꾼 내용을 버릴까요?" })).toBeInTheDocument();
  });
});

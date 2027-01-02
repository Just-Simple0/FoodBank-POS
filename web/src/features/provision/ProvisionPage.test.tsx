import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomerHit, Product, Provision, ProvisionStatus } from "../../api/provision";
import { todayKst } from "../../lib/format";
import { mockFetch } from "../../test/fetchMock";
import { me } from "../../test/fixtures";
import { stubAnimate } from "../../test/motion";
import { renderApp } from "../../test/render";
import { FakeCounter } from "../../test/fakeCounter";

// Motion의 기능 묶음을 받지 못한 것으로 둔다(jsdom에서는 돌지 않는다). 그래도 화면은 움직임 없이 그대로 쓸 수 있어야 한다.
vi.mock("../../lib/motionFeatures", () => {
  throw new Error("받지 못함");
});
// 굴러가는 숫자는 시험 환경에서 스스로 그리지 못한다. 움직임을 켜고 보는 시험을 위해 글자로 바꾼다.
vi.mock("@number-flow/react", () => ({ default: ({ value }: { value: number }) => <span aria-hidden="true">{value}</span> }));

/** 알림음이 울린 횟수(#40). 한 번에 두 음이라 음 둘을 한 번으로 센다. 소리 장치는 한 번만 만들어 계속 쓰므로 파일 전체가 함께 쓴다. */
const sound = { notes: 0 };
class FakeAudioContext {
  currentTime = 0;
  state = "running";
  destination = {};
  createOscillator() {
    return { type: "", frequency: { value: 0 }, connect: <T,>(to: T) => to, start: () => void sound.notes++, stop: () => {} };
  }
  createGain() {
    return { gain: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} }, connect: <T,>(to: T) => to };
  }
}
beforeEach(() => {
  sound.notes = 0;
  vi.stubGlobal("AudioContext", FakeAudioContext);
});
const rings = () => sound.notes / 2;

// 모두 지어낸 가짜 데이터.
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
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
  customer: { ...hit(), status: "지원", address: "", note: "" },
  lastVisit: null,
  visitedThisMonth: null,
  lifeloveThisQuarter: false,
  quarter: "2026-Q4",
  lastProvision: null,
  ...over,
});
const rice: Product = { id: 1, name: "쌀 4kg", category: "곡류", price: 7, barcode: "2000000000015" };
const ramen: Product = { id: 2, name: "봉지라면", category: "라면", price: 2, barcode: null };
const cupRamen: Product = { id: 3, name: "컵라면", category: "라면", price: 1, barcode: null };

/** 예전 화면이 이 브라우저에 남겨 둔 임시 저장의 이름(직원 1, 기기 1). */
const OLD_DRAFT = () => `pos.provision.draft:1:1:${todayKst()}`;
const TUNA: Product = { id: 9, name: "참치캔", category: "통조림", price: 2.5, barcode: "2000000099026" };
/** 이 시험의 서버에 새 상품이 생긴다. */
const made = (p: Product) => (counter.products.push(p), p);
/** 지금 시험의 창구 서버. routes()를 부를 때마다 새로 만든다. */
let counter: FakeCounter;

/**
 * 상품 목록은 미리 받아 둔 것에서 찾는다. 바코드나 이름 찾기의 답을 따로 정한 시험은 목록을 아직 못 받은 것으로 보고 서버에 묻는 길을 본다.
 */
function routes(extra: Record<string, Parameters<typeof mockFetch>[0][string]> = {}) {
  const info = async (id: number) => {
    const r = await all[`GET /api/customers/${id}/provision-status`]?.(undefined, "");
    return (r?.body as ProvisionStatus | undefined) ?? null;
  };
  counter = new FakeCounter(info);
  counter.products = [rice, ramen, cupRamen];
  const asked = Object.keys(extra).some((k) => /products\/(barcode|search)/.test(k));
  const all: Parameters<typeof mockFetch>[0] = {
    ...counter.routes(),
    ...(asked ? { "GET /api/products/catalog*": () => ({ status: 503, body: { error: "BUSY", message: "잠깐" } }) } : {}),
    "GET /api/me": () => ({ body: me() }),
    "GET /api/admin/summary": () => ({ body: { pendingApprovals: 0, openNotifications: 0 } }),
    "GET /api/customers/search?q=%EA%B9%80%ED%95%98": () => ({ body: { customers: [hit()] } }),
    "GET /api/customers/7/provision-status": () => ({ body: status() }),
    "GET /api/category-policies": () => ({ body: { policies: [{ category: "라면", mode: "category", limit: 2, active: true }] } }),
    "GET /api/products/barcode/2000000000015": () => ({ body: { product: rice } }),
    "GET /api/products/search?q=%EB%9D%BC%EB%A9%B4": () => ({ body: { products: [ramen, cupRamen] } }),
    ...extra,
  };
  return mockFetch(all);
}

const customerBox = () => screen.findByRole("combobox", { name: "고객 찾기" });
/** 이름을 치고, 펼쳐진 목록에서 Enter로 고른다. */
async function pickCustomer(user: ReturnType<typeof userEvent.setup>, box: HTMLElement, typed: string, name: string) {
  await user.type(box, typed);
  await screen.findByRole("option", { name: new RegExp(name), selected: true });
  await user.type(box, "{Enter}");
}

async function addCustomer() {
  const user = userEvent.setup();
  renderApp("/provision");
  await pickCustomer(user, await customerBox(), "김하", "김하늘");
  await choose(user, "김하늘");
  return user;
}
/** 대기 고객 카드(고르는 단추). */
const card = async (name: string) => (await within(await screen.findByRole("list", { name: "대기 고객" })).findByText(name)).closest("button")!;
/** 대기에서 담을 고객을 고른다. */
async function choose(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await card(name));
  expect(await screen.findByRole("heading", { name })).toBeInTheDocument();
}
/** 아무도 대기에 없다. */
const expectNoQueue = () => expect(screen.queryByRole("list", { name: "대기 고객" })).not.toBeInTheDocument();

/** 오른쪽 점수 상자(합계). */
const score = (total: string) => screen.getByRole("img", { name: new RegExp(`^(합계|교환 후 합계) 점수 ${total}점,`) });
/** 기록 단추 자리의 확인 띠. */
const recordBar = () => screen.findByRole("group", { name: "이대로 기록할까요?" });

/** 기록을 누르고, 30점이 안 돼 묻는 띠(#99)에서 「이대로 기록」까지 누른다. 띠가 이미 떠 있으면 거기서 누른다. */
async function record(user: ReturnType<typeof userEvent.setup>) {
  const save = screen.queryByRole("button", { name: /제공 기록/ });
  if (save) await user.click(save);
  await user.click(within(await recordBar()).getByRole("button", { name: "이대로 기록" }));
}

/** 두 번째로 온 고객. */
const sea = {
  "GET /api/customers/search?q=%EA%B9%80%EB%B0%94": () => ({ body: { customers: [hit({ id: 8, name: "김바다" })] } }),
  "GET /api/customers/8/provision-status": () => ({ body: status({ customer: { ...hit({ id: 8, name: "김바다" }), status: "지원", address: "", note: "" } }) }),
};

const entry = () => screen.getByRole("combobox", { name: "바코드 또는 상품 이름" });

describe("물품 제공", () => {
  it("고객을 찾아 넣고, 바코드로 담고, 이름 후보는 골라야 담긴다", async () => {
    routes();
    const user = await addCustomer();
    // 고객을 고르면 다음 그림 때 상품 칸으로 초점이 간다.
    await waitFor(() => expect(entry()).toHaveFocus(), { timeout: 3000 });
    await user.type(entry(), "2000000000015{Enter}");
    const table = await screen.findByRole("table", { name: "담은 물품" });
    expect(within(table).getByText("쌀 4kg")).toBeInTheDocument();
    expect(score("7")).toBeInTheDocument();

    await user.type(entry(), "라면");
    await screen.findByRole("option", { name: /봉지라면/ });
    await user.keyboard("{Enter}");
    // 후보가 둘이라 저절로 담지 않는다.
    expect(within(table).queryByText("봉지라면")).not.toBeInTheDocument();
    expect(screen.getByText(/2개가 맞아요/)).toBeInTheDocument();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(await within(table).findByText("컵라면")).toBeInTheDocument();
    expect(score("8")).toBeInTheDocument();
  });

  it("찾던 중에 칸을 벗어나 목록이 닫혀도, 칸을 다시 누르면 치던 이름의 목록이 다시 열린다", async () => {
    routes();
    const user = userEvent.setup();
    renderApp("/provision");
    const box = await customerBox();
    await user.type(box, "김하");
    await screen.findByRole("option", { name: /김하늘/ });
    act(() => box.blur());
    expect(screen.queryByRole("option", { name: /김하늘/ })).not.toBeInTheDocument();
    await user.click(box);
    await user.click(await screen.findByRole("option", { name: /김하늘/, selected: true }));
    expect(await card("김하늘")).toBeInTheDocument();
  });

  it("움직임이 켜져 있어도 연달아 찍은 바코드가 모두 담기고, 찍을 때마다 그 줄이 번쩍인다", async () => {
    const { played, restore } = stubAnimate();
    try {
      routes();
      const user = await addCustomer();
      await waitFor(() => expect(entry()).toHaveFocus(), { timeout: 3000 });
      await user.type(entry(), "2000000000015{Enter}");
      await screen.findByRole("table", { name: "담은 물품" });
      await user.type(entry(), "2000000000015{Enter}");
      await waitFor(() => expect(score("14")).toBeInTheDocument());
      expect(entry()).toHaveFocus();
      expect(played.filter((p) => p.el.matches('[data-row="p1"]'))).toHaveLength(2);
    } finally {
      restore();
    }
  });

  it("분류 한도를 넘으면 표시하고, 서버에 다녀오지 않고 바로 물은 뒤 보낸다. 그사이 정책이 바뀌었으면 서버가 다시 묻는다", async () => {
    const bodies: unknown[] = [];
    routes({
      "GET /api/products/barcode/2000000000015": () => ({ body: { product: { ...ramen, barcode: "2000000000015" } } }),
      "POST /api/provisions": (init) => {
        const body = JSON.parse(String(init?.body));
        bodies.push(body);
        // 그사이 다른 자리에서 한도를 1로 바꿨다고 친다.
        const limit = 1;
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
    // 담는 동안 바로: 한도 칩, 넘은 줄, 점수 상자의 범례.
    await waitFor(() => expect(screen.getByRole("list", { name: "분류 한도" })).toHaveTextContent("라면 3 / 2개 · 1개 넘음"));
    expect(within(screen.getByRole("table", { name: "담은 물품" })).getByText("한도 넘음")).toBeInTheDocument();
    expect(screen.getByText("라면 6점 · 1개 넘음")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /제공 기록/ }));
    // 창을 띄우지 않고 단추 자리에서 묻는다. 커서는 「이대로 기록」에 있어 Enter면 된다.
    const bar = await recordBar();
    expect(screen.queryByRole("button", { name: /제공 기록/ })).not.toBeInTheDocument();
    expect(bar).toHaveTextContent("라면이 한도보다 1개 많아요(3개 · 한도 2개).");
    expect(within(bar).getByRole("button", { name: "이대로 기록" })).toHaveFocus();
    expect(bodies).toHaveLength(0);
    await user.keyboard("{Enter}");
    // 확인하는 사이 정책이 바뀌어 경고가 달라지면 띠를 닫지 않고 새 경고로 다시 묻는다.
    expect(await within(bar).findByText(/경고가 달라졌어요/)).toBeInTheDocument();
    expect(bar).toHaveTextContent("라면이 한도보다 2개 많아요(3개 · 한도 1개).");
    expect(within(bar).getByRole("button", { name: "이대로 기록" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText("김하늘님 제공을 기록했어요(6점).")).toBeInTheDocument();
    expect(bodies).toHaveLength(2);
    const [first, second] = bodies as { requestId: string; items: unknown; confirm: object }[];
    expect(first!.items).toEqual([{ productId: 2, quantity: 3 }]);
    // 확인하고 다시 보낼 때도 같은 요청 번호(두 번 기록 방지).
    expect(second!.requestId).toBe(first!.requestId);
    // 보여 준 경고만 승인한다.
    expect(first!.confirm).toEqual({ categoryLimits: [{ category: "라면", mode: "category", limit: 2, quantity: 3 }], lifeloveRepeat: false });
    expect(second!.confirm).toEqual({ categoryLimits: [{ category: "라면", mode: "category", limit: 1, quantity: 3 }], lifeloveRepeat: false });
    // 기록하면 대기에서 빠진다.
    await waitFor(() => expect(screen.queryByRole("heading", { name: "김하늘" })).not.toBeInTheDocument());
  });

  it("이번 달에 이미 받은 고객은 대기에 넣을 수 없다", async () => {
    routes({ "GET /api/customers/7/provision-status": () => ({ body: status({ visitedThisMonth: "2026-12-02" }) }) });
    const user = userEvent.setup();
    renderApp("/provision");
    const search = await customerBox();
    await pickCustomer(user, search, "김하", "김하늘");
    expect(await screen.findByRole("alert")).toHaveTextContent("김하늘님은 이번 달 12. 2.에 이미 받아 갔어요. 한 달에 한 번만 제공할 수 있어요.");
    expectNoQueue();
    expect(search).toHaveFocus();
  });

  it("대기에 넣은 뒤 다른 자리에서 먼저 제공했으면 기록할 수 없다", async () => {
    localStorage.setItem(
      OLD_DRAFT(),
      JSON.stringify({ v: 1, active: 7, visitors: [{ customerId: 7, lifelove: false, lines: [{ key: "p1", productId: 1, name: "쌀 4kg", category: "곡류", price: 7, quantity: 1 }] }] }),
    );
    routes({ "GET /api/customers/7/provision-status": () => ({ body: status({ visitedThisMonth: "2026-12-02" }) }) });
    renderApp("/provision");
    expect(await screen.findByRole("alert")).toHaveTextContent("이번 달 12. 2.에 이미 받아 갔어요");
    expect(screen.getByRole("button", { name: /제공 기록/ })).toBeDisabled();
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
    const search = await customerBox();
    await user.type(search, "김하{Enter}");
    await user.type(search, "나");
    release();
    await user.type(search, "{Enter}");
    await new Promise((r) => setTimeout(r, 20));
    expectNoQueue();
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
    expect(await screen.findByText("상품을 찾지 못했어요. 연결을 확인하고 Enter를 다시 눌러 주세요.")).toBeInTheDocument();
    expect(screen.queryByText(/결과가 오면 이어서 담을게요/)).not.toBeInTheDocument();
    fail = false;
    await user.type(entry(), "{Enter}");
    const table = await screen.findByRole("table", { name: "담은 물품" });
    expect(within(table).getByText("봉지라면")).toBeInTheDocument();
  });

  it("보내는 동안에는 담은 내용을 바꿀 수 없다. 그때 찍은 바코드는 사라지지 않고, 담지 않았다고 알린다", async () => {
    const bodies: { items: unknown; lifelove: boolean; confirm: object }[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    routes({
      "GET /api/products/barcode/2000000000015": () => ({ body: { product: { ...ramen, barcode: "2000000000015" } } }),
      "POST /api/provisions": async (init) => {
        const body = JSON.parse(String(init?.body));
        bodies.push(body);
        await gate;
        return { status: 201, body: { provision: { id: 1, total: 5 } } };
      },
    });
    const user = await addCustomer();
    await user.clear(screen.getByRole("textbox", { name: "수량" }));
    await user.type(screen.getByRole("textbox", { name: "수량" }), "3");
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물품" });

    await user.click(screen.getByRole("button", { name: /제공 기록/ }));
    await user.click(within(await recordBar()).getByRole("button", { name: "이대로 기록" }));
    const lifelove = screen.getByRole("checkbox", { name: /생명사랑/ });
    await waitFor(() => expect(lifelove).toBeDisabled());
    await user.click(lifelove);
    expect(lifelove).not.toBeChecked();
    expect(screen.getByRole("button", { name: "봉지라면 하나 더" })).toBeDisabled();
    // 칸은 열려 있어 스캐너가 쏟은 글자가 갈 곳을 잃지 않는다.
    expect(entry()).toBeEnabled();
    const rang = rings();
    await user.type(entry(), "2000000000015{Enter}");
    expect(await screen.findByText(/기록하는 중이라 .*담지 않았어요/)).toBeInTheDocument();
    expect(rings()).toBe(rang + 1);
    release();
    expect(await screen.findByText("김하늘님 제공을 기록했어요(5점).")).toBeInTheDocument();
    // 기록이 끝나 칸이 사라져도 담지 않았다는 알림은 남는다.
    expect(screen.getByText(/기록하는 중이라 .*담지 않았어요/)).toBeInTheDocument();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!.items).toEqual([{ productId: 2, quantity: 3 }]);
    expect(bodies[0]!.lifelove).toBe(false);
    expect(bodies[0]!.confirm).toEqual({ categoryLimits: [{ category: "라면", mode: "category", limit: 2, quantity: 3 }], lifeloveRepeat: false });
  });

  it("고르면 서버의 답을 기다리지 않고 바로 대기에 들어가 담을 수 있고, 이어 친 이름은 그대로다", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    routes({
      "GET /api/customers/7/provision-status": async () => {
        await gate;
        return { body: status({ lastProvision: { providedAt: "2026-11-03T02:00:00.000Z", total: 12 } }) };
      },
    });
    counter.before = () => gate;
    const user = userEvent.setup();
    renderApp("/provision");
    const search = await customerBox();
    await pickCustomer(user, search, "김하", "김하늘");
    await user.type(search, "박");
    expect(await card("김하늘")).toHaveTextContent("아직 안 담음");
    await choose(user, "김하늘");
    await user.type(entry(), "2000000000015{Enter}");
    // 상품 목록도 아직 못 받았으면 바코드 하나만 서버에 묻는다. 여기서는 받아 두었다.
    expect(score("7")).toBeInTheDocument();
    expect(screen.queryByText("지난 제공 없음")).not.toBeInTheDocument();
    expect(counter.ops).toEqual([]);
    expect(search).toHaveValue("박");
    release();
    await waitFor(() => expect(counter.cart(7)).toEqual([["쌀 4kg", 1]]));
    expect(await screen.findByText(/· 12점/)).toBeInTheDocument();
    expect(score("7")).toBeInTheDocument();
  });

  it("넣은 뒤에야 이번 달에 받은 고객인 것을 알았으면 대기에서 빼고 날짜와 함께 알린다", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    routes({
      "GET /api/customers/7/provision-status": async () => {
        await gate;
        return { body: status({ visitedThisMonth: "2026-12-02" }) };
      },
      "POST /api/counter/ops": async (init) => {
        const { ops } = JSON.parse(String(init?.body)) as { ops: { opId: string }[] };
        await gate;
        const look = (await (await fetch("/api/counter")).json()) as object;
        return { body: { ...look, results: ops.map((o) => ({ opId: o.opId, status: "refused", code: "MONTHLY_LIMIT", message: "이번 달에 이미 받아 간 고객이에요.", visitDate: "2026-12-02" })) } };
      },
    });
    const user = userEvent.setup();
    renderApp("/provision");
    await pickCustomer(user, await customerBox(), "김하", "김하늘");
    await card("김하늘");
    release();
    expect(await screen.findByText(/김하늘님은 이번 달 12\. 2\.에 이미 받아 갔어요/)).toBeInTheDocument();
    await waitFor(expectNoQueue);
    expect(rings()).toBe(1);
  });

  it("한 글자 상품도 이름으로 찾아 담는다", async () => {
    const grain = { id: 4, name: "쌀", category: "곡류", price: 5, barcode: null };
    routes({ "GET /api/products/search?q=%EC%8C%80": () => ({ body: { products: [grain] } }) });
    counter.products.push(grain);
    const user = await addCustomer();
    await user.type(entry(), "쌀{Enter}");
    const table = await screen.findByRole("table", { name: "담은 물품" });
    expect(within(table).getByText("쌀")).toBeInTheDocument();
  });

  it("자정을 넘기면 어제 대기는 비워지고, 담던 것이 기록되지 않았다고 알린다", async () => {
    routes();
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await waitFor(() => expect(counter.cart(7)).toEqual([["쌀 4kg", 1]]));
    counter.day = "2026-12-24";
    counter.visitors = [];
    expect(await screen.findByText("날이 바뀌어 대기가 비워졌어요")).toBeInTheDocument();
    expectNoQueue();
    expect(await customerBox()).toHaveFocus();
  });

  it("30점을 넘으면 기록할 수 없다", async () => {
    routes();
    const user = await addCustomer();
    await user.clear(screen.getByRole("textbox", { name: "수량" }));
    await user.type(screen.getByRole("textbox", { name: "수량" }), "5");
    await user.type(entry(), "2000000000015{Enter}");
    expect(await screen.findByText("5점 넘음")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /제공 기록/ })).toBeDisabled();
    expect(screen.getByText("합계가 30점을 넘어요. 물품을 빼 주세요.")).toBeInTheDocument();
  });

  it("처음 보는 바코드는 그 자리에 등록 칸이 열리고, 등록하면 담긴다", async () => {
    let created: unknown;
    routes({
      "GET /api/products/barcode/2000000099026": () => ({ status: 404, body: { error: "PRODUCT_NOT_FOUND", message: "등록되지 않은 바코드예요." } }),
      "GET /api/products/categories": () => ({ body: { categories: ["통조림"] } }),
      "POST /api/products": (init) => {
        created = JSON.parse(String(init?.body));
        return { status: 201, body: { product: made(TUNA) } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000099026{Enter}");
    const panel = await screen.findByRole("form", { name: "처음 보는 바코드예요" });
    expect(panel).toHaveTextContent("2000000099026 · 등록하면 김하늘님에게 바로 담겨요");
    // 찍은 바코드로 이미 채워졌으니 따로 적지 않는다. 화면은 가리지 않는다.
    expect(within(panel).queryByRole("textbox", { name: "바코드" })).not.toBeInTheDocument();
    expect(panel).not.toHaveTextContent("비워");
    expect(within(panel).getByRole("textbox", { name: "상품 이름" })).toHaveFocus();
    expect(screen.getByRole("button", { name: /제공 기록/ })).toBeDisabled();
    await user.type(within(panel).getByRole("textbox", { name: "상품 이름" }), "참치캔");
    await user.type(within(panel).getByRole("combobox", { name: "분류" }), "통조림");
    const price = within(panel).getByRole("textbox", { name: "점수" });
    await user.type(price, "2.3{Enter}");
    expect(await within(panel).findByText("점수는 0부터 999.5까지 0.5점 단위로 적어 주세요(예: 1, 1.5).")).toBeInTheDocument();
    expect(price).toHaveFocus();
    await user.clear(price);
    await user.type(price, "2.5{Enter}");
    const table = await screen.findByRole("table", { name: "담은 물품" });
    expect(within(table).getByText("참치캔")).toBeInTheDocument();
    expect(created).toEqual({ name: "참치캔", category: "통조림", price: 2.5, barcode: "2000000099026" });
    expect(screen.queryByRole("form", { name: "처음 보는 바코드예요" })).not.toBeInTheDocument();
    expect(entry()).toHaveFocus();
  });

  it("담아 둔 것은 서버에 있어 새로 고쳐도 담던 고객 그대로다. 이 브라우저에는 대기 번호만 남긴다", async () => {
    routes();
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await waitFor(() => expect(counter.cart(7)).toEqual([["쌀 4kg", 1]]));
    // 잠그는 시간을 세는 것(pinLocal.ts)밖에 없다.
    expect(Object.keys(localStorage)).toEqual(["pos.pin.activity"]);
    expect(JSON.stringify({ ...sessionStorage })).toBe(JSON.stringify({ "pos.counter.on": `1:${counter.visitors[0]!.id}` }));
    cleanup();
    renderApp("/provision");
    expect(await screen.findByRole("heading", { name: "김하늘" })).toBeInTheDocument();
    expect(score("7")).toBeInTheDocument();
    await waitFor(() => expect(entry()).toHaveFocus());
  });

  it("예전 화면이 이 브라우저에 남겨 둔 대기를 한 번 서버로 옮기고 지운다. 다른 날 것은 지운다", async () => {
    localStorage.setItem("pos.provision.draft:1:1:2000-01-01", "{}");
    localStorage.setItem(
      OLD_DRAFT(),
      JSON.stringify({
        v: 1,
        active: 7,
        visitors: [{ customerId: 7, lifelove: true, lines: [{ key: "p1", productId: 1, name: "쌀 4kg", category: "곡류", price: 7, quantity: 2 }] }],
      }),
    );
    routes();
    renderApp("/provision");
    expect(await screen.findByRole("heading", { name: "김하늘" })).toBeInTheDocument();
    expect(score("14")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /생명사랑/ })).toBeChecked();
    expect(localStorage.getItem("pos.provision.draft:1:1:2000-01-01")).toBeNull();
    await waitFor(() => expect(localStorage.getItem(OLD_DRAFT())).toBeNull());
    expect(counter.cart(7)).toEqual([["쌀 4kg", 2]]);
    // 옮긴 것은 이 화면에서 한 일이 아니라 되돌리기에 들어가지 않는다.
    expect(screen.queryByRole("button", { name: "되돌리기" })).toBeDisabled();
  });

  it("Ctrl+Z로 되돌린다(글자 칸 밖에서)", async () => {
    routes();
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    const table = await screen.findByRole("table", { name: "담은 물품" });
    expect(within(table).getByText("쌀 4kg")).toBeInTheDocument();
    await user.click(screen.getByRole("heading", { name: "김하늘" }));
    await user.keyboard("{Control>}z{/Control}");
    expect(await screen.findByText("담긴 물품이 없어요")).toBeInTheDocument();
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
    await screen.findByRole("table", { name: "담은 물품" });
    await record(user);
    expect(await screen.findByText(/다시 누르면 같은 기록인지 확인해요/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "이대로 기록" })).not.toHaveAttribute("aria-busy"));
    await record(user);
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
    await screen.findByRole("table", { name: "담은 물품" });
    await record(user);
    await waitFor(() => expect(screen.getByRole("button", { name: "이대로 기록" })).not.toHaveAttribute("aria-busy"));
    await record(user);
    expect((await screen.findAllByText(/다른 자리에서 지워졌어요/)).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByRole("button", { name: /제공 기록/ })).toBeEnabled());
    await record(user);
    expect((await screen.findAllByText("김하늘님 제공을 기록했어요(7점).")).length).toBeGreaterThan(0);
    expect(bodies[1]!.requestId).toBe(bodies[0]!.requestId);
    expect(bodies[2]!.requestId).not.toBe(bodies[0]!.requestId);
  });

  it("경고 확인 뒤 답을 못 받고 그사이 지워졌으면 확인 띠를 닫고, 다음에는 새 요청 번호로 보낸다", async () => {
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
        if (bodies.length === 1) throw new TypeError("network");
        if (bodies.length === 2) return { status: 409, body: { error: "REQUEST_DELETED", message: "이 제공은 기록된 뒤 다른 자리에서 지워졌어요. 통계에서 제공 내역을 확인해 주세요." } };
        return { status: 201, body: { provision: { id: 2, total: 6 } } };
      },
    });
    const user = await addCustomer();
    await user.clear(screen.getByRole("textbox", { name: "수량" }));
    await user.type(screen.getByRole("textbox", { name: "수량" }), "3");
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물품" });
    await user.click(screen.getByRole("button", { name: /제공 기록/ }));
    const bar = await recordBar();
    await user.click(within(bar).getByRole("button", { name: "이대로 기록" }));
    expect((await screen.findAllByText(/김하늘님 제공이 기록됐는지 아직 몰라요/)).length).toBeGreaterThan(0);
    // 같은 띠에서 다시 누른다 → 그사이 지워졌다는 답 → 띠를 닫고 알린다.
    await user.click(within(bar).getByRole("button", { name: "이대로 기록" }));
    expect((await screen.findAllByText(/다른 자리에서 지워졌어요/)).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByRole("group", { name: "이대로 기록할까요?" })).toBeNull());
    expect(bodies[1]!.requestId).toBe(bodies[0]!.requestId);
    // 새로 시작하면 새 요청 번호로, 경고도 다시 묻는다.
    await user.click(screen.getByRole("button", { name: /제공 기록/ }));
    await user.click(within(await recordBar()).getByRole("button", { name: "이대로 기록" }));
    expect((await screen.findAllByText("김하늘님 제공을 기록했어요(6점).")).length).toBeGreaterThan(0);
    expect(bodies).toHaveLength(3);
    expect(bodies[2]!.requestId).not.toBe(bodies[0]!.requestId);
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
    const table = await screen.findByRole("table", { name: "담은 물품" });
    const qty = within(table).getByRole("textbox", { name: /쌀 4kg/ });
    await user.clear(qty);
    await user.type(qty, "3{Control>}{Enter}{/Control}");
    expect(await recordBar()).toHaveTextContent("합계가 21점이에요. 9점 더 담을 수 있어요.");
    await user.keyboard("{Enter}");
    expect(await screen.findByText("김하늘님 제공을 기록했어요(21점).")).toBeInTheDocument();
    expect(body!.items).toEqual([{ productId: 1, quantity: 3 }]);
  });

  it("이름으로 찾는 동안에는 바코드가 아니라 상품을 찾는 중이라고 적는다", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    routes({
      "GET /api/products/search?q=%EC%BB%B5": async () => {
        await gate;
        return { body: { products: [cupRamen] } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    const table = await screen.findByRole("table", { name: "담은 물품" });
    await user.type(entry(), "컵{Enter}");
    expect(await screen.findByText("상품을 찾는 중이에요. 다 담기면 기록할 수 있어요.")).toBeInTheDocument();
    release();
    expect(await within(table).findByText("컵라면")).toBeInTheDocument();
  });

  it("바코드를 찾는 동안에는 기록하지 않는다", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let recorded = 0;
    routes({
      "POST /api/provisions": () => {
        recorded++;
        return { status: 500, body: {} };
      },
      ...sea,
      "GET /api/products/barcode/2000000000022": async () => {
        await gate;
        return { body: { product: { ...cupRamen, barcode: "2000000000022" } } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물품" });
    await user.type(entry(), "2000000000022{Enter}");
    const save = screen.getByRole("button", { name: /제공 기록/ });
    expect(await screen.findByText("바코드를 찾는 중이에요. 다 담기면 기록할 수 있어요.")).toBeInTheDocument();
    // 찍을 때마다 단추가 흐려지지 않는다. 그사이 누르면 기록하지 않고 까닭을 알린다.
    expect(save).toBeEnabled();
    await user.click(save);
    expect(await screen.findAllByText("바코드를 찾는 중이에요. 다 담기면 기록할 수 있어요.")).toHaveLength(2);
    expect(recorded).toBe(0);
    // 찾는 동안에도 온 고객을 대기에 넣을 수는 있지만, 그 고객으로 바꾸거나 이 고객을 뺄 수 없다(바꾸면 찾던 물건이 빠진다).
    await pickCustomer(user, await customerBox(), "김바", "김바다");
    await user.click(await card("김바다"));
    expect(await screen.findByText("상품을 찾는 중이에요. 끝난 뒤에 고객을 바꿀 수 있어요.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "김하늘" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "김하늘 대기에서 빼기" })).toBeDisabled();
    release();
    expect(await within(screen.getByRole("table", { name: "담은 물품" })).findByText("컵라면")).toBeInTheDocument();
  });

  it("다른 고객을 확인하는 사이 바코드 조회가 시작돼도 대기에만 들어가고 담던 고객은 그대로다", async () => {
    let releaseStatus!: () => void;
    const statusGate = new Promise<void>((r) => (releaseStatus = r));
    let releaseScan!: () => void;
    const scanGate = new Promise<void>((r) => (releaseScan = r));
    routes({
      "GET /api/customers/search?q=%EA%B9%80%EB%B0%94": () => ({ body: { customers: [hit({ id: 8, name: "김바다" })] } }),
      "GET /api/customers/8/provision-status": async () => {
        await statusGate;
        return { body: status({ customer: { ...hit({ id: 8, name: "김바다" }), status: "지원", address: "", note: "" } }) };
      },
      "GET /api/products/barcode/2000000000022": async () => {
        await scanGate;
        return { body: { product: { ...cupRamen, barcode: "2000000000022" } } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물품" });
    // 김바다를 넣으려고 확인을 보낸 뒤, 답이 오기 전에 김하늘 칸에서 바코드를 찍는다.
    await pickCustomer(user, await customerBox(), "김바", "김바다");
    await user.type(entry(), "2000000000022{Enter}");
    await screen.findByText("바코드를 찾는 중이에요. 다 담기면 기록할 수 있어요.");
    releaseStatus();
    expect(await card("김바다")).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("heading", { name: "김하늘" })).toBeInTheDocument();
    releaseScan();
    expect(await within(screen.getByRole("table", { name: "담은 물품" })).findByText("컵라면")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "김하늘" })).toBeInTheDocument();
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
    const table = await screen.findByRole("table", { name: "담은 물품" });
    expect(within(table).getByRole("textbox", { name: /쌀 4kg/ })).toHaveValue("3");
  });

  it("처음 보는 바코드가 연달아 나오면 줄을 세워 하나씩 등록 칸을 연다", async () => {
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
      "POST /api/products": () => ({ status: 201, body: { product: made(TUNA) } }),
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000099026{Enter}2000000099019{Enter}");
    release();
    const panel = () => screen.findByRole("form", { name: "처음 보는 바코드예요" });
    expect(await panel()).toHaveTextContent("2000000099026 · 등록하면");
    expect(await screen.findByText(/처음 보는 바코드가 하나 더 있어요\(2000000099019\)/)).toBeInTheDocument();
    await user.type(within(await panel()).getByRole("textbox", { name: "상품 이름" }), "참치캔");
    await user.type(within(await panel()).getByRole("textbox", { name: "점수" }), "2.5{Enter}");
    await waitFor(async () => expect(await panel()).toHaveTextContent("2000000099019 · 등록하면"));
    expect(within(await panel()).getByRole("textbox", { name: "상품 이름" })).toHaveValue("");
    expect(within(await panel()).getByRole("textbox", { name: "상품 이름" })).toHaveFocus();
    expect(within(screen.getByRole("table", { name: "담은 물품" })).getByText("참치캔")).toBeInTheDocument();
    // Esc로 닫으면 상품 칸으로 돌아가고, 다시 열 수 있다.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("form", { name: "처음 보는 바코드예요" })).not.toBeInTheDocument();
    expect(entry()).toHaveFocus();
    expect(screen.getByRole("button", { name: "새 상품으로 등록" })).toBeInTheDocument();
  });

  it("생명사랑을 누른 뒤 찍은 바코드도 상품 칸으로 간다", async () => {
    routes();
    const user = await addCustomer();
    await user.click(screen.getByRole("checkbox", { name: /생명사랑/ }));
    await user.keyboard("2000000000015{Enter}");
    const table = await screen.findByRole("table", { name: "담은 물품" });
    expect(within(table).getByText("쌀 4kg")).toBeInTheDocument();
  });

  it("수량 칸에 바코드가 찍히면 수량을 바꾸지 않고 상품으로 담는다", async () => {
    routes({ "GET /api/products/barcode/2000000000022": () => ({ body: { product: { ...cupRamen, barcode: "2000000000022" } } }) });
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    const table = await screen.findByRole("table", { name: "담은 물품" });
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
    await screen.findByRole("table", { name: "담은 물품" });
    expect(noteBox()).toHaveAttribute("maxLength", "200");
    expect(noteBox()).toHaveValue("");
    await user.type(noteBox(), "  쌀은 다음 방문 때 드리기로 함 ");
    expect(screen.getByText(/\/200자/)).toHaveTextContent("20/200자");
    // 비고 칸에서 친 숫자는 상품 칸으로 가지 않는다.
    await user.type(noteBox(), "2");
    expect(noteBox()).toHaveValue("  쌀은 다음 방문 때 드리기로 함 2");
    await record(user);
    await waitFor(() => expect(sent?.note).toBe("쌀은 다음 방문 때 드리기로 함 2"));
  });

  it("비워 두면 빈 글자로 보내고, 적던 비고는 서버에 남아 다른 PC에도 보인다", async () => {
    let sent: { note?: string } | undefined;
    routes({
      "POST /api/provisions": (init) => {
        sent = JSON.parse(String(init?.body));
        return { status: 201, body: { provision: { id: 1, total: 7 } } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물품" });
    await user.type(noteBox(), "다음에 두부");
    // 치기를 멈추면 다른 PC에도 보인다.
    await waitFor(() => expect(counter.visitors[0]!.note).toBe("다음에 두부"));
    await user.clear(noteBox());
    await record(user);
    await waitFor(() => expect(sent?.note).toBe(""));
  });

  it("비고에 주민번호 모양을 적으면 칸 아래에 알리고, 서버에 보내지도 이 PC에 남기지도 않는다", async () => {
    routes({});
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물품" });
    await user.type(noteBox(), "보호자 900101-1234567 연락");
    expect(screen.getByText("주민등록번호는 적지 않아요.")).toBeInTheDocument();
    expect(noteBox()).toHaveAttribute("aria-invalid", "true");
    act(() => noteBox().blur());
    await new Promise((r) => setTimeout(r, 900));
    expect(counter.visitors[0]!.note).toBe("");
    // 적은 것이 조용히 빠진 채 기록되지 않는다.
    await user.click(screen.getByRole("button", { name: /제공 기록/ }));
    expect(await screen.findByText("비고에 주민등록번호가 있어요. 지우고 기록해 주세요.")).toBeInTheDocument();
    expect(noteBox()).toHaveFocus();
    expect(counter.recorded.size).toBe(0);
    // 다른 화면으로 가면 그 부분만 빼고 남긴다.
    await user.click(screen.getByRole("tab", { name: "물품 교환" }));
    await waitFor(() => expect(counter.visitors[0]!.note).toBe("보호자 연락"));
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }, counter.ops])).not.toContain("1234567");
  });
});

describe("고객 찾아 대기에 넣기(PRV-02)", () => {
  const cloud = hit({ id: 9, name: "김하구름", birth: null, phone: null });
  const two = { "GET /api/customers/search?q=%EA%B9%80%ED%95%98": () => ({ body: { customers: [hit(), cloud] } }) };

  it("처음 열면 찾기 칸에 커서가 있고, ↑↓로 고른 분의 미리보기를 보고 Enter로 넣는다", async () => {
    routes({
      ...two,
      "GET /api/customers/9/provision-status": () => ({
        body: status({ customer: { ...cloud, status: "지원", address: "가나동 12-3", note: "계단 오르기 힘드심" }, lastVisit: "2026-11-20" }),
      }),
    });
    const user = userEvent.setup();
    renderApp("/provision");
    const box = await customerBox();
    await waitFor(() => expect(box).toHaveFocus());
    expect(screen.getByRole("button", { name: /제공 기록/ })).toBeDisabled();
    await user.keyboard("김하");
    expect(await screen.findByText(/‘김하’로 시작하는 지원 고객 2명/)).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /김하늘/ })).toHaveTextContent("여 · 1948. 3. 12. · 010-0000-0001");
    expect(screen.getByRole("option", { name: /김하구름/ })).toHaveTextContent("여 · 생년월일 없음 · 전화번호 없음");
    await user.keyboard("{ArrowDown}");
    expect(await screen.findByText("비고: 계단 오르기 힘드심")).toBeInTheDocument();
    expect(screen.getByText("여 · 가나동 12-3")).toBeInTheDocument();
    expect(screen.getByText("최근 방문 2026. 11. 20.")).toBeInTheDocument();
    await user.keyboard("{Enter}");
    // 대기에만 들어간다. 고르기 전에는 담는 칸이 없고, 찾기 칸은 비워진 채 초점이 남는다.
    expect(await card("김하구름")).not.toHaveAttribute("aria-current");
    expect(box).toHaveValue("");
    expect(box).toHaveFocus();
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "바코드 또는 상품 이름" })).not.toBeInTheDocument();
    expect(screen.getByText("담을 고객을 골라 주세요")).toBeInTheDocument();
  });

  it("결과가 오기 전에 누른 Enter로는 넣지 않고 목록을 보여 준다(한 명이어도 확인)", async () => {
    routes();
    const user = userEvent.setup();
    renderApp("/provision");
    await user.type(await customerBox(), "김하{Enter}");
    expect(await screen.findByRole("option", { name: /김하늘/ })).toBeInTheDocument();
    expectNoQueue();
  });

  it("맞는 고객이 없으면 알리고 고객 탭으로 갈 수 있다", async () => {
    routes({ "GET /api/customers/search?q=%EB%B0%95%EA%B0%80": () => ({ body: { customers: [] } }) });
    const user = userEvent.setup();
    const { router } = renderApp("/provision");
    await user.type(await customerBox(), "박가");
    expect(await screen.findByText("‘박가’로 시작하는 지원 고객이 없어요. 이름을 다시 확인해 주세요.")).toBeInTheDocument();
    await user.tab();
    expect(screen.getByRole("button", { name: "새 고객 추가" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/customers/new"));
  });

  it("찾지 못하면 칸 아래에 알리고 Enter로 다시 찾는다", async () => {
    let fail = true;
    routes({
      "GET /api/customers/search?q=%EA%B9%80%ED%95%98": () => (fail ? { status: 500, body: { error: "INTERNAL", message: "잠깐 문제" } } : { body: { customers: [hit()] } }),
    });
    const user = userEvent.setup();
    renderApp("/provision");
    await user.type(await customerBox(), "김하");
    expect(await screen.findByText("고객을 찾지 못했어요. 잠시 뒤 다시 찾아 주세요.")).toBeInTheDocument();
    fail = false;
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("option", { name: /김하늘/ })).toBeInTheDocument();
  });

  it("담은 게 있는 고객을 빼려면 묻고, 취소하면 빼기 단추로 돌아온다", async () => {
    routes();
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물품" });
    const x = screen.getByRole("button", { name: "김하늘 대기에서 빼기" });
    await user.click(x);
    const dialog = await screen.findByRole("alertdialog", { name: "김하늘님을 대기에서 뺄까요?" });
    expect(dialog).toHaveTextContent("담아 둔 물품 1가지도 함께 지워져요.");
    expect(within(dialog).getByRole("button", { name: "대기에서 빼기" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(x).toHaveFocus());
    await user.click(x);
    await user.keyboard("{Enter}");
    await waitFor(async () => expect(await customerBox()).toHaveFocus());
    expect(screen.getByText("지금 담을 고객이 없어요")).toBeInTheDocument();
  });
});

describe("고객이 이어서 올 때", () => {
  it("이름을 이어 쳐서 여러 명을 넣고, 빈 찾기 칸에서 ↓로 가서 Enter로 골라야 담는다", async () => {
    routes(sea);
    const user = userEvent.setup();
    renderApp("/provision");
    const box = await customerBox();
    await waitFor(() => expect(box).toHaveFocus());
    for (const [typed, name] of [["김하", "김하늘"], ["김바", "김바다"]] as const) {
      await user.keyboard(typed);
      await screen.findByRole("option", { name: new RegExp(name), selected: true });
      await user.keyboard("{Enter}");
      await card(name);
      await waitFor(() => expect(box).toHaveValue(""));
      expect(box).toHaveFocus();
    }
    await user.keyboard("{ArrowDown}");
    expect(await card("김하늘")).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(await card("김바다")).toHaveFocus();
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(box).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(await screen.findByRole("heading", { name: "김바다" })).toBeInTheDocument();
    await waitFor(() => expect(entry()).toHaveFocus());
  });

  it("담는 중에 새 고객을 넣거나 대기에 있는 고객을 다시 넣어도 담던 고객은 그대로고, 이미 있다고 알린다", async () => {
    routes(sea);
    const user = await addCustomer();
    const box = await customerBox();
    await pickCustomer(user, box, "김바", "김바다");
    await card("김바다");
    expect(screen.getByRole("heading", { name: "김하늘" })).toBeInTheDocument();
    expect(box).toHaveFocus();
    await pickCustomer(user, box, "김바", "김바다");
    expect(await screen.findByText("김바다님은 이미 대기에 있어요.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "김하늘" })).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "대기 고객" })).getAllByRole("listitem")).toHaveLength(2);
    expect(box).toHaveValue("");
    expect(box).toHaveFocus();
  });

  it("기록하는 중에 찾기 칸에 찍힌 바코드의 안내는 기록이 끝난 뒤에도 남는다", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    routes({
      ...sea,
      "POST /api/provisions": async () => {
        await gate;
        return { status: 201, body: { provision: { id: 1, total: 7 } } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물품" });
    await record(user);
    const box = await customerBox();
    await user.type(box, "2000000000015{Enter}");
    const note = "기록하는 중이라 아직 담지 않았어요. 끝난 뒤에 다시 찍어 주세요.";
    expect(await screen.findByText(note)).toBeInTheDocument();
    release();
    expect(await screen.findByText("지금 담을 고객이 없어요")).toBeInTheDocument();
    expect(screen.getByText(note)).toBeInTheDocument();
    // 다음 고객 이름을 치면 걷힌다.
    await user.type(box, "김");
    expect(screen.queryByText(note)).not.toBeInTheDocument();
  });

  it("찾기 칸에 찍힌 바코드는 고른 고객에게 담고, 고른 고객이 없으면 먼저 고르라고 알린다", async () => {
    const { calls } = routes(sea);
    const user = userEvent.setup();
    renderApp("/provision");
    const box = await customerBox();
    await user.type(box, "2000000000015{Enter}");
    expect(await screen.findByText("고객을 먼저 대기에 넣고 골라 주세요.")).toBeInTheDocument();
    await pickCustomer(user, box, "김하", "김하늘");
    // 대기 카드에 초점이 있을 때 찍혀도 그 고객이 골라지지 않는다.
    await card("김하늘");
    await user.keyboard("{ArrowDown}");
    expect(await card("김하늘")).toHaveFocus();
    await user.keyboard("2000000000015{Enter}");
    expect(await screen.findByText(/담을 고객을 먼저 골라 주세요/)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "김하늘" })).not.toBeInTheDocument();
    expect(calls.some((c) => c.url.includes("/api/products/barcode/"))).toBe(false);
    expect(box).toHaveValue("");
    await user.keyboard("{ArrowDown}{Enter}");
    await screen.findByRole("heading", { name: "김하늘" });
    expect(screen.queryByText(/담을 고객을 먼저 골라 주세요/)).not.toBeInTheDocument();
    // 담던 중 이름을 적다 만 찾기 칸에 찍혀도 담던 고객에게 담긴다.
    await user.type(box, "김2000000000015{Enter}");
    expect(await within(await screen.findByRole("table", { name: "담은 물품" })).findByText("쌀 4kg")).toBeInTheDocument();
    expect(box).toHaveValue("");
    expect(entry()).toHaveFocus();
  });

  it("찾기 칸에 바코드가 잘못 읽히면 이름으로 찾지 않고 다시 찍으라고 알린다", async () => {
    const { calls } = routes();
    const user = await addCustomer();
    const box = await customerBox();
    for (const wrong of ["2000000000016", "200000000"]) {
      const before = rings();
      await user.type(box, `${wrong}{Enter}`);
      expect(await screen.findByText(/바코드 숫자가 맞지 않아요/)).toBeInTheDocument();
      expect(rings()).toBe(before + 1);
      expect(box).toHaveValue("");
    }
    expect(calls.some((c) => c.url.includes("/api/products/barcode/"))).toBe(false);
    // Enter가 늦게 와도 그사이 이름으로 찾지 않는다
    await user.type(box, "2000000000016");
    await act(() => new Promise((r) => setTimeout(r, 200)));
    expect(calls.some((c) => c.url.includes("/api/customers/search?q=2000000000016"))).toBe(false);
    expect(screen.queryByText(/시작하는 지원 고객이 없어요/)).not.toBeInTheDocument();
    await user.clear(box);
    await user.type(box, "2000000000015{Enter}");
    expect(await screen.findByRole("table", { name: "담은 물품" })).toBeInTheDocument();
    expect(screen.queryByText(/바코드 숫자가 맞지 않아요/)).not.toBeInTheDocument();
  });

  it("이미 대기에 있다고 알린 고객을 빼면 그 안내도 사라진다", async () => {
    routes();
    const user = userEvent.setup();
    renderApp("/provision");
    const box = await customerBox();
    await pickCustomer(user, box, "김하", "김하늘");
    await card("김하늘");
    await pickCustomer(user, box, "김하", "김하늘");
    expect(await screen.findByText("김하늘님은 이미 대기에 있어요.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "김하늘 대기에서 빼기" }));
    await waitFor(() => expectNoQueue());
    expect(screen.queryByText("김하늘님은 이미 대기에 있어요.")).not.toBeInTheDocument();
  });

  it("담던 고객을 빼면 다음 고객을 저절로 고르지 않고 찾기 칸으로 간다", async () => {
    routes(sea);
    const user = await addCustomer();
    await pickCustomer(user, await customerBox(), "김바", "김바다");
    await card("김바다");
    await user.click(screen.getByRole("button", { name: "김하늘 대기에서 빼기" }));
    expect(await screen.findByText("담을 고객을 골라 주세요")).toBeInTheDocument();
    await waitFor(async () => expect(await customerBox()).toHaveFocus());
    expect(await card("김바다")).not.toHaveAttribute("aria-current");
  });

  it("고르지 않은 채 새로 고치면 고르지 않은 채로 되살아난다", async () => {
    localStorage.setItem(OLD_DRAFT(), JSON.stringify({ v: 1, active: null, visitors: [{ customerId: 7, lifelove: false, note: "", lines: [] }] }));
    routes();
    renderApp("/provision");
    expect(await card("김하늘")).not.toHaveAttribute("aria-current");
    expect(screen.getByText("담을 고객을 골라 주세요")).toBeInTheDocument();
    await waitFor(async () => expect(await customerBox()).toHaveFocus());
  });
});

describe("막힌 바코드와 등록 칸(PRV-01·03)", () => {
  it("13자리가 아니거나 검사 숫자가 틀린 바코드는 서버에 묻지 않고 알리며, 칸의 숫자는 남긴다", async () => {
    const { calls } = routes();
    const user = await addCustomer();
    await user.type(entry(), "200000000001{Enter}");
    expect(await screen.findByText(/바코드는 13자리예요/)).toBeInTheDocument();
    expect(entry()).toHaveValue("200000000001");
    await user.clear(entry());
    await user.type(entry(), "2000000000016{Enter}");
    expect(await screen.findByText("바코드 숫자가 맞지 않아요. 다시 찍거나 이름으로 찾아 주세요.")).toBeInTheDocument();
    expect(entry()).toHaveValue("2000000000016");
    expect(calls.some((c) => c.url.includes("/products/barcode/"))).toBe(false);
    // 남은 숫자는 골라 두어, 다시 찍으면 덮어쓰인다.
    expect((entry() as HTMLInputElement).selectionStart).toBe(0);
    await user.keyboard("2000000000015{Enter}");
    expect(await screen.findByRole("table", { name: "담은 물품" })).toBeInTheDocument();
  });

  const unknown = {
    "GET /api/products/barcode/2000000099026": () => ({ status: 404, body: { error: "PRODUCT_NOT_FOUND", message: "등록되지 않은 바코드예요." } }),
    "GET /api/products/categories": () => ({ body: { categories: [] } }),
  };

  it("등록 칸에 적는 중에 찍은 아는 바코드는 걷어서 담고, 적던 이름은 그대로 둔다", async () => {
    routes(unknown);
    const user = await addCustomer();
    const clock = scannerClock();
    await user.type(entry(), "2000000099026{Enter}");
    const panel = await screen.findByRole("form", { name: "처음 보는 바코드예요" });
    const name = within(panel).getByRole("textbox", { name: "상품 이름" });
    await user.type(name, "귀리");
    clock.pause();
    await user.type(name, "2000000000015{Enter}");
    expect(await within(await screen.findByRole("table", { name: "담은 물품" })).findByText("쌀 4kg")).toBeInTheDocument();
    expect(name).toHaveValue("귀리");
    expect(panel).toBeInTheDocument();
  });

  it("등록 칸이 열려 있으면 기록하거나 고객을 바꾸지 못한다", async () => {
    routes({
      ...unknown,
      ...sea,
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000099026{Enter}");
    await screen.findByRole("form", { name: "처음 보는 바코드예요" });
    expect(screen.getByText("처음 보는 바코드 칸이 열려 있어요. 등록하거나 닫으면 기록할 수 있어요.")).toBeInTheDocument();
    await pickCustomer(user, await customerBox(), "김바", "김바다");
    await user.click(await card("김바다"));
    expect(await screen.findByText("처음 보는 바코드 칸이 열려 있어요. 등록하거나 닫은 뒤에 고객을 바꿀 수 있어요.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "김하늘" })).toBeInTheDocument();
  });

  it("없는 이름으로 등록할 때는 점수 칸부터 시작하고, 바코드가 비면 등록하지 않는다(#36)", async () => {
    let created: unknown;
    const { calls } = routes({
      "GET /api/products/search?q=%EA%B7%80%EB%A6%AC": () => ({ body: { products: [] } }),
      "GET /api/products/categories": () => ({ body: { categories: [] } }),
      "POST /api/products": (init) => {
        created = JSON.parse(String(init?.body));
        return { status: 201, body: { product: made({ id: 9, name: "귀리", category: "", price: 2, barcode: "2000000099026" }) } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "귀리{Enter}");
    expect(await screen.findByText(/‘귀리’ 상품이 없어요/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "새 상품으로 등록" }));
    const panel = await screen.findByRole("form", { name: "새 상품으로 등록" });
    expect(within(panel).getByRole("textbox", { name: "상품 이름" })).toHaveValue("귀리");
    expect(within(panel).getByRole("textbox", { name: "점수" })).toHaveFocus();
    await user.keyboard("2{Enter}");
    expect(await within(panel).findByText(/바코드를 찍어 주세요\. 바코드가 없는/)).toBeInTheDocument();
    const barcode = within(panel).getByRole("textbox", { name: "바코드" });
    expect(barcode).toHaveFocus();
    expect(calls.some((c) => c.init?.method === "POST" && c.url === "/api/products")).toBe(false);
    await user.keyboard("2000000099026{Enter}");
    expect(await within(await screen.findByRole("table", { name: "담은 물품" })).findByText("귀리")).toBeInTheDocument();
    expect(created).toEqual({ name: "귀리", category: "", price: 2, barcode: "2000000099026" });
    expect(entry()).toHaveValue("");
  });
});

describe("이대로 기록할까요 띠(PRV-04)", () => {
  it("응답을 여러 번 못 받은 뒤 비고만 고쳐 다시 보내도 같은 요청 번호를 쓰고, 처음 비고로 남았으면 오류로 꽉 차 있어도 알린다", async () => {
    const ids: string[] = [];
    routes({
      "GET /api/products/barcode/2000000000015": () => ({ body: { product: { ...ramen, barcode: "2000000000015" } } }),
      "POST /api/provisions": (init) => {
        const body = JSON.parse(String(init?.body));
        ids.push(body.requestId);
        if (ids.length <= 3) return { status: 500, body: { error: "INTERNAL", message: "문제가 생겼어요." } };
        return { status: 200, body: { provision: { id: 1, total: 2, note: "" } } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물품" });
    await record(user);
    await waitFor(() => expect(ids).toHaveLength(1));
    await user.type(await screen.findByRole("textbox", { name: /이번 제공 비고/ }), "문 앞에 둠");
    for (const n of [2, 3, 4]) {
      await waitFor(() => expect(screen.getByRole("button", { name: "이대로 기록" })).not.toHaveAttribute("aria-busy"));
      await record(user);
      await waitFor(() => expect(ids).toHaveLength(n));
    }
    expect((await screen.findAllByText(/비고는 처음 적은 대로예요/)).length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(1);
  });

  it("띠가 뜬 채 처음 보는 바코드 칸이 열리면, Esc는 등록 칸부터 닫는다", async () => {
    routes({
      "GET /api/products/barcode/2000000000015": () => ({ body: { product: { ...ramen, barcode: "2000000000015" } } }),
      "GET /api/products/barcode/2000000099026": () => ({ status: 404, body: { error: "PRODUCT_NOT_FOUND", message: "등록되지 않은 바코드예요." } }),
      "POST /api/provisions": () => ({
        status: 409,
        body: { error: "CONFIRM_REQUIRED", message: "확인이 필요한 내용이 있어요.", details: { violations: [{ category: "라면", mode: "category", limit: 2, quantity: 3 }], lifeloveRepeat: null } },
      }),
    });
    const user = await addCustomer();
    await user.clear(screen.getByRole("textbox", { name: "수량" }));
    await user.type(screen.getByRole("textbox", { name: "수량" }), "3");
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByText("라면 6점 · 1개 넘음");
    await user.click(screen.getByRole("button", { name: /제공 기록/ }));
    await recordBar();
    await user.type(entry(), "2000000099026{Enter}");
    await user.type(await screen.findByLabelText("상품 이름"), "콩나물{Escape}");
    expect(screen.queryByLabelText("상품 이름")).not.toBeInTheDocument();
    expect(await recordBar()).toBeInTheDocument();
  });

  async function askedBar(onPost: (body: { note: string; confirm: { categoryLimits?: unknown[] } }) => void = () => {}) {
    routes({
      "GET /api/customers/7/provision-status": () => ({ body: status({ lifeloveThisQuarter: true }) }),
      "GET /api/products/barcode/2000000000015": () => ({ body: { product: { ...ramen, barcode: "2000000000015" } } }),
      "POST /api/provisions": (init) => {
        onPost(JSON.parse(String(init?.body)));
        return { status: 201, body: { provision: { id: 1, total: 6 } } };
      },
    });
    const user = await addCustomer();
    const qty = screen.getByRole("textbox", { name: "수량" });
    await user.clear(qty);
    await user.type(qty, "3");
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물품" });
    await user.click(screen.getByRole("checkbox", { name: /생명사랑/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /제공 기록/ })).toBeEnabled());
    await user.keyboard("{Control>}{Enter}{/Control}");
    return { user, bar: await recordBar() };
  }

  it("Esc로 돌아가면 상품 칸으로, 담은 것이 바뀌면 띠를 닫고 다시 기록하게 한다", async () => {
    const { user, bar } = await askedBar();
    expect(bar).toHaveTextContent("김하늘님은 이번 분기(2026년 4분기)에 이미 생명사랑을 받았어요.");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: "이대로 기록할까요?" })).not.toBeInTheDocument();
    await waitFor(() => expect(entry()).toHaveFocus());

    await user.keyboard("{Control>}{Enter}{/Control}");
    await recordBar();
    await user.click(screen.getByRole("button", { name: "봉지라면 하나 빼기" }));
    expect((await screen.findAllByText("확인하는 사이 담은 내용이 바뀌었어요. 다시 기록해 주세요.")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /제공 기록 · 4점/ })).toBeEnabled();
    // 다시 누르면 그 알림은 거둔다. 기록된 뒤에도 남아 또 누르게 하지 않는다
    await user.keyboard("{Control>}{Enter}{/Control}");
    await recordBar();
    await waitFor(() => expect([...document.querySelectorAll("[data-sonner-toast]")].filter((t) => t.textContent!.includes("다시 기록해 주세요") && t.getAttribute("data-removed") !== "true")).toHaveLength(0), { timeout: 800 });
  });

  it("띠가 떠 있는 동안 비고를 적을 수 있고, 적은 비고로 기록한다", async () => {
    const notes: string[] = [];
    const { user, bar } = await askedBar((b) => notes.push(b.note));
    await user.type(screen.getByRole("textbox", { name: /이번 제공 비고/ }), "담당자 판단");
    expect(bar).toBeInTheDocument();
    // 비고 칸의 Ctrl+Enter는 확인 단추로 옮겨 주기만 한다(묻지 않고 넘어가지 않게).
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(within(bar).getByRole("button", { name: "이대로 기록" })).toHaveFocus());
    expect(notes).toHaveLength(0);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(notes).toEqual(["담당자 판단"]));
  });
});

describe("30점이 안 될 때 한 번 알리기(#99)", () => {
  const TUNA_BAR = TUNA.barcode!;
  const bar = () => screen.queryByRole("group", { name: "이대로 기록할까요?" });
  const press = (user: ReturnType<typeof userEvent.setup>) => user.keyboard("{Control>}{Enter}{/Control}");
  /** 쌀 7점을 quantity만큼 담아 둔다. sent는 보낸 확인. */
  async function filled(quantity: number, extra: Parameters<typeof routes>[0] = {}) {
    const sent: { confirm: unknown }[] = [];
    routes({
      "POST /api/provisions": (init) => {
        sent.push(JSON.parse(String(init?.body)));
        return { status: 201, body: { provision: { id: 1, total: 7 } } };
      },
      ...extra,
    });
    counter.products.push(TUNA);
    counter.wait(7, [[rice, quantity]]);
    const user = userEvent.setup();
    renderApp("/provision");
    await choose(user, "김하늘");
    await waitFor(() => expect(entry()).toHaveFocus());
    await waitFor(() => expect(screen.getByRole("button", { name: /^제공 기록 ·/ })).toBeEnabled());
    return { user, sent };
  }

  it("합계와 더 담을 수 있는 점수를 보이고, Esc로 돌아가고 Enter로 기록한다", async () => {
    const { user, sent } = await filled(1);
    await user.type(entry(), `${TUNA_BAR}{Enter}`);
    await press(user);
    expect(within(bar()!).getAllByRole("listitem").map((l) => l.textContent)).toEqual(["합계가 9.5점이에요. 20.5점 더 담을 수 있어요."]);
    expect(within(bar()!).getByRole("button", { name: "이대로 기록" })).toHaveFocus();
    expect(sent).toHaveLength(0);
    await user.keyboard("{Escape}");
    expect(bar()).toBeNull();
    await waitFor(() => expect(entry()).toHaveFocus());
    await press(user);
    // 누르고 있어 되풀이된 Enter로는 넘어가지 않는다.
    fireEvent.keyDown(document.activeElement!, { key: "Enter", repeat: true });
    expect(sent).toHaveLength(0);
    await user.keyboard("{Enter}");
    expect(await screen.findByText(/김하늘님 제공을 기록했어요/)).toBeInTheDocument();
    // 서버에는 따로 확인했다고 하지 않는다(서버에는 이 규칙이 없다).
    expect(sent.map((b) => b.confirm)).toEqual([{}]);
  });

  it("30점을 꽉 채웠으면 묻지 않는다", async () => {
    const { user, sent } = await filled(4);
    await user.type(entry(), "봉지라면");
    await user.click(await screen.findByRole("option", { name: /봉지라면/ }));
    expect(score("30")).toBeInTheDocument();
    await press(user);
    expect(await screen.findByText(/김하늘님 제공을 기록했어요/)).toBeInTheDocument();
    expect(sent).toHaveLength(1);
  });

  it("분류 한도와 생명사랑 경고가 있으면 띠 하나에 함께 묻는다", async () => {
    const { user, sent } = await filled(3, {
      "GET /api/customers/7/provision-status": () => ({ body: status({ lifeloveThisQuarter: true }) }),
      "GET /api/category-policies": () => ({ body: { policies: [{ category: "곡류", mode: "category", limit: 2, active: true }] } }),
    });
    await user.click(screen.getByRole("checkbox", { name: /생명사랑/ }));
    await press(user);
    expect(within(await recordBar()).getAllByRole("listitem").map((l) => l.textContent)).toEqual([
      expect.stringContaining("곡류가 한도보다 1개 많아요"),
      expect.stringContaining("이미 생명사랑을 받았어요"),
      "합계가 21점이에요. 9점 더 담을 수 있어요.",
    ]);
    await user.keyboard("{Enter}");
    expect(await screen.findByText(/김하늘님 제공을 기록했어요/)).toBeInTheDocument();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.confirm).toMatchObject({ lifeloveRepeat: true, categoryLimits: [expect.objectContaining({ category: "곡류" })] });
  });

  it("띠가 뜬 채 바코드를 찍으면 리더기의 Enter로 기록되지 않고 상품이 담긴다. 다시 누르면 바뀐 점수로 묻는다", async () => {
    const { user, sent } = await filled(1);
    for (const total of ["9.5", "12"]) {
      await press(user);
      expect(within(bar()!).getByRole("button", { name: "이대로 기록" })).toHaveFocus();
      await user.keyboard(`${TUNA_BAR}{Enter}`);
      expect(score(total)).toBeInTheDocument();
      await waitFor(() => expect(bar()).toBeNull());
      expect(entry()).toHaveFocus();
      expect(entry()).toHaveValue("");
    }
    // 잘못 읽힌 바코드는 담기지 않고, 띠도 넘어가지 않는다.
    await press(user);
    await user.keyboard("2000000099027{Enter}");
    expect(bar()).toHaveTextContent("합계가 12점이에요. 18점 더 담을 수 있어요.");
    expect(sent).toHaveLength(0);
    expect(counter.recorded.size).toBe(0);
  });

  it("바코드가 찍히는 중에 서버가 물어 띠가 떠도 커서를 빼앗지 않는다", async () => {
    let answer!: () => void;
    const gate = new Promise<void>((r) => (answer = r));
    const { user, sent } = await filled(1, {
      "POST /api/provisions": async (init) => {
        sent.push(JSON.parse(String(init?.body)));
        await gate;
        return { status: 409, body: { error: "CONFIRM_REQUIRED", message: "확인이 필요한 내용이 있어요.", details: { violations: [], lifeloveRepeat: { quarter: "2026-Q4" } } } };
      },
    });
    await press(user);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(sent).toHaveLength(1));
    await user.keyboard(TUNA_BAR.slice(0, 12));
    fireEvent.keyDown(entry(), { key: TUNA_BAR[12] });
    fireEvent.change(entry(), { target: { value: TUNA_BAR } });
    await act(async () => answer());
    expect(await screen.findByText(/이미 생명사랑을 받았어요/)).toBeInTheDocument();
    expect(entry()).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(score("9.5")).toBeInTheDocument();
    expect(sent).toHaveLength(1);
  });

  it("「제공 기록」을 두 번 누른 둘째 누르기는 그 자리에 뜬 확인 단추를 누르지 않는다", async () => {
    const { sent } = await filled(1);
    fireEvent.click(screen.getByRole("button", { name: /^제공 기록 ·/ }), { detail: 1 });
    fireEvent.click(within(bar()!).getByRole("button", { name: "이대로 기록" }), { detail: 2 });
    // 천천히 두 번 눌러도(브라우저는 0.5초까지 두 번 누른 것으로 본다) 같다.
    await new Promise((r) => setTimeout(r, 450));
    fireEvent.click(within(bar()!).getByRole("button", { name: "이대로 기록" }), { detail: 2 });
    await new Promise((r) => setTimeout(r, 30));
    expect(sent).toHaveLength(0);
    expect(bar()).toBeInTheDocument();
  });
});

describe("막혔을 때 알림음(#40)", () => {
  const qty = () => screen.getByRole("textbox", { name: "수량" });
  const setQty = async (user: ReturnType<typeof userEvent.setup>, n: string) => {
    await user.clear(qty());
    await user.type(qty(), n);
  };

  it("잘못된 바코드마다 한 번씩 울리고, 담기·이름 찾기·기록 완료에는 울리지 않는다", async () => {
    routes({ "POST /api/provisions": () => ({ status: 201, body: { provision: { id: 1, total: 7.5 } } }) });
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물품" });
    await user.type(entry(), "없는물건{Enter}");
    expect(rings()).toBe(0);
    await user.clear(entry());
    await user.type(entry(), "12345{Enter}");
    expect(screen.getByText("바코드는 13자리예요. 숫자를 다시 확인해 주세요.")).toBeInTheDocument();
    expect(rings()).toBe(1);
    await user.clear(entry());
    await user.type(entry(), "2000000000016{Enter}");
    expect(rings()).toBe(2);
    await user.clear(entry());
    await record(user);
    expect(await screen.findByText("김하늘님 제공을 기록했어요(7.5점).")).toBeInTheDocument();
    expect(rings()).toBe(2);
  });

  it("처음 보는 바코드 칸이 열릴 때, 줄 서 있던 다음 칸이 열릴 때 울린다. 직접 다시 연 것은 아니다", async () => {
    const notFound = () => ({ status: 404, body: { error: "PRODUCT_NOT_FOUND", message: "등록되지 않은 바코드예요." } });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    routes({
      "GET /api/products/barcode/2000000099026": () => gate.then(notFound),
      "GET /api/products/barcode/2000000099019": notFound,
      "GET /api/products/categories": () => ({ body: { categories: ["통조림"] } }),
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000099026{Enter}2000000099019{Enter}");
    release();
    const panel = () => screen.findByRole("form", { name: "처음 보는 바코드예요" });
    await panel();
    await screen.findByText(/처음 보는 바코드가 하나 더 있어요/);
    // 줄만 섰고 칸은 아직 하나
    expect(rings()).toBe(1);
    await user.keyboard("{Escape}");
    await waitFor(async () => expect(await panel()).toHaveTextContent("2000000099019"));
    expect(rings()).toBe(2);
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: "새 상품으로 등록" }));
    await panel();
    expect(rings()).toBe(2);
  });

  it("30점을 처음 넘을 때 한 번만 울리고, 한도 안으로 돌아왔다가 또 넘으면 다시 울린다", async () => {
    routes();
    const user = await addCustomer();
    await setQty(user, "4");
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물품" });
    expect(rings()).toBe(0);
    await user.type(entry(), "2000000000015{Enter}");
    expect(await screen.findByText("5점 넘음")).toBeInTheDocument();
    expect(rings()).toBe(1);
    await user.type(entry(), "2000000000015{Enter}");
    expect(await screen.findByText("12점 넘음")).toBeInTheDocument();
    expect(rings()).toBe(1);
    await user.click(screen.getByRole("button", { name: "쌀 4kg 하나 빼기" }));
    await user.click(screen.getByRole("button", { name: "쌀 4kg 하나 빼기" }));
    expect(rings()).toBe(1);
    await user.click(screen.getByRole("button", { name: "쌀 4kg 하나 더" }));
    expect(rings()).toBe(2);
  });

  it("분류 한도를 넘는 순간 한 번 울리고, 기록할 때 확인 띠에서는 다시 울리지 않는다", async () => {
    routes({
      "GET /api/products/barcode/2000000000015": () => ({ body: { product: { ...ramen, barcode: "2000000000015" } } }),
      "POST /api/provisions": () => ({
        status: 409,
        body: { error: "CONFIRM_REQUIRED", message: "x", details: { violations: [{ category: "라면", mode: "category", limit: 2, quantity: 3 }], lifeloveRepeat: null } },
      }),
    });
    const user = await addCustomer();
    // 담은 분류의 한도만 보인다. 한도 안에서 하나를 담아, 한도를 아는 화면이 된 뒤에 넘긴다.
    expect(screen.queryByRole("list", { name: "분류 한도" })).not.toBeInTheDocument();
    await user.type(entry(), "2000000000015{Enter}");
    expect(await screen.findByRole("list", { name: "분류 한도" })).toHaveTextContent("라면 1 / 2개");
    expect(rings()).toBe(0);
    await setQty(user, "2");
    await user.type(entry(), "2000000000015{Enter}");
    await waitFor(() => expect(rings()).toBe(1));
    await user.click(screen.getByRole("button", { name: /제공 기록/ }));
    await recordBar();
    expect(rings()).toBe(1);
  });

  it("이미 넘게 담아 둔 고객을 열기만 해서는 울리지 않는다", async () => {
    localStorage.setItem(
      OLD_DRAFT(),
      JSON.stringify({ v: 1, active: 7, visitors: [{ customerId: 7, lifelove: false, lines: [{ key: "p1", productId: 1, name: "쌀 4kg", category: "곡류", price: 7, quantity: 5 }] }] }),
    );
    routes();
    renderApp("/provision");
    expect(await screen.findByText("5점 넘음")).toBeInTheDocument();
    expect(rings()).toBe(0);
  });

  it("이번 달에 이미 받은 고객을 고르면 울리고, 이 PC에서 꺼 두면 울리지 않는다", async () => {
    routes({ "GET /api/customers/7/provision-status": () => ({ body: status({ visitedThisMonth: "2026-12-02" }) }) });
    const user = userEvent.setup();
    renderApp("/provision");
    const search = await customerBox();
    await pickCustomer(user, search, "김하", "김하늘");
    await screen.findByRole("alert");
    expect(rings()).toBe(1);
    localStorage.setItem("fbpos.alertSound", "off");
    await user.clear(search);
    await pickCustomer(user, search, "김하", "김하늘");
    await screen.findByRole("alert");
    expect(rings()).toBe(1);
  });
});

describe("물품 교환", () => {
  const exchangeBox = () => screen.findByRole("combobox", { name: "교환할 고객" });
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
    await pickCustomer(user, await exchangeBox(), "김하", "김하늘");
    await user.click(await screen.findByRole("button", { name: /교환하기/ }));

    const save = screen.getByRole("button", { name: /교환 기록 ·/ });
    expect(save).toBeDisabled();
    // 두유를 하나 빼면 원래보다 적다.
    await user.click(screen.getByRole("button", { name: "옛 두유 하나 빼기" }));
    expect(screen.getByText("원래 합계(9점)보다 적을 수 없어요. 물품을 더 담아 주세요.")).toBeInTheDocument();
    await user.type(entry(), "2000000000022{Enter}");
    await waitFor(() => expect(save).toBeEnabled());
    expect(screen.getByText("0개 → 1개")).toBeInTheDocument();
    expect(screen.getByText("2개 → 1개")).toBeInTheDocument();

    await user.click(save);
    const dialog = await screen.findByRole("alertdialog", { name: "교환을 기록할까요?" });
    expect(dialog).toHaveTextContent("원래 9점 → 교환 9점(차액 0점)");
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
    await pickCustomer(user, await exchangeBox(), "김하", "김하늘");
    await user.click(await screen.findByRole("button", { name: /교환하기/ }));
    await waitFor(() => expect(entry()).toHaveFocus(), { timeout: 3000 });
    return user;
  }

  it("원래 받은 상품을 더 담으면 그때 점수로 센다. 지워진 상품은 원래 수량까지만", async () => {
    // 그사이 쌀 점수가 8점으로 올랐다.
    const user = await openEditor({ "GET /api/products/barcode/2000000000015": () => ({ body: { product: { ...rice, price: 8 } } }) });
    await user.type(entry(), "2000000000015{Enter}");
    await waitFor(() => expect(score("16")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "옛 두유 하나 더" })).toHaveAttribute("aria-disabled", "true");
  });

  it("바꾼 내용이 있으면 목록으로 가거나 탭을 바꾸기 전에 묻는다", async () => {
    const user = await openEditor();
    await user.click(screen.getByRole("button", { name: "옛 두유 하나 빼기" }));

    await user.click(screen.getByRole("button", { name: "교환 목록" }));
    let dialog = await screen.findByRole("alertdialog", { name: "바꾼 내용을 버릴까요?" });
    await user.click(within(dialog).getByRole("button", { name: "계속 고치기" }));
    expect(screen.getByRole("heading", { name: /제공 · 원래 9점/ })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "물품 제공" }));
    dialog = await screen.findByRole("alertdialog", { name: "바꾼 내용을 버릴까요?" });
    await user.click(within(dialog).getByRole("button", { name: "계속 고치기" }));
    expect(screen.getByRole("tab", { name: "물품 교환", selected: true })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "교환 목록" }));
    dialog = await screen.findByRole("alertdialog", { name: "바꾼 내용을 버릴까요?" });
    await user.click(within(dialog).getByRole("button", { name: "버리기" }));
    const back = await screen.findByRole("button", { name: /교환하기/ });
    await waitFor(() => expect(back.closest("tr")).toHaveFocus());
  });

  it("새 상품 등록 칸이 열려 있으면 교환 목록으로 못 가고, 다른 탭으로 가려 하면 묻는다", async () => {
    routes({
      "GET /api/provisions/exchangeable?customerId=7": () => ({ body: { provisions: [provision()], days: 50 } }),
      "GET /api/products/barcode/2000000099026": () => ({ status: 404, body: { error: "PRODUCT_NOT_FOUND", message: "등록되지 않은 바코드예요." } }),
    });
    const user = userEvent.setup();
    renderApp("/provision?tab=exchange");
    await pickCustomer(user, await exchangeBox(), "김하", "김하늘");
    await user.click(await screen.findByRole("button", { name: /교환하기/ }));
    const back = screen.getByRole("button", { name: "교환 목록" });
    expect(back).toBeEnabled();
    await user.keyboard("2000000099026{Enter}");
    await user.type(await screen.findByLabelText("상품 이름"), "콩나물");
    expect(back).toBeDisabled();
    await user.click(screen.getByRole("tab", { name: "물품 제공" }));
    const dialog = await screen.findByRole("alertdialog", { name: "바꾼 내용을 버릴까요?" });
    await user.click(within(dialog).getByRole("button", { name: "계속 고치기" }));
    expect(screen.getByLabelText("상품 이름")).toHaveValue("콩나물");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(back).toBeEnabled());
  });

  it("새 상품 등록을 보낸 뒤 답이 올 때까지는 다른 탭으로 옮기지 않고, 등록되면 교환에 담긴다", async () => {
    let answer!: () => void;
    const wait = new Promise<void>((r) => (answer = r));
    routes({
      "GET /api/provisions/exchangeable?customerId=7": () => ({ body: { provisions: [provision()], days: 50 } }),
      "GET /api/products/barcode/2000000099026": () => ({ status: 404, body: { error: "PRODUCT_NOT_FOUND", message: "등록되지 않은 바코드예요." } }),
      "POST /api/products": async () => {
        await wait;
        return { status: 201, body: { product: { id: 90, name: "콩나물", category: "", price: 1, barcode: "2000000099026" } } };
      },
    });
    const user = userEvent.setup();
    const { router } = renderApp("/provision?tab=exchange");
    await pickCustomer(user, await exchangeBox(), "김하", "김하늘");
    await user.click(await screen.findByRole("button", { name: /교환하기/ }));
    await user.keyboard("2000000099026{Enter}");
    await user.type(await screen.findByLabelText("상품 이름"), "콩나물");
    await user.type(screen.getByLabelText("점수"), "1{Enter}");
    await user.click(screen.getByRole("link", { name: "고객" }));
    expect((await screen.findAllByText("등록하거나 기록하는 중이에요. 끝난 뒤에 옮겨 주세요.")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/provision");
    answer();
    expect(await screen.findByRole("row", { name: /콩나물/ })).toBeInTheDocument();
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
    await pickCustomer(user, await exchangeBox(), "김하", "김하늘");
    expect(await screen.findByText("제공 비고: 두유 하나 더 원하심")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /교환하기/ }));

    const box = screen.getByRole("textbox", { name: /이번 제공 비고/ });
    expect(box).toHaveValue("두유 하나 더 원하심");
    expect(screen.getByRole("button", { name: /교환 기록 ·/ })).toBeDisabled();
    // 같은 내용(앞뒤 빈칸만 다름)은 바뀐 게 아니다.
    await user.type(box, " ");
    expect(screen.getByRole("button", { name: /교환 기록 ·/ })).toBeDisabled();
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

  it("고객을 고르면 첫 줄에 초점이 가고, Enter로 교환하기를 연다", async () => {
    routes({ "GET /api/provisions/exchangeable?customerId=7": () => ({ body: { provisions: [provision({ exchanges: 1, lifelove: true })], days: 50 } }) });
    const user = userEvent.setup();
    renderApp("/provision?tab=exchange");
    await pickCustomer(user, await exchangeBox(), "김하", "김하늘");
    const row = await screen.findByRole("row", { name: /쌀 4kg, 옛 두유 ×2/ });
    expect(row).toHaveTextContent("생명사랑");
    expect(row).toHaveTextContent("교환 1번");
    await waitFor(() => expect(row).toHaveFocus());
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("heading", { name: /김하늘 · .* 제공 · 원래 9점/ })).toBeInTheDocument();
  });

  it("목록을 불러오지 못하면 상자로 알리고 다시 불러온다", async () => {
    let fail = true;
    routes({
      "GET /api/provisions/exchangeable?customerId=7": () =>
        fail ? { status: 500, body: { error: "INTERNAL", message: "잠깐 문제" } } : { body: { provisions: [], days: 50 } },
    });
    const user = userEvent.setup();
    renderApp("/provision?tab=exchange");
    await pickCustomer(user, await exchangeBox(), "김하", "김하늘");
    expect(await screen.findByText("교환할 기록을 불러오지 못했어요")).toBeInTheDocument();
    const retry = screen.getByRole("button", { name: "다시 불러오기" });
    await waitFor(() => expect(retry).toHaveFocus());
    fail = false;
    await user.keyboard("{Enter}");
    expect(await screen.findByText("최근 50일 안에 받은 기록이 없어 교환할 수 없어요.")).toBeInTheDocument();
  });

  it("뺀 줄은 그은 채 제자리에 남아 원래 수량으로 다시 넣을 수 있다", async () => {
    const user = await openEditor();
    await user.click(screen.getByRole("button", { name: "옛 두유 빼기" }));
    expect(screen.getByText("2개 → 0개")).toBeInTheDocument();
    const back = screen.getByRole("button", { name: "옛 두유 다시 넣기" });
    await waitFor(() => expect(back).toHaveFocus());
    await user.keyboard("{Enter}");
    expect(screen.getByRole("textbox", { name: "옛 두유 수량" })).toHaveValue("2");
    expect(screen.getByText("바뀐 품목이나 비고가 없어요.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "옛 두유 하나 더" })).toHaveAttribute("aria-disabled", "true");
  });

  it("분류 한도를 넘으면 확인 창 대신 단추 자리 띠로 묻고, 그사이 바뀐 제공이면 목록으로 돌아간다", async () => {
    let sent: { confirm: unknown } | undefined;
    const user = await openEditor({
      "GET /api/products/barcode/2000000000022": () => ({ body: { product: { ...cupRamen, barcode: "2000000000022" } } }),
      "POST /api/provisions/50/exchange": (init) => {
        sent = JSON.parse(String(init?.body));
        return { status: 409, body: { error: "STALE", message: "그사이 다른 자리에서 이 제공을 바꿨어요. 목록을 새로 불러와 주세요." } };
      },
    });
    const qty = screen.getByRole("textbox", { name: "수량" });
    await user.clear(qty);
    await user.type(qty, "3");
    // 원래 제공에 라면이 없으니 담은 뒤에야 한도가 보인다.
    expect(screen.queryByRole("list", { name: "분류 한도" })).not.toBeInTheDocument();
    await user.type(entry(), "2000000000022{Enter}");
    await screen.findByText("0개 → 3개");
    expect(screen.getByRole("list", { name: "분류 한도" })).toHaveTextContent("라면 3 / 2개 · 1개 넘음");
    await user.click(screen.getByRole("button", { name: /교환 기록 · 9점 → 12점/ }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(await recordBar()).toHaveTextContent("라면이 한도보다 1개 많아요(3개 · 한도 2개).");
    // 덜 담은 것을 알리는 글(#99)은 창구에만 있다.
    expect(await recordBar()).not.toHaveTextContent("더 담을 수 있어요");
    await user.keyboard("{Enter}");
    expect((await screen.findAllByText(/그사이 다른 자리에서 이 제공을 바꿨어요/)).length).toBeGreaterThan(0);
    expect(sent!.confirm).toEqual({ categoryLimits: [{ category: "라면", mode: "category", limit: 2, quantity: 3 }] });
    expect(await screen.findByRole("button", { name: /교환하기/ })).toBeInTheDocument();
  });

  it("화면이 모르던 분류 한도를 서버가 물으면, 확인 창을 닫고 띠로 이어서 묻는다", async () => {
    let n = 0;
    const user = await openEditor({
      "GET /api/category-policies": () => ({ body: { policies: [] } }),
      "GET /api/products/barcode/2000000000022": () => ({ body: { product: { ...cupRamen, barcode: "2000000000022" } } }),
      "POST /api/provisions/50/exchange": () =>
        ++n === 1
          ? {
              status: 409,
              body: { error: "CONFIRM_REQUIRED", message: "확인", details: { violations: [{ category: "라면", mode: "category", limit: 0, quantity: 1 }], lifeloveRepeat: null } },
            }
          : { body: { provision: provision({ total: 10, version: 1 }) } },
    });
    await user.type(entry(), "2000000000022{Enter}");
    await screen.findByText("0개 → 1개");
    await user.click(screen.getByRole("button", { name: /교환 기록 ·/ }));
    await user.click(within(await screen.findByRole("alertdialog", { name: "교환을 기록할까요?" })).getByRole("button", { name: "교환 기록" }));
    const bar = await recordBar();
    expect(within(bar).queryByText(/경고가 달라졌어요/)).not.toBeInTheDocument();
    await waitFor(() => expect(within(bar).getByRole("button", { name: "이대로 기록" })).toHaveFocus());
    await user.keyboard("{Enter}");
    expect((await screen.findAllByText("교환을 기록했어요(9점 → 10점).")).length).toBeGreaterThan(0);
  });

  it("비고만 고쳐도 목록으로 가기 전에 묻는다", async () => {
    const user = await openEditor();
    await user.type(screen.getByRole("textbox", { name: /이번 제공 비고/ }), "고침");
    await user.click(screen.getByRole("button", { name: "교환 목록" }));
    expect(await screen.findByRole("alertdialog", { name: "바꾼 내용을 버릴까요?" })).toBeInTheDocument();
  });
});

describe("창구에서 손이 미끄러질 때", () => {
  const milk: Product = { id: 4, name: "두유", category: "음료", price: 1, barcode: null };
  const line = (p: Product, quantity = 1) => ({ key: `p${p.id}`, productId: p.id, name: p.name, category: p.category, price: p.price, quantity });
  /** 담아 둔 고객들로 창구를 연다. 첫 고객이 골라져 있다. */
  async function openWith(visitors: { id: number; name: string; lines: ReturnType<typeof line>[] }[], extra: Parameters<typeof routes>[0] = {}) {
    const sent: { customerId: number; items: unknown }[] = [];
    const mock = routes({
      ...Object.fromEntries(
        visitors.map((v) => [`GET /api/customers/${v.id}/provision-status`, () => ({ body: status({ customer: { ...hit({ id: v.id, name: v.name }), status: "지원", address: "", note: "" } }) })]),
      ),
      "POST /api/provisions": (init) => {
        const body = JSON.parse(String(init?.body));
        sent.push(body);
        return { status: 201, body: { provision: { id: sent.length, total: 1, note: "" } } };
      },
      ...extra,
    });
    counter.products.push(milk);
    for (const v of visitors) counter.wait(v.id, v.lines.map((l) => [counter.products.find((p) => p.id === l.productId)!, l.quantity]));
    const user = userEvent.setup();
    const app = renderApp("/provision");
    await choose(user, visitors[0]!.name);
    await waitFor(() => expect(screen.getByRole("button", { name: /^제공 기록 ·/ })).toBeEnabled());
    return { user, sent, ...mock, ...app };
  }
  const two = [
    { id: 7, name: "김하늘", lines: [line(ramen)] },
    { id: 8, name: "박바다", lines: [line(milk)] },
  ];
  /** 둘 다 30점이라 묻지 않고 바로 기록한다. */
  const full = two.map((v) => ({ ...v, lines: [line(milk, 30)] }));
  const ctrlEnter = (repeat = false) => fireEvent.keyDown(document.activeElement!, { key: "Enter", ctrlKey: true, repeat });
  const ids = (sent: { customerId: number }[]) => sent.map((s) => s.customerId);

  it("기록하면 다음 고객을 저절로 고르지 않고 찾기 칸으로 간다. 한 번 더 누르거나 누르고 있어도 다음 고객까지 기록하지 않는다", async () => {
    const { sent, user } = await openWith(full);
    ctrlEnter(true);
    expect(sent).toHaveLength(0);
    ctrlEnter();
    expect(await screen.findByText("담을 고객을 골라 주세요")).toBeInTheDocument();
    await waitFor(async () => expect(await customerBox()).toHaveFocus());
    expect(await card("박바다")).not.toHaveAttribute("aria-current");
    ctrlEnter();
    await user.keyboard("{Enter}");
    await new Promise((r) => setTimeout(r, 30));
    expect(ids(sent)).toEqual([7]);
    // 골라야 다음 고객을 기록한다.
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() => expect(screen.getByRole("button", { name: /^제공 기록 ·/ })).toBeEnabled());
    ctrlEnter();
    await waitFor(() => expect(ids(sent)).toEqual([7, 8]));
  });

  it("「제공 기록」을 두 번 눌러도 한 번만 보내고, 둘째 누르기가 다음 고객에게 가지 않는다", async () => {
    const { sent } = await openWith(full);
    const save = screen.getByRole("button", { name: /^제공 기록 ·/ });
    fireEvent.click(save, { detail: 1 });
    fireEvent.click(save, { detail: 2 });
    await screen.findByText("담을 고객을 골라 주세요");
    fireEvent.click(screen.getByRole("button", { name: /^제공 기록/ }), { detail: 2 });
    await new Promise((r) => setTimeout(r, 30));
    expect(ids(sent)).toEqual([7]);
  });

  it("담은 상품의 점수를 고치면(이 PC든 다른 PC든) 담은 줄과 합계가 바뀌고 알린다. 미리 받아 둔 목록도 새로 받는다", async () => {
    const { user, calls } = await openWith([two[0]!]);
    expect(score("2")).toBeInTheDocument();
    counter.products = [{ ...ramen, price: 3 }, { ...rice, price: 8 }];
    await waitFor(() => expect(score("3")).toBeInTheDocument());
    expect(await screen.findByText("담은 상품의 점수가 바뀌었어요: 봉지라면 2점 → 3점")).toBeInTheDocument();
    await waitFor(() => expect(calls.filter((c) => c.url.startsWith("/api/products/catalog"))).toHaveLength(2));
    await user.type(entry(), "2000000000015{Enter}");
    expect(score("11")).toBeInTheDocument();
  });

  it("기록하는 순간 점수가 바뀐 것을 알았으면 기록하지 않고 바뀐 것을 보인 뒤, 다시 누르면 기록한다", async () => {
    const { sent } = await openWith([two[0]!], {
      "POST /api/provisions": (init) => {
        sent.push(JSON.parse(String(init?.body)));
        if (sent.length > 1) return { status: 201, body: { provision: { id: 1, total: 3 } } };
        const v = counter.visitors[0]!;
        counter.products = [{ ...ramen, price: 3 }];
        return { status: 409, body: { error: "CART_CHANGED", message: "그사이 담은 내용이 바뀌었어요.", details: { reason: "price", visitor: { id: v.id, version: v.version, lifelove: false, note: "", lines: v.lines.map((l) => ({ ...l, price: 3 })) } } } };
      },
    });
    ctrlEnter();
    fireEvent.click(within(await recordBar()).getByRole("button", { name: "이대로 기록" }));
    const bar = await screen.findByRole("group", { name: "그사이 담은 것이 바뀌었어요" });
    expect(bar).toHaveTextContent("봉지라면 2점 → 3점");
    expect(bar).toHaveTextContent("합계 2점 → 3점");
    expect(bar).toHaveTextContent("합계가 3점이에요. 27점 더 담을 수 있어요.");
    expect(within(bar).getByRole("button", { name: "바뀐 대로 기록" })).toHaveFocus();
    fireEvent.click(within(bar).getByRole("button", { name: "바뀐 대로 기록" }));
    expect(await screen.findByText("김하늘님 제공을 기록했어요(3점).")).toBeInTheDocument();
    expect(sent.map((b) => (b as unknown as { counter: { total: number } }).counter.total)).toEqual([2, 3]);
  });

  it("수량을 손으로 네 자리 쳐도 적어 둔 상품 이름은 그대로고, 빨간 칸은 수량이며 고치면 글도 사라진다", async () => {
    routes({ "GET /api/products/search?q=%EB%91%90%EC%9C%A0": () => ({ status: 500, body: { error: "INTERNAL", message: "잠깐" } }) });
    const user = await addCustomer();
    await user.type(entry(), "두유");
    // 찾기가 실패해도 수량의 까닭을 덮지 않는다(느린 PC에서는 수량을 치는 사이에 실패가 온다).
    await screen.findByText(/찾지 못했어요/);
    const clock = scannerClock();
    const qty = screen.getByRole("textbox", { name: "수량" });
    await user.clear(qty);
    for (const n of "1000") {
      clock.pause();
      await user.type(qty, n);
    }
    expect(entry()).toHaveValue("두유");
    expect(qty).toHaveValue("1000");
    expect(screen.getByText("수량은 1부터 999까지 적을 수 있어요.")).toBeInTheDocument();
    expect(qty).toHaveClass("is-invalid");
    expect(entry()).not.toHaveClass("is-invalid");
    clock.pause();
    await user.type(qty, "{Backspace}");
    expect(screen.queryByText("수량은 1부터 999까지 적을 수 있어요.")).not.toBeInTheDocument();
    expect(qty).not.toHaveClass("is-invalid");
  });

  const notFound = () => ({ status: 404, body: { error: "PRODUCT_NOT_FOUND", message: "등록되지 않은 바코드예요." } });

  it("새 상품의 분류를 적다 만 채 Enter를 누르면 새 분류인지 묻고, 한 번 더 누르면 만든다", async () => {
    let sent: unknown;
    routes({
      "GET /api/products/barcode/2000000099026": notFound,
      "GET /api/products/categories": () => ({ body: { categories: ["간식", "통조림"] } }),
      "POST /api/products": (init) => {
        sent = JSON.parse(String(init?.body));
        return { status: 201, body: { product: made({ ...TUNA, category: "통", price: 2 }) } };
      },
    });
    const user = await addCustomer();
    await user.type(entry(), "2000000099026{Enter}");
    await user.type(await screen.findByLabelText("상품 이름"), "참치캔");
    await user.type(screen.getByLabelText("점수"), "2");
    await user.type(screen.getByLabelText("분류"), "통{Enter}");
    expect(await screen.findByText(/‘통’은 아직 없는 분류예요. 있는 분류: 통조림./)).toBeInTheDocument();
    expect(screen.getByLabelText("분류")).toHaveFocus();
    expect(sent).toBeUndefined();
    // 누르고 있던 Enter가 물음에 답하지 않는다.
    fireEvent.keyDown(document.activeElement!, { key: "Enter", repeat: true });
    expect(sent).toBeUndefined();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(sent).toMatchObject({ category: "통" }));
  });

  it("새 상품 칸을 열어 둔 채 다른 화면으로 가려 하면 묻고, 계속 고치면 그 칸으로 돌아온다", async () => {
    routes({ "GET /api/products/barcode/2000000099026": notFound });
    const user = userEvent.setup();
    const { router } = renderApp("/provision");
    await pickCustomer(user, await customerBox(), "김하", "김하늘");
    await choose(user, "김하늘");
    await user.type(entry(), "2000000099026{Enter}");
    await user.type(await screen.findByLabelText("상품 이름"), "콩나물");
    await user.click(screen.getByRole("link", { name: "고객" }));
    let dialog = await screen.findByRole("alertdialog", { name: "적던 새 상품을 버릴까요?" });
    await user.click(within(dialog).getByRole("button", { name: "계속 고치기" }));
    await waitFor(() => expect(screen.getByLabelText("분류")).toHaveFocus());
    expect(screen.getByLabelText("상품 이름")).toHaveValue("콩나물");
    await user.click(screen.getByRole("link", { name: "고객" }));
    dialog = await screen.findByRole("alertdialog", { name: "적던 새 상품을 버릴까요?" });
    await user.click(within(dialog).getByRole("button", { name: "버리기" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/customers"));
  });

  it("줄 서 있는 바코드 안내는 그사이 아는 상품을 담아도 남는다", async () => {
    routes({ "GET /api/products/barcode/2000000099026": notFound, "GET /api/products/barcode/2000000099019": notFound });
    const user = await addCustomer();
    await user.type(entry(), "2000000099026{Enter}");
    await screen.findByRole("form", { name: "처음 보는 바코드예요" });
    await user.type(entry(), "2000000099019{Enter}");
    await screen.findByText(/처음 보는 바코드가 하나 더 있어요\(2000000099019\)/);
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByText("쌀 4kg 1개를 담았어요.");
    expect(await screen.findByText(/처음 보는 바코드가 하나 더 있어요\(2000000099019\)/)).toBeInTheDocument();
  });

  it("이름으로 연 새 상품 칸은 처음 보는 바코드라고 하지 않는다", async () => {
    routes({ "GET /api/products/search?q=%EC%BD%A9%EB%82%98%EB%AC%BC": () => ({ body: { products: [] } }) });
    const user = await addCustomer();
    await user.type(entry(), "콩나물{Enter}");
    await user.click(await screen.findByRole("button", { name: "새 상품으로 등록" }));
    expect(await screen.findByText("새 상품 등록 칸이 열려 있어요. 등록하거나 닫으면 기록할 수 있어요.")).toBeInTheDocument();
    expect(screen.queryByText(/처음 보는 바코드/)).not.toBeInTheDocument();
  });

  it("다른 화면에 갔다 와도 되돌리기가 이어진다", async () => {
    routes();
    const user = await addCustomer();
    await user.type(entry(), "2000000000015{Enter}");
    await screen.findByRole("table", { name: "담은 물품" });
    await user.click(screen.getByRole("link", { name: "상품" }));
    await waitFor(() => expect(screen.queryByRole("table", { name: "담은 물품" })).not.toBeInTheDocument());
    await user.click(screen.getByRole("link", { name: "창구" }));
    await user.click(await screen.findByRole("button", { name: "되돌리기" }));
    expect(screen.queryByRole("table", { name: "담은 물품" })).not.toBeInTheDocument();
  });

  it("기다리는 사이 지원이 멈춘 고객은 대기 카드에도 상태가 붙고, 담은 수는 쉼표로 끊는다", async () => {
    routes({ "GET /api/customers/7/provision-status": () => ({ body: status({ customer: { ...hit(), status: "중단", address: "", note: "" } }) }) });
    counter.products.push(milk);
    counter.wait(7, [[ramen, 999], [milk, 8]]);
    renderApp("/provision");
    const card = (await screen.findByText("김하늘")).closest("button")!;
    expect(card).toHaveTextContent("중단");
    expect(card).toHaveTextContent("1,007개 담음");
  });

  it("20명이 나오면 더 있을 수 있으니 '20명까지 보여요'라고 적고, 없는 이름은 새 고객 추가의 이름 칸으로 옮겨 적는다", async () => {
    routes({
      "GET /api/customers/search?q=%EC%B5%9C": () => ({ body: { customers: Array.from({ length: 20 }, (_, i) => hit({ id: 100 + i, name: `최가${i}` })) } }),
      "GET /api/customers/search?q=%EC%B5%9C%EC%97%86": () => ({ body: { customers: [] } }),
    });
    const user = userEvent.setup();
    renderApp("/provision");
    await user.type(await customerBox(), "최");
    expect(await screen.findByText(/지원 고객을 20명까지 보여요/)).toBeInTheDocument();
    expect(screen.queryByText(/20명 이상/)).not.toBeInTheDocument();
    await user.type(await customerBox(), "없");
    await user.click(await screen.findByRole("button", { name: "새 고객 추가" }));
    expect(await screen.findByLabelText(/^이름/)).toHaveValue("최없");
  });
});

describe("교환에서 손이 미끄러질 때", () => {
  const items = (rows: [number, string, string, number, number][]) => rows.map(([id, name, category, price, quantity]) => ({ id: 500 + id, productId: id, name, category, price, quantity }));
  const given = (rows: Provision["items"]): Provision => ({
    id: 50,
    customerId: 7,
    customerName: "김하늘",
    total: rows.reduce((n, r) => n + r.price * r.quantity, 0),
    providedAt: "2026-12-10T01:00:00.000Z",
    handledBy: null,
    lifelove: false,
    quarter: null,
    updatedAt: null,
    version: 0,
    note: "",
    exchanges: 0,
    items: rows,
  });
  async function openExchange(p: Provision, extra: Parameters<typeof routes>[0] = {}) {
    routes({ "GET /api/provisions/exchangeable?customerId=7": () => ({ body: { provisions: [p], days: 50 } }), ...extra });
    const user = userEvent.setup();
    renderApp("/provision?tab=exchange");
    await pickCustomer(user, await screen.findByRole("combobox", { name: "교환할 고객" }), "김하", "김하늘");
    await user.click(await screen.findByRole("button", { name: /교환하기/ }));
    await waitFor(() => expect(entry()).toHaveFocus());
    return user;
  }

  it("「계속 고치기」나 Esc로 돌아오면 상품 칸에 초점이 간다", async () => {
    const user = await openExchange(given(items([[1, "쌀 4kg", "곡류", 7, 1]])));
    await user.click(screen.getByRole("button", { name: "쌀 4kg 하나 더" }));
    for (const back of ["단추", "Esc"]) {
      await user.click(screen.getByRole("button", { name: "교환 목록" }));
      const dialog = await screen.findByRole("alertdialog", { name: "바꾼 내용을 버릴까요?" });
      if (back === "Esc") await user.keyboard("{Escape}");
      else await user.click(within(dialog).getByRole("button", { name: "계속 고치기" }));
      await waitFor(() => expect(entry()).toHaveFocus());
    }
  });

  it("확인 띠의 「이대로 기록」을 두 번 눌러도 한 번만 보낸다", async () => {
    let posts = 0;
    const p = given(items([[2, "봉지라면", "라면", 2, 2]]));
    const user = await openExchange(p, {
      "POST /api/provisions/50/exchange": () => {
        posts++;
        return { body: { provision: { ...p, total: 6, version: 1 } } };
      },
    });
    await user.click(screen.getByRole("button", { name: "봉지라면 하나 더" }));
    await user.click(screen.getByRole("button", { name: /교환 기록 ·/ }));
    const go = within(await recordBar()).getByRole("button", { name: "이대로 기록" });
    fireEvent.click(go);
    fireEvent.click(go);
    expect(await screen.findByText(/교환을 기록했어요/)).toBeInTheDocument();
    expect(posts).toBe(1);
  });

  it("뺐다 다시 넣은 줄이 있어도, 새로 담은 줄을 빼면 바로 윗줄로 초점이 간다", async () => {
    const user = await openExchange(given(items([[1, "쌀 4kg", "곡류", 7, 1], [4, "두유", "음료", 1, 1]])), {
      "GET /api/products/barcode/2000000000022": () => ({ body: { product: { ...cupRamen, barcode: "2000000000022" } } }),
    });
    await user.click(screen.getByRole("button", { name: "쌀 4kg 빼기" }));
    await user.click(await screen.findByRole("button", { name: "쌀 4kg 다시 넣기" }));
    await user.type(entry(), "2000000000022{Enter}");
    await user.click(await screen.findByRole("button", { name: "컵라면 빼기" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "두유 빼기" })).toHaveFocus());
  });

  it("새로 담은 상품의 점수가 그사이 바뀌었으면 교환을 기록하지 않고 알린다. 원래 받은 상품은 보지 않는다", async () => {
    let posts = 0;
    const full = (p: Product) => ({ body: { product: { ...p, createdAt: "", version: "1", duplicateBarcode: false } } });
    let price = 1;
    const user = await openExchange(given(items([[1, "쌀 4kg", "곡류", 7, 1]])), {
      "GET /api/products/barcode/2000000000022": () => ({ body: { product: { ...cupRamen, barcode: "2000000000022" } } }),
      "GET /api/products/1": () => full({ ...rice, price: 9 }),
      "GET /api/products/3": () => full({ ...cupRamen, price }),
      "POST /api/provisions/50/exchange": () => {
        posts++;
        return { status: 500, body: { error: "X", message: "" } };
      },
    });
    await user.type(entry(), "2000000000022{Enter}");
    await screen.findByText("0개 → 1개");
    price = 2;
    await user.click(screen.getByRole("button", { name: /교환 기록 ·/ }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "교환 기록" }));
    expect(await screen.findByText(/아직 기록하지 않았어요: 컵라면 1점 → 2점/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(score("9")).toBeInTheDocument();
    expect(posts).toBe(0);
  });
});

describe("창구의 초성 찾기(#104)", () => {
  const q = (s: string) => `GET /api/customers/search?q=${encodeURIComponent(s)}`;
  const many = [hit({ name: "김가람" }), hit({ id: 8, name: "김고운", birth: "1950-01-02" })];
  const people = Object.fromEntries(many.map((c) => [`GET /api/customers/${c.id}/provision-status`, () => ({ body: status({ customer: { ...c, status: "지원", address: "", note: "" } }) })]));
  /** 안내를 보고 다시 누르는 사람처럼 잠깐 기다린다(막 고른 줄에는 이어진 Enter가 먹지 않는다). */
  const look = () => act(() => new Promise<void>((ok) => setTimeout(ok, 450)));

  it("고객이 여럿이면 미리 골라 두지 않고, Enter는 첫 줄을 고르기만 한다. 이어 눌러도 넣지 않는다", async () => {
    routes({ ...people, [q("ㄱㄱ")]: () => ({ body: { customers: many } }) });
    const user = userEvent.setup();
    renderApp("/provision");
    const box = await customerBox();
    await user.type(box, "ㄱㄱ");
    expect(await screen.findByText(/‘ㄱㄱ’으로 시작하는 지원 고객 2명/)).toBeInTheDocument();
    expect(screen.queryByRole("option", { selected: true })).not.toBeInTheDocument();
    await user.keyboard("{Enter}{Enter}");
    expect(screen.getByRole("option", { name: /김가람/, selected: true })).toBeInTheDocument();
    expectNoQueue();
    await look();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(await card("김고운")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "대기 고객" })).getAllByRole("listitem")).toHaveLength(1);
  });

  it("고르기 전 ↑는 맨 아래 줄, ↓는 첫 줄이고, 한 명이면 전처럼 그 줄이 골라져 있다", async () => {
    routes({ ...people, [q("ㄱㄱ")]: () => ({ body: { customers: many } }), [q("김ㄱㄹ")]: () => ({ body: { customers: [many[0]] } }) });
    const user = userEvent.setup();
    renderApp("/provision");
    const box = await customerBox();
    await user.type(box, "ㄱㄱ");
    await screen.findByRole("option", { name: /김가람/ });
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("option", { name: /김고운/, selected: true })).toBeInTheDocument();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("option", { name: /김가람/, selected: true })).toBeInTheDocument();
    await user.clear(box);
    await user.type(box, "김ㄱㄹ");
    await screen.findByText(/‘김ㄱㄹ’로 시작하는 지원 고객 1명/);
    expect(await screen.findByRole("option", { name: /김가람/, selected: true })).toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(await card("김가람")).toBeInTheDocument();
  });

  it("「ㅎ」 하나로는 묻지 않고, 없을 때 고객 추가에 초성을 이름으로 넘기지 않는다", async () => {
    const { calls } = routes({ [q("ㅎㅎ")]: () => ({ body: { customers: [] } }) });
    const user = userEvent.setup();
    const { router } = renderApp("/provision");
    const box = await customerBox();
    await user.type(box, "ㅎ");
    await act(() => new Promise<void>((ok) => setTimeout(ok, 250)));
    expect(calls.some((c) => c.url.startsWith("/api/customers/search"))).toBe(false);
    expect(screen.queryByText(/시작하는 지원 고객이 없어요/)).not.toBeInTheDocument();
    await user.type(box, "ㅎ");
    await user.click(await screen.findByRole("button", { name: "새 고객 추가" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/customers/new"));
    expect(router.state.location.state).toEqual({ name: "" });
  });

  it("상품은 초성에 맞는 것이 하나뿐이어도 골라 두기만 하고, 보고 한 번 더 눌러야 담는다", async () => {
    routes();
    const user = await addCustomer();
    await user.type(entry(), "ㅋㄹㅁ{Enter}{Enter}");
    expect(await screen.findByText("1개가 맞아요. 맞으면 Enter를 한 번 더 눌러 주세요.")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /컵라면/, selected: true })).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "담은 물품" })).not.toBeInTheDocument();
    await look();
    await user.keyboard("{Enter}");
    expect(within(await screen.findByRole("table", { name: "담은 물품" })).getByText("컵라면")).toBeInTheDocument();
  });

  it("상품이 여럿이면 골라야 담기고, 없으면 등록 칸의 이름을 비워 둔다", async () => {
    routes();
    const user = await addCustomer();
    await user.type(entry(), "ㄹㅁ{Enter}{Enter}");
    expect(await screen.findByText("2개가 맞아요. ↑↓로 고르고 Enter를 눌러 주세요.")).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "담은 물품" })).not.toBeInTheDocument();
    await look();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(await screen.findByRole("table", { name: "담은 물품" })).toBeInTheDocument();
    await user.type(entry(), "ㅎㅎㅎ{Enter}");
    await user.click(await screen.findByRole("button", { name: "새 상품으로 등록" }));
    expect(screen.getByRole("textbox", { name: "상품 이름" })).toHaveValue("");
  });

  it("상품 목록을 아직 못 받았으면 서버에도 초성으로 묻는다", async () => {
    const { calls } = routes({ "GET /api/products/search*": () => ({ body: { products: [ramen, cupRamen] } }) });
    const user = await addCustomer();
    await user.type(entry(), "ㄹㅁ");
    await screen.findByRole("option", { name: /봉지라면/ });
    expect(calls.map((c) => c.url)).toContain(`/api/products/search?q=${encodeURIComponent("ㄹㅁ")}&chosung=1`);
  });
});

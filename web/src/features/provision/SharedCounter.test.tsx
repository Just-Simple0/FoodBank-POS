import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast as sonner } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import type { Product, ProvisionStatus } from "../../api/provision";
import { FakeCounter, LEE } from "../../test/fakeCounter";
import { mockFetch, type Handler } from "../../test/fetchMock";
import { me } from "../../test/fixtures";
import { renderApp } from "../../test/render";
import { makeCatalog, searchCatalog } from "./catalog";

/**
 * 창구 함께 보기의 화면. 요청마다 늦는 서버(fakeCounter.ts)와 다른 PC에서 끼어드는 변경으로 본다. 사람과 상품은 모두 가짜다.
 */
vi.mock("../../lib/motionFeatures", () => {
  throw new Error("받지 못함");
});
vi.mock("@number-flow/react", () => ({ default: ({ value }: { value: number }) => <span aria-hidden="true">{value}</span> }));

afterEach(() => {
  // 앞 시험의 알림이 다음 시험의 화면에 다시 뜨지 않게.
  sonner.dismiss();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

/** 앞 12자리에 EAN-13 확인 숫자를 붙인 가짜 바코드. */
function ean(n: number) {
  const body = `2000000${String(n).padStart(5, "0")}`;
  const sum = [...body].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return body + ((10 - (sum % 10)) % 10);
}
const goods: Product[] = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, name: `물품${String(i + 1).padStart(2, "0")}`, category: "곡류", price: 0.5, barcode: ean(i + 1) }));
const [rice, milk, soap] = goods as [Product, Product, Product];
const person = (id: number, name: string): ProvisionStatus => ({
  customer: { id, name, birth: "1948-03-12", gender: "여", region1: "가나동", phone: "01000000001", status: "지원", address: "", note: "" },
  lastVisit: null,
  visitedThisMonth: null,
  lifeloveThisQuarter: false,
  quarter: "2026-Q4",
  lastProvision: null,
});
const SKY = 7;
const SEA = 8;
let counter: FakeCounter;
let calls: ReturnType<typeof mockFetch>["calls"];
let extra: Record<string, Handler>;
let who: ReturnType<typeof me>;
const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

beforeEach(() => {
  const people = new Map([[SKY, person(SKY, "김하늘")], [SEA, person(SEA, "박바다")]]);
  counter = new FakeCounter((id) => people.get(id) ?? null);
  counter.products = goods;
  extra = {};
  who = me();
});
function open() {
  ({ calls } = mockFetch({
    "GET /api/me": () => ({ body: who }),
    "GET /api/admin/summary": () => ({ body: { pendingUsers: 0, pendingApprovals: 0, openNotifications: 0 } }),
    "GET /api/category-policies": () => ({ body: { policies: [] } }),
    ...counter.routes(),
    ...extra,
  }));
  return renderApp("/provision");
}
const card = async (name: string) => (await within(await screen.findByRole("list", { name: "대기 고객" })).findByText(name)).closest("button")!;
const entry = () => screen.getByRole("combobox", { name: "바코드 또는 상품 이름" });
const saveButton = () => screen.getByRole("button", { name: /^제공 기록/ });
const confirmButton = () => screen.queryByRole("button", { name: "이대로 기록" });
/** 기록을 누르고, 30점이 안 돼 묻는 띠(#99)가 뜨면 「이대로 기록」까지 누른다. */
function record() {
  if (!confirmButton()) fireEvent.click(saveButton());
  const ok = confirmButton();
  if (ok) fireEvent.click(ok);
}
async function choose(name: string) {
  fireEvent.click(await card(name));
  await screen.findByRole("heading", { name });
  await waitFor(() => expect(entry()).toHaveFocus());
}
/** 스캐너가 한 번 찍은 것: 글자가 쏟아지고 Enter. */
function scan(code: string) {
  fireEvent.change(entry(), { target: { value: code } });
  fireEvent.keyDown(entry(), { key: "Enter" });
}
/** 화면에 담겨 보이는 것. */
const shown = () => [...document.querySelectorAll<HTMLElement>("tr[data-row]")].map((r) => [r.querySelector("b, s")!.textContent, Number(r.querySelector<HTMLInputElement>("input")?.value ?? 0)]);
const lee = (...ops: Record<string, unknown>[]) => counter.apply(ops as never, LEE);
const toast = (text: RegExp) => screen.findByText(text);

describe("느린 연결(요청마다 0.25초, 열에 하나 0.6초)", () => {
  const relay = () => {
    let n = 0;
    counter.before = () => new Promise((r) => setTimeout(r, ++n % 10 === 0 ? 600 : 250));
  };

  it("바코드 20개를 60ms 간격으로 몰아 찍으면 찍는 그 자리에서 담겨 보이고, 서버에도 찍은 차례와 수량 그대로 한 번씩 간다", async () => {
    counter.wait(SKY);
    relay();
    open();
    await choose("김하늘");
    const codes = [...goods, ...goods.slice(0, 8)].map((p) => p.barcode!);
    const times: number[] = [];
    for (const [i, code] of codes.entries()) {
      const at = performance.now();
      scan(code);
      // 답을 기다리지 않는다: 누른 바로 다음에 화면(DOM)에 있다.
      expect(shown().reduce((n, [, q]) => n + Number(q), 0)).toBe(i + 1);
      times.push(performance.now() - at);
      expect(entry()).toHaveValue("");
      await sleep(60);
    }
    const want = goods.map((p, i) => [p.name, i < 8 ? 2 : 1]);
    expect(shown()).toEqual(want);
    await waitFor(() => expect(counter.cart(SKY)).toEqual(want));
    const adds = counter.ops.filter((o) => o.type === "add_line");
    expect(adds.map((o) => o.productId)).toEqual([...goods, ...goods.slice(0, 8)].map((p) => p.id));
    expect(new Set(adds.map((o) => o.opId)).size).toBe(20);
    expect(shown()).toEqual(want);
    expect(calls.filter((c) => c.url.includes("/products/barcode"))).toHaveLength(0);
    expect(calls.filter((c) => c.url === "/api/counter/ops").length).toBeLessThanOrEqual(10);
    // 중계 한 번(250ms)보다 훨씬 빨라야 한다. 바쁜 자동 검사 PC를 생각해 넉넉히.
    expect(times.reduce((a, b) => a + b) / 20).toBeLessThan(120);
  });

  it("목록에 없는 바코드만 서버에 한 번 묻는다. 이름 찾기, 수량, 빼기, 되돌리기는 기다리지 않는다", async () => {
    const fresh: Product = { id: 50, name: "새 물품", category: "음료", price: 1, barcode: ean(777) };
    extra[`GET /api/products/barcode/${fresh.barcode}`] = async () => {
      await new Promise((r) => setTimeout(r, 250));
      counter.products = [...goods, fresh];
      return { body: { product: fresh } };
    };
    counter.wait(SKY);
    relay();
    open();
    await choose("김하늘");
    scan(fresh.barcode!);
    expect(screen.getByText(/바코드를 찾는 중이에요…/)).toBeInTheDocument();
    // 그사이 찍은 아는 바코드는 그것을 기다리지 않는다.
    scan(rice.barcode!);
    expect(shown()).toEqual([["물품01", 1]]);
    await waitFor(() => expect(shown()).toEqual([["물품01", 1], ["새 물품", 1]]));
    expect(calls.filter((c) => c.url.includes("/products/barcode"))).toHaveLength(1);

    fireEvent.change(entry(), { target: { value: "품02" } });
    fireEvent.keyDown(entry(), { key: "Enter" });
    expect(shown()).toContainEqual(["물품02", 1]);
    fireEvent.click(screen.getByRole("button", { name: "물품02 하나 더" }));
    fireEvent.click(screen.getByRole("button", { name: "물품01 빼기" }));
    expect(shown()).toEqual([["새 물품", 1], ["물품02", 2]]);
    fireEvent.click(screen.getByRole("button", { name: "되돌리기" }));
    expect(shown()).toEqual([["물품01", 1], ["새 물품", 1], ["물품02", 2]]);
    fireEvent.click(screen.getByRole("button", { name: "모두 비우기" }));
    expect(shown()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "되돌리기" }));
    expect(shown()).toEqual([["물품01", 1], ["새 물품", 1], ["물품02", 2]]);
    fireEvent.click(screen.getByRole("button", { name: "되돌리기" }));
    expect(shown()).toEqual([["물품01", 1], ["새 물품", 1], ["물품02", 1]]);
    fireEvent.click(screen.getByRole("button", { name: "다시 하기" }));
    const want = [["물품01", 1], ["물품02", 2], ["새 물품", 1]];
    expect(shown().sort()).toEqual(want);
    await waitFor(() => expect(counter.cart(SKY)!.sort()).toEqual(want));
    expect(shown().sort()).toEqual(want);
    expect(calls.filter((c) => c.url.includes("/products/search"))).toHaveLength(0);
  });
});

describe("다른 PC의 변화", () => {
  it("누가 담는 중인지 대기 줄과 담는 칸에 보이고, 빼려 하면 확인 창에도 적는다", async () => {
    const sky = counter.wait(SKY, [[rice, 1]]);
    const sea = counter.wait(SEA);
    open();
    await choose("김하늘");
    expect(screen.queryByText(/담는 중/)).not.toBeInTheDocument();
    counter.presence = [{ visitorId: sea, user: LEE, device: { id: 5, name: "창구 2번 PC" } }];
    await waitFor(async () => expect(await card("박바다")).toHaveTextContent("이담당 담는 중"));
    expect(screen.queryByText(/같이 담아도 돼요/)).not.toBeInTheDocument();
    counter.presence = [{ visitorId: sky, user: LEE, device: { id: 5, name: "창구 2번 PC" } }];
    expect(await screen.findByText(/같이 담아도 돼요/)).toHaveTextContent("이담당님도 담고 있어요.");
    expect(await card("박바다")).not.toHaveTextContent("담는 중");
    fireEvent.click(screen.getByRole("button", { name: "김하늘 대기에서 빼기" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("이담당님이 담는 중이에요. 담아 둔 물품 1가지도 함께 지워져요.");
  });

  it("남이 담아도 치던 바코드, 고른 글자, 치던 수량, 초점, 스크롤은 그대로다", async () => {
    const sky = counter.wait(SKY, [[rice, 1]]);
    open();
    await choose("김하늘");
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    try {
      // 바코드가 반쯤 찍힌 순간에 남의 물품이 들어온다.
      const half = milk.barcode!.slice(0, 7);
      fireEvent.change(entry(), { target: { value: half } });
      (entry() as HTMLInputElement).setSelectionRange(3, 5);
      lee({ type: "add_line", visitorId: sky, productId: soap.id, delta: 2 });
      await waitFor(() => expect(shown()).toEqual([["물품01", 1], ["물품03", 2]]));
      expect(entry()).toHaveFocus();
      expect(entry()).toHaveValue(half);
      expect([(entry() as HTMLInputElement).selectionStart, (entry() as HTMLInputElement).selectionEnd]).toEqual([3, 5]);
      scan(milk.barcode!);
      expect(shown()).toEqual([["물품01", 1], ["물품03", 2], ["물품02", 1]]);
      scrolled.mockClear();

      const qty = screen.getByRole("textbox", { name: "물품01 수량" });
      act(() => qty.focus());
      fireEvent.change(qty, { target: { value: "5" } });
      lee({ type: "add_line", visitorId: sky, productId: rice.id, delta: 3 });
      await waitFor(() => expect(screen.getByRole("img", { name: /합계 점수 3.5점/ })).toBeInTheDocument());
      expect(qty).toHaveFocus();
      expect(qty).toHaveValue("5");
      expect(scrolled).not.toHaveBeenCalled();
      fireEvent.keyDown(qty, { key: "Enter" });
      // 적은 수가 된다(그사이 4개가 된 것을 더하지 않는다).
      expect(shown()[0]).toEqual(["물품01", 5]);
      await waitFor(() => expect(counter.cart(SKY)![0]).toEqual(["물품01", 5]));
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("되돌리기는 내가 한 것만 되돌린다", async () => {
    const sky = counter.wait(SKY);
    open();
    await choose("김하늘");
    scan(rice.barcode!);
    await waitFor(() => expect(counter.cart(SKY)).toEqual([["물품01", 1]]));
    lee({ type: "add_line", visitorId: sky, productId: rice.id, delta: 4 }, { type: "add_line", visitorId: sky, productId: milk.id, delta: 1 });
    await waitFor(() => expect(shown()).toEqual([["물품01", 5], ["물품02", 1]]));
    fireEvent.click(screen.getByRole("button", { name: "되돌리기" }));
    expect(shown()).toEqual([["물품01", 4], ["물품02", 1]]);
    expect(screen.getByRole("button", { name: "되돌리기" })).toBeDisabled();
    await waitFor(() => expect(counter.cart(SKY)).toEqual([["물품01", 4], ["물품02", 1]]));
  });

  it("비고를 남이 먼저 고쳤으면 어느 쪽도 지우지 않고 고르게 한다", async () => {
    const sky = counter.wait(SKY, [[rice, 1]]);
    counter.wait(SEA);
    open();
    await choose("김하늘");
    const note = () => screen.getByRole("textbox", { name: /이번 제공 비고/ });
    // 고치지 않은 칸은 남의 비고를 따라간다.
    lee({ type: "set_note", visitorId: sky, note: "봉투 둘", from: "" });
    await waitFor(() => expect(note()).toHaveValue("봉투 둘"));
    act(() => note().focus());
    fireEvent.change(note(), { target: { value: "봉투 둘, 문 앞" } });
    lee({ type: "set_note", visitorId: sky, note: "봉투 셋", from: "봉투 둘" });
    expect(await screen.findByText("다른 자리에서 비고를 먼저 고쳤어요: “봉투 셋”")).toBeInTheDocument();
    expect(note()).toHaveValue("봉투 둘, 문 앞");
    // 칸을 떠나거나 다른 고객에 다녀와도 저절로 덮지 않고, 내 글도 그대로 있다.
    act(() => note().blur());
    await choose("박바다");
    await choose("김하늘");
    expect(note()).toHaveValue("봉투 둘, 문 앞");
    expect(counter.visitors[0]!.note).toBe("봉투 셋");
    fireEvent.click(screen.getByRole("button", { name: "내 글로 두기" }));
    await waitFor(() => expect(counter.visitors[0]!.note).toBe("봉투 둘, 문 앞"));
    expect(screen.queryByText(/비고를 먼저 고쳤어요/)).not.toBeInTheDocument();
  });
});

describe("담은 분류의 한도(#122)", () => {
  const chips = () => within(screen.queryByRole("list", { name: "분류 한도" }) ?? document.createElement("ul")).queryAllByRole("listitem").map((li) => li.textContent);

  it("담으면 비고 아래에 나타나고 빼면 사라진다. 다른 PC에서 담고 뺀 것도 같다", async () => {
    counter.products = [{ ...rice, category: "곡류" }, { ...milk, category: "음료" }, { ...soap, category: "세제" }];
    extra["GET /api/category-policies"] = () => ({
      body: { policies: ["곡류", "음료", "통조림"].map((category) => ({ category, mode: "category", limit: 2, active: true })) },
    });
    counter.wait(SKY);
    open();
    await choose("김하늘");
    expect(chips()).toEqual([]);

    scan(rice.barcode!);
    await waitFor(() => expect(chips()).toEqual(["곡류 1 / 2개"]));
    const note = screen.getByRole("textbox", { name: /이번 제공 비고/ });
    expect(note.compareDocumentPosition(screen.getByRole("list", { name: "분류 한도" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 한도가 없는 분류를 담아도 나타나지 않는다.
    scan(soap.barcode!);
    await waitFor(() => expect(counter.cart(SKY)).toHaveLength(2));
    expect(chips()).toEqual(["곡류 1 / 2개"]);

    const sky = counter.visitors[0]!.id;
    lee({ type: "add_line", visitorId: sky, productId: milk.id, delta: 3 });
    await waitFor(() => expect(chips()).toEqual(["곡류 1 / 2개", "음료 3 / 2개 · 1개 넘음"]));
    lee({ type: "remove_line", visitorId: sky, key: `p${milk.id}` });
    await waitFor(() => expect(chips()).toEqual(["곡류 1 / 2개"]));
    fireEvent.click(screen.getByRole("button", { name: `${rice.name} 빼기` }));
    await waitFor(() => expect(chips()).toEqual([]));
  });
});

describe("내가 연 고객을 남이 끝냈을 때", () => {
  it("누가 기록했는지와 점수를 가운데에 알리고, 초점은 찾기 칸으로 간다", async () => {
    const sky = counter.wait(SKY, [[rice, 2]]);
    counter.wait(SEA);
    open();
    await choose("김하늘");
    counter.end(sky, "recorded");
    expect(await screen.findByText("이담당님이 김하늘님 제공을 기록했어요")).toBeInTheDocument();
    expect(screen.getByText("2개 1점으로 기록됐고, 더 할 일은 없어요.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("combobox", { name: "고객 찾기" })).toHaveFocus());
    await choose("박바다");
    expect(screen.queryByText(/제공을 기록했어요/)).not.toBeInTheDocument();
  });

  it("간발의 차로 못 들어간 내 물품만 따로 보이고, 물품 교환으로 그 고객을 데려간다", async () => {
    const sky = counter.wait(SKY, [[rice, 2]]);
    extra["GET /api/provisions/exchangeable?customerId=7"] = () => ({ body: { provisions: [], days: 50 } });
    let hold: Promise<void> | undefined;
    counter.before = (what) => (what === "send" ? hold : undefined);
    open();
    await choose("김하늘");
    let go!: () => void;
    hold = new Promise((r) => (go = r));
    scan(soap.barcode!);
    scan(soap.barcode!);
    counter.end(sky, "recorded");
    act(() => go());
    expect(await screen.findByText("내가 담은 것 중 이 기록에 안 들어간 물품")).toBeInTheDocument();
    expect(screen.getByText("물품03").closest("li")).toHaveTextContent("2개 · 1점");
    expect(screen.getByText("2개 1점으로 기록됐어요.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "물품 교환에서 더하기" }));
    expect(await screen.findByRole("combobox", { name: "교환할 고객" })).toHaveValue("김하늘");
    expect(await screen.findByText(/받은 기록이 없어 교환할 수 없어요/)).toBeInTheDocument();
  });

  it("남이 뺐으면 담은 것까지 다시 넣을 수 있고, 남이 먼저 다시 넣었으면 두 배로 담지 않는다", async () => {
    const sky = counter.wait(SKY, [[rice, 2], [milk, 1]], { note: "봉투 둘", lifelove: true });
    open();
    await choose("김하늘");
    counter.end(sky, "removed");
    expect(await screen.findByText("이담당님이 김하늘님을 대기에서 뺐어요")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "담은 것까지 다시 넣기" }));
    await waitFor(() => expect(counter.visitors[0]).toMatchObject({ customerId: SKY, note: "봉투 둘", lifelove: true }));
    await waitFor(() => expect(shown()).toEqual([["물품01", 2], ["물품02", 1]]));
    expect(counter.cart(SKY)).toEqual([["물품01", 2], ["물품02", 1]]);

    counter.end(counter.visitors[0]!.id, "removed");
    await screen.findByText("이담당님이 김하늘님을 대기에서 뺐어요");
    // 누르는 사이 이담당이 먼저 다시 넣었다.
    let hold: Promise<void> | undefined;
    counter.before = (what) => (what === "look" ? hold : undefined);
    hold = new Promise(() => {});
    counter.wait(SKY, [[rice, 2], [milk, 1]]);
    fireEvent.click(screen.getByRole("button", { name: "담은 것까지 다시 넣기" }));
    expect(await toast(/다른 자리에서 먼저 다시 넣었어요/)).toBeInTheDocument();
    await sleep(100);
    expect(counter.cart(SKY)).toEqual([["물품01", 2], ["물품02", 1]]);
    expect(shown()).toEqual([["물품01", 2], ["물품02", 1]]);
  });
});

describe("연결이 끊겼을 때", () => {
  it("제목 줄에 알리고 계속 담을 수 있다. 기록만 막히고, 돌아오면 저절로 보내고 잠깐 알린 뒤 사라진다", async () => {
    const sky = counter.wait(SKY, [[rice, 1]]);
    counter.presence = [{ visitorId: sky, user: LEE, device: { id: 5, name: "창구 2번 PC" } }];
    open();
    await choose("김하늘");
    await screen.findByText(/같이 담아도 돼요/);
    counter.before = () => {
      throw new TypeError("끊김");
    };
    expect(await screen.findByText(/연결이 끊겼어요\./)).toBeInTheDocument();
    expect(screen.queryByText(/아직 다른 PC에/)).not.toBeInTheDocument();
    scan(milk.barcode!);
    expect(shown()).toEqual([["물품01", 1], ["물품02", 1]]);
    expect(screen.getByText(/아직 다른 PC에 안 보여요/)).toBeInTheDocument();
    expect(entry()).toHaveFocus();
    // 끊긴 동안에는 남이 담는 중인지 알 수 없다.
    expect(screen.queryByText(/같이 담아도 돼요/)).not.toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    expect(screen.getByText("다시 연결되면 기록할 수 있어요.")).toBeInTheDocument();
    counter.before = () => {};
    expect(await screen.findByText(/다시 연결됐어요/)).toBeInTheDocument();
    expect(counter.cart(SKY)).toEqual([["물품01", 1], ["물품02", 1]]);
    expect(saveButton()).toBeEnabled();
    await waitFor(() => expect(screen.queryByText(/다시 연결됐어요/)).not.toBeInTheDocument());
  });

  it("한 번 실패한 것은 알리지 않고 곧 다시 보낸다. 끊긴 채 창을 닫으려 하면 브라우저가 묻게 한다", async () => {
    counter.wait(SKY);
    open();
    await choose("김하늘");
    let fail = 1;
    counter.before = () => {
      if (fail-- > 0) throw new TypeError("끊김");
    };
    scan(rice.barcode!);
    await waitFor(() => expect(counter.cart(SKY)).toEqual([["물품01", 1]]));
    expect(screen.queryByText(/연결이 끊겼어요/)).not.toBeInTheDocument();
    const leaving = () => {
      const e = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    await sleep(50);
    expect(leaving()).toBe(false);
    fail = 1000;
    scan(rice.barcode!);
    await screen.findByText(/아직 다른 PC에 안 보여요/);
    expect(leaving()).toBe(true);
  });

  it("창을 닫는 순간 못 보낸 것은 마저 보낸다. 앞서 간 것과 겹쳐도 한 번만 담긴다", async () => {
    counter.wait(SKY);
    open();
    await choose("김하늘");
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    let first = true;
    counter.before = (what) => (what === "send" && first ? ((first = false), gate) : undefined);
    scan(rice.barcode!);
    scan(rice.barcode!);
    scan(milk.barcode!);
    await waitFor(() => expect(first).toBe(false));
    act(() => void window.dispatchEvent(new Event("pagehide")));
    await waitFor(() => expect(counter.cart(SKY)).toEqual([["물품01", 2], ["물품02", 1]]));
    expect(calls.filter((c) => c.url === "/api/counter/ops").map((c) => c.init?.keepalive ?? false)).toEqual([false, true]);
    act(() => go());
    await sleep(300);
    expect(counter.cart(SKY)).toEqual([["물품01", 2], ["물품02", 1]]);
  });
});

describe("기록", () => {
  it("누르는 사이 남이 담았으면 멈추고 무엇이 바뀌었는지 보인 뒤 묻는다. 「바뀐 대로 기록」이면 그대로 기록한다", async () => {
    const sky = counter.wait(SKY, [[rice, 2], [milk, 1]]);
    open();
    await choose("김하늘");
    // 화면이 아직 모르는 사이.
    counter.presence = [{ visitorId: sky, user: LEE, device: { id: 5, name: "창구 2번 PC" } }];
    await screen.findByText(/같이 담아도 돼요/);
    lee({ type: "add_line", visitorId: sky, productId: rice.id, delta: 1 }, { type: "remove_line", visitorId: sky, key: `p${milk.id}` }, { type: "add_line", visitorId: sky, productId: soap.id, delta: 2 });
    record();
    const bar = await screen.findByRole("group", { name: "그사이 담은 것이 바뀌었어요" });
    expect(counter.recorded.size).toBe(0);
    expect(within(bar).getAllByRole("listitem").map((l) => l.textContent)).toEqual(["물품01 2개 → 3개", "물품02 빠짐", "물품03 2개 더해짐"]);
    expect(bar).toHaveTextContent("이담당님이 바꿨어요. 아직 기록하지 않았어요.");
    expect(bar).toHaveTextContent("합계 1.5점 → 2.5점합계가 2.5점이에요. 27.5점 더 담을 수 있어요.");
    // 표에도 무엇이 바뀌었는지 붙는다.
    expect(screen.getByRole("table", { name: "담은 물품" })).toHaveTextContent("2개 → 3개");
    expect(within(bar).getByRole("button", { name: "바뀐 대로 기록" })).toHaveFocus();
    fireEvent.click(within(bar).getByRole("button", { name: "바뀐 대로 기록" }));
    expect(await toast(/김하늘님 제공을 기록했어요\(2\.5점\)/)).toBeInTheDocument();
    expect(counter.recorded.size).toBe(1);
    expect(screen.queryByText(/이담당님이/)).not.toBeInTheDocument();
  });

  it("보내는 동안 다음 고객을 골라 담을 수 있고, 끝나도 담던 고객과 초점은 그대로다. 두 번 기록되지 않는다", async () => {
    counter.wait(SKY, [[rice, 60]]); // 30점이라 묻지 않고 바로 보낸다.
    counter.wait(SEA);
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    counter.before = (what) => (what === "record" ? gate : undefined);
    open();
    await choose("김하늘");
    const save = saveButton();
    fireEvent.click(save);
    // 누른 순간 단추가 바뀌고, 한 번 더 눌러도 보내지 않는다.
    expect(save).toHaveAttribute("aria-busy", "true");
    fireEvent.click(save);
    fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });
    await choose("박바다");
    expect(await card("김하늘")).toHaveTextContent("기록하는 중");
    expect(screen.getByRole("button", { name: "김하늘 대기에서 빼기" })).toBeDisabled();
    scan(milk.barcode!);
    act(() => go());
    expect(await toast(/김하늘님 제공을 기록했어요\(30점\)/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "박바다" })).toBeInTheDocument();
    expect(entry()).toHaveFocus();
    scan(milk.barcode!);
    await waitFor(() => expect(counter.cart(SEA)).toEqual([["물품02", 2]]));
    expect(within(screen.getByRole("list", { name: "대기 고객" })).queryByText("김하늘")).not.toBeInTheDocument();
    expect(calls.filter((c) => c.url === "/api/provisions")).toHaveLength(1);
  });

  it("옮긴 사이 물을 것이 생기면 지금 담는 화면을 가로채지 않고 알린다. 그 고객을 열면 이어서 묻는다", async () => {
    const sky = counter.wait(SKY, [[rice, 1]]);
    counter.wait(SEA);
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    counter.before = (what) => (what === "record" ? gate : undefined);
    open();
    await choose("김하늘");
    record();
    await waitFor(() => expect(calls.some((c) => c.url === "/api/provisions")).toBe(true));
    lee({ type: "add_line", visitorId: sky, productId: soap.id, delta: 1 });
    await choose("박바다");
    act(() => go());
    expect(await toast(/김하늘님은 확인할 것이 있어 아직 기록하지 않았어요/)).toBeInTheDocument();
    expect(entry()).toHaveFocus();
    expect(await card("김하늘")).toHaveTextContent("확인 필요");
    fireEvent.click(await card("김하늘"));
    expect(await screen.findByRole("group", { name: "그사이 담은 것이 바뀌었어요" })).toHaveTextContent("물품03 1개 더해짐");
    expect(counter.recorded.size).toBe(0);
  });

  it("기록은 됐는데 답을 못 받았으면, 대기에서 사라진 것을 보고 같은 번호로 확인해 한 번만 기록된 것으로 끝낸다", async () => {
    counter.wait(SKY, [[rice, 1]]);
    open();
    await choose("김하늘");
    const real = counter.routes()["POST /api/provisions"]!;
    let lost = true;
    const send = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url !== "/api/provisions" || !lost) return send(url, init);
      lost = false;
      await real(init, url);
      throw new TypeError("답을 잃음");
    });
    record();
    expect(await screen.findByText(/다시 누르면 같은 기록인지 확인해요/)).toBeInTheDocument();
    // 누르지 않아도 알아서 확인한다. 남이 끝낸 것처럼 보이지 않는다.
    expect(await toast(/김하늘님 제공을 기록했어요\(0\.5점\)/)).toBeInTheDocument();
    expect(screen.queryByText(/다른 자리에서/)).not.toBeInTheDocument();
    expect(counter.recorded.size).toBe(1);
  });
});

describe("기록을 누르고 자리를 떠난 사이", () => {
  /** 기록을 누르고, 보낸 것이 서버에 닿기 전에 멈춰 둔다. 돌려준 함수로 보낸다. */
  async function pressRecord() {
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    counter.before = (what) => (what === "record" ? gate : undefined);
    const app = open();
    await choose("김하늘");
    record();
    await waitFor(() => expect(calls.some((c) => c.url === "/api/provisions")).toBe(true));
    return { ...app, go: () => act(() => go()) };
  }
  const errors = () => [...document.querySelectorAll('[data-sonner-toast][data-type="error"]')].map((t) => t.textContent);

  it("다른 고객을 고른 사이 남이 그 고객을 뺐으면, 기록되지 않았다고 닫을 때까지 알린다", async () => {
    const sky = counter.wait(SKY, [[rice, 1]]);
    counter.wait(SEA);
    const { go } = await pressRecord();
    await choose("박바다");
    counter.end(sky, "removed");
    await go();
    await toast(/김하늘님 제공은 기록되지 않았어요\./);
    expect(errors()).toEqual([expect.stringContaining("이담당님이 대기에서 뺐어요.")]);
    expect(counter.recorded.size).toBe(0);
  });

  it("남이 먼저 기록했으면 누가 했는지 짧게 알린다", async () => {
    const sky = counter.wait(SKY, [[rice, 1]]);
    counter.wait(SEA);
    const { go } = await pressRecord();
    await choose("박바다");
    counter.end(sky, "recorded");
    await go();
    expect(await toast(/이담당님이 김하늘님 제공을 먼저 기록했어요/)).toBeInTheDocument();
    expect(errors()).toEqual([]);
  });

  it("물품 교환 탭이나 다른 화면으로 옮겼어도 알린다. 창구가 떠 있으면 가운데에서만 알린다", async () => {
    let sky = counter.wait(SKY, [[rice, 1]]);
    const { go, router } = await pressRecord();
    await act(() => router.navigate("/provision?tab=exchange"));
    await screen.findByRole("combobox", { name: "교환할 고객" });
    counter.end(sky, "removed");
    await go();
    await toast(/김하늘님 제공은 기록되지 않았어요\./);
    await act(() => router.navigate("/provision"));
    expect(await screen.findByText("이담당님이 김하늘님을 대기에서 뺐어요")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(errors()).toEqual([]));

    sky = counter.wait(SKY, [[rice, 1]]);
    await choose("김하늘");
    const at = calls.length;
    counter.before = (what) => void (what === "record" && counter.visitors.some((v) => v.id === sky) && counter.end(sky, "removed"));
    record();
    expect(await screen.findByText("이담당님이 김하늘님을 대기에서 뺐어요")).toBeInTheDocument();
    expect(calls.slice(at).some((c) => c.url === "/api/provisions")).toBe(true);
    await sleep(50);
    expect(errors()).toEqual([]);
  });

  it("다른 화면에 있는 사이 물을 것이 생겨도 알린다", async () => {
    const sky = counter.wait(SKY, [[rice, 1]]);
    const { go, router } = await pressRecord();
    await act(() => router.navigate("/me"));
    lee({ type: "add_line", visitorId: sky, productId: soap.id, delta: 1 });
    await go();
    expect(await toast(/김하늘님은 확인할 것이 있어 아직 기록하지 않았어요/)).toBeInTheDocument();
  });

  it("보내는 중에 창을 닫으려 하면 브라우저가 묻게 한다", async () => {
    counter.wait(SKY, [[rice, 1]]);
    const { go } = await pressRecord();
    const leaving = () => {
      const e = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(leaving()).toBe(true);
    await go();
    await toast(/김하늘님 제공을 기록했어요/);
    expect(leaving()).toBe(false);
  });
});

describe("기록의 답을 못 받은 뒤", () => {
  const limit = () => (extra["GET /api/category-policies"] = () => ({ body: { policies: [{ category: "곡류", mode: "category", limit: 2, active: true }] } }));
  const sent = () => calls.filter((c) => c.url === "/api/provisions").map((c) => JSON.parse(String(c.init!.body)) as { requestId: string; confirm: { categoryLimits?: unknown[] } });

  it("더 담아 한도를 넘기면 묻지 않고 기록하지 않는다", async () => {
    limit();
    counter.wait(SKY, [[rice, 2]]);
    open();
    await choose("김하늘");
    await screen.findByRole("list", { name: "분류 한도" });
    counter.before = (what) => {
      if (what === "record") throw new TypeError("끊김");
    };
    record();
    await screen.findByText(/다시 누르면 같은 기록인지 확인해요/);
    counter.before = () => {};
    scan(milk.barcode!);
    await waitFor(() => expect(counter.cart(SKY)).toHaveLength(2));
    fireEvent.click(saveButton());
    const bar = await screen.findByRole("group", { name: "이대로 기록할까요?" });
    expect(sent()).toHaveLength(1);
    fireEvent.click(within(bar).getByRole("button", { name: "이대로 기록" }));
    await toast(/김하늘님 제공을 기록했어요/);
    expect(sent()[1]!.requestId).not.toBe(sent()[0]!.requestId);
    expect(sent()[1]!.confirm.categoryLimits).toHaveLength(1);
  });

  it("그대로면 다시 묻지 않고 그때 확인받은 것으로 같은 번호를 보낸다", async () => {
    limit();
    counter.wait(SKY, [[rice, 3]]);
    open();
    await choose("김하늘");
    await screen.findByRole("list", { name: "분류 한도" });
    counter.before = (what) => {
      if (what === "record") throw new TypeError("끊김");
    };
    fireEvent.click(saveButton());
    const bar = await screen.findByRole("group", { name: "이대로 기록할까요?" });
    fireEvent.click(within(bar).getByRole("button", { name: "이대로 기록" }));
    await screen.findByText(/다시 누르면 같은 기록인지 확인해요/);
    fireEvent.click(within(bar).getByRole("button", { name: /고치|돌아가|닫기/ }));
    counter.before = () => {};
    record();
    await toast(/김하늘님 제공을 기록했어요/);
    expect(sent()).toHaveLength(2);
    expect(sent()[1]!.requestId).toBe(sent()[0]!.requestId);
    expect(sent()[1]!.confirm).toEqual(sent()[0]!.confirm);
  });

  it("답이 끝내 오지 않으면 10초쯤에서 끊고, 다시 누르면 같은 번호로 확인한다", async () => {
    counter.wait(SKY, [[rice, 1]]);
    open();
    await choose("김하늘");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    try {
      let stuck = true;
      counter.before = (what) => (what === "record" && stuck ? new Promise(() => {}) : undefined);
      record();
      await waitFor(() => expect(sent()).toHaveLength(1));
      const { signal } = calls.find((c) => c.url === "/api/provisions")!.init!;
      expect(signal?.aborted).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(10_500));
      expect(await screen.findByText(/다시 누르면 같은 기록인지 확인해요/)).toBeInTheDocument();
      expect(signal?.aborted).toBe(true);
      stuck = false;
      record();
      expect(await toast(/김하늘님 제공을 기록했어요/)).toBeInTheDocument();
      expect(sent()[1]!.requestId).toBe(sent()[0]!.requestId);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("기록은 됐는데 답이 오지 않으면", () => {
  const errors = () => [...document.querySelectorAll('[data-sonner-toast][data-type="error"]')].map((t) => t.textContent);

  it.each([
    ["답이 끝내 오지 않을 때", () => new Promise<Response>(() => {})],
    ["답을 받다가 끊겼을 때", () => Promise.reject(new TypeError("끊김"))],
  ])("%s: 기록하지 못했다고 하지 않고, 확인되면 그 알림을 거둔다", async (_, lose) => {
    counter.wait(SKY, [[rice, 1]]);
    open();
    await choose("김하늘");
    const real = globalThis.fetch;
    let first = true;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const r = await real(url, init);
      if (url !== "/api/provisions" || !first) return r;
      first = false;
      return lose();
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    try {
      record();
      await waitFor(() => expect(counter.recorded.size).toBe(1));
      await act(() => vi.advanceTimersByTimeAsync(10_500));
      expect(document.body).not.toHaveTextContent("기록하지 못했어요");
      await act(() => vi.advanceTimersByTimeAsync(3_000));
      expect(await toast(/김하늘님 제공을 기록했어요/)).toBeInTheDocument();
      await waitFor(() => expect(errors()).toEqual([]));
      expect(counter.recorded.size).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("답을 못 받은 기록이 있는 채 창을 닫거나 새로 고치면", () => {
  const leaving = () => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };
  async function unanswered() {
    counter.wait(SKY, [[rice, 1]]);
    counter.wait(SEA);
    open();
    await choose("김하늘");
    expect(leaving()).toBe(false);
    counter.before = (what) => {
      if (what === "record") throw new TypeError("끊김");
    };
    record();
    await screen.findByText(/다시 누르면 같은 기록인지 확인해요/);
    // 못 보낸 변경은 없고 연결도 살아 있다.
    expect(leaving()).toBe(true);
    counter.before = () => {};
  }

  it("다른 고객을 담는 사이에도 브라우저가 묻고, 확인이 끝나면 묻지 않는다", async () => {
    await unanswered();
    await choose("박바다");
    expect(leaving()).toBe(true);
    await choose("김하늘");
    record();
    await toast(/김하늘님 제공을 기록했어요/);
    expect(leaving()).toBe(false);
  });

  it("기록되지 않은 것으로 확인돼도 묻지 않는다", async () => {
    await unanswered();
    lee({ type: "add_line", visitorId: counter.visitors[0]!.id, productId: milk.id, delta: 1 });
    record();
    await screen.findByRole("group", { name: "그사이 담은 것이 바뀌었어요" });
    expect(counter.recorded.size).toBe(0);
    expect(leaving()).toBe(false);
  });
});

describe("창구를 열어 둔 채 자정을 넘기면", () => {
  it("못 보낸 고객까지 비우고 짧게 알린다. 서버에는 새 날의 것으로 넣지 않는다", async () => {
    counter.wait(SEA, [[rice, 1]]);
    extra["GET /api/customers/search?q=%EA%B9%80%ED%95%98%EB%8A%98"] = () => ({ body: { customers: [person(SKY, "김하늘").customer] } });
    extra["GET /api/customers/7/provision-status"] = () => ({ body: person(SKY, "김하늘") });
    open();
    await card("박바다");
    counter.before = () => {
      throw new TypeError("끊김");
    };
    await screen.findByText(/연결이 끊겼어요\./);
    const box = screen.getByRole("combobox", { name: "고객 찾기" });
    fireEvent.change(box, { target: { value: "김하늘" } });
    await screen.findByRole("option", { name: /김하늘/ });
    fireEvent.keyDown(box, { key: "Enter" });
    await card("김하늘");
    counter.nextDay("2026-12-24");
    counter.before = () => {};
    expect(await toast(/날이 바뀌어 대기가 비워졌어요/)).toHaveTextContent("어제 담던 것은 기록되지 않았어요.");
    await waitFor(() => expect(screen.queryByRole("list", { name: "대기 고객" })).not.toBeInTheDocument());
    await sleep(300);
    expect(counter.visitors).toEqual([]);
  });
});

describe("초점이 있던 대기 고객을 남이 끝내면", () => {
  it("옆 고객으로, 없으면 찾기 칸으로 옮긴다. 다른 곳에 있던 초점은 건드리지 않는다", async () => {
    const sky = counter.wait(SKY, [[rice, 1]]);
    const sea = counter.wait(SEA);
    open();
    const first = await card("김하늘");
    act(() => first.focus());
    counter.end(sky, "recorded");
    await waitFor(() => expect(first).not.toBeInTheDocument());
    const next = await card("박바다");
    expect(next).toHaveFocus();
    counter.end(sea, "removed");
    await waitFor(() => expect(next).not.toBeInTheDocument());
    expect(screen.getByRole("combobox", { name: "고객 찾기" })).toHaveFocus();
  });

  it("빼려고 띄운 확인 창에 초점이 있었어도 옆 고객으로 간다", async () => {
    const sky = counter.wait(SKY, [[rice, 1]]);
    counter.wait(SEA);
    open();
    await card("김하늘");
    fireEvent.click(screen.getByRole("button", { name: "김하늘 대기에서 빼기" }));
    const ask = await screen.findByRole("alertdialog");
    await waitFor(() => expect(ask).toContainElement(document.activeElement as HTMLElement));
    counter.end(sky, "recorded");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    await sleep(50);
    expect(await card("박바다")).toHaveFocus();
  });

  it("상품 칸에서 찍는 중이면 초점은 그대로다", async () => {
    counter.wait(SKY, [[rice, 1]]);
    const sea = counter.wait(SEA);
    open();
    await choose("김하늘");
    counter.end(sea, "recorded");
    await waitFor(() => expect(within(screen.getByRole("list", { name: "대기 고객" })).queryByText("박바다")).not.toBeInTheDocument());
    expect(entry()).toHaveFocus();
  });
});

describe("상품 목록을 새로 받지 못하면", () => {
  it("한 번 실패했다고 그만두지 않고, 이어져 있는 동안 간격을 두고 다시 받는다", async () => {
    counter.wait(SKY);
    open();
    await choose("김하늘");
    const real = counter.routes()["GET /api/products/catalog*"]!;
    let down = true;
    let asked = 0;
    const send = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!url.startsWith("/api/products/catalog")) return send(url, init);
      asked++;
      const r = down ? { status: 500, body: { error: "INTERNAL", message: "잠깐" } } : { status: 200, ...(await real(init, url)) };
      return new Response(JSON.stringify(r.body), { status: r.status });
    });
    const fresh: Product = { id: 51, name: "새 두부", category: "반찬", price: 1, barcode: ean(51) };
    counter.products = [...goods, fresh];
    await waitFor(() => expect(asked).toBe(1));
    // 창구의 답이 올 때마다 매달리지는 않는다.
    await sleep(2_600);
    expect(asked).toBe(1);
    down = false;
    await waitFor(() => expect(asked).toBe(2), { timeout: 8_000 });
    await sleep(50);
    scan(fresh.barcode!);
    expect(shown()).toEqual([["새 두부", 1]]);
  }, 20_000);
});

describe("끊긴 동안 모르는 바코드를 이어 찍으면", () => {
  it("되돌린 숫자는 다음에 찍을 때 덮이고, 못 찾은 것은 모두 글에 남는다. 찾으면 그 글에서 빠진다", async () => {
    const u = userEvent.setup();
    // 바쁜 PC에서는 숫자가 칸에 그려지기 전에 다음 그림이 먼저 올 수 있다.
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((f) => {
      f(0);
      return 0;
    });
    const found: Product[] = [60, 61].map((n) => ({ id: n, name: `새 물품 ${n}`, category: "음료", price: 1, barcode: ean(n) }));
    const [a, b] = found as [Product, Product];
    let down = true;
    for (const p of found) extra[`GET /api/products/barcode/${p.barcode}`] = () => {
      if (down) throw new TypeError("끊김");
      counter.products = [...counter.products, p];
      return { body: { product: p } };
    };
    counter.wait(SKY);
    open();
    await choose("김하늘");
    await u.keyboard(`${a.barcode}{Enter}`);
    await waitFor(() => expect(entry()).toHaveValue(a.barcode));
    expect(await screen.findByText(`상품을 찾지 못했어요. 연결을 확인하고 Enter를 다시 눌러 주세요. (${a.barcode})`, { exact: false })).toBeInTheDocument();
    expect((entry() as HTMLInputElement).selectionEnd! - (entry() as HTMLInputElement).selectionStart!).toBe(13);
    // 이어서 찍으면 뒤에 붙지 않는다.
    await u.keyboard(`${b.barcode}{Enter}`);
    const both = await screen.findByText(`상품 2개를 찾지 못했어요. 연결을 확인하고 다시 찍어 주세요. (${a.barcode}, ${b.barcode})`, { exact: false });
    // 아는 상품을 담아도 못 찾은 것이 묻히지 않는다.
    await u.keyboard(`${rice.barcode}{Enter}`);
    expect(shown()).toEqual([["물품01", 1]]);
    expect(both).toBeInTheDocument();
    down = false;
    await u.keyboard(`${a.barcode}{Enter}`);
    await waitFor(() => expect(shown()).toContainEqual(["새 물품 60", 1]));
    expect(screen.getByText(`상품을 찾지 못했어요. 연결을 확인하고 다시 찍어 주세요. (${b.barcode})`, { exact: false })).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "못 찾은 상품 글 닫기" }));
    expect(screen.queryByText(/찾지 못했어요/)).not.toBeInTheDocument();
    expect(entry()).toHaveFocus();
  });

  it("그사이 상품을 알게 됐어도 기록하는 중이라 담지 못했으면 못 찾은 것으로 남아 있고, 기록이 안 된 뒤 다시 찍어 담으면 빠진다", async () => {
    const u = userEvent.setup();
    const p: Product = { id: 62, name: "새 물품 62", category: "음료", price: 1, barcode: ean(62) };
    extra[`GET /api/products/barcode/${p.barcode}`] = () => {
      throw new TypeError("끊김");
    };
    let fail = () => {};
    counter.before = (what) => (what === "record" ? new Promise((_, no) => (fail = () => no(new TypeError("끊김")))) : undefined);
    counter.wait(SKY, [[rice, 1]]);
    open();
    await choose("김하늘");
    await u.keyboard(`${p.barcode}{Enter}`);
    const left = () => screen.queryByText(new RegExp(`찾지 못했어요.*${p.barcode}`));
    await waitFor(() => expect(left()).toBeInTheDocument());
    // 다른 자리에서 등록한 상품이 목록으로 들어온다.
    counter.products = [...counter.products, p];
    await sleep(2_500);
    record();
    await waitFor(() => expect(calls.some((c) => c.url === "/api/provisions")).toBe(true));
    scan(p.barcode!);
    expect(await screen.findByText(/새 물품 62[은는] 담지 않았어요/)).toBeInTheDocument();
    expect(shown()).toEqual([["물품01", 1]]);
    counter.before = () => {};
    await act(async () => fail());
    await waitFor(() => expect(confirmButton()).toBeEnabled());
    expect(left()).toBeInTheDocument();
    scan(p.barcode!);
    await waitFor(() => expect(shown()).toContainEqual(["새 물품 62", 1]));
    expect(left()).toBeNull();
  }, 15_000);
});

describe("직원이 바뀌면", () => {
  it("앞 직원이 못 보낸 것과 고른 고객이 다음 직원에게 보이지 않고, 다음 직원의 이름으로 가지 않는다", async () => {
    counter.wait(SKY, [[rice, 1]]);
    const { meClient } = open();
    await choose("김하늘");
    counter.before = () => {
      throw new TypeError("끊김");
    };
    scan(milk.barcode!);
    await screen.findByText(/아직 다른 PC에 안 보여요/);
    who = me({ user: { ...me().user, id: 2, displayName: "최담당" } });
    await act(() => meClient.refetchQueries({ queryKey: ["me"], exact: true }));
    counter.before = () => {};
    const at = calls.length;
    await waitFor(() => expect(within(screen.getByRole("list", { name: "대기 고객" })).getByText("김하늘")).toBeInTheDocument());
    await sleep(2_500);
    expect(screen.getByText("담을 고객을 골라 주세요")).toBeInTheDocument();
    expect(calls.slice(at).filter((c) => c.url === "/api/counter/ops")).toEqual([]);
    expect(counter.cart(SKY)).toEqual([["물품01", 1]]);
  });

  it("같은 직원의 PIN이 끝났다 돌아오면, 못 보낸 것은 남아 있다가 그 직원 이름으로 간다", async () => {
    counter.wait(SKY);
    const { meClient } = open();
    await choose("김하늘");
    let locked = true;
    extra = {};
    counter.before = () => {
      if (locked) throw new ApiError(403, "PIN_REQUIRED", "직원을 고르고 PIN을 넣으세요.");
    };
    const send = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (locked && url.startsWith("/api/counter") ? new Response(JSON.stringify({ error: "PIN_REQUIRED", message: "x" }), { status: 403 }) : send(url, init)));
    scan(rice.barcode!);
    await sleep(300);
    // 서버가 막는 동안 다시 보내기를 되풀이하지 않는다.
    expect(shown()).toEqual([["물품01", 1]]);
    locked = false;
    counter.before = () => {};
    await act(() => meClient.refetchQueries({ queryKey: ["me"], exact: true }));
    await waitFor(() => expect(counter.cart(SKY)).toEqual([["물품01", 1]]), { timeout: 8_000 });
    const body = JSON.parse(String(calls.filter((c) => c.url === "/api/counter/ops").at(-1)!.init!.body)) as { by: number };
    expect(body.by).toBe(1);
  });
});

describe("미리 받아 둔 상품에서 찾기", () => {
  const p = (id: number, name: string, barcode: string | null = null): Product => ({ id, name, category: "", price: 1, barcode });
  it("서버의 찾기와 같은 차례(같은 이름, 그 말로 시작, 들어 있음, 그 안에서는 이름 차례)로 10개까지", () => {
    const c = makeCatalog("t", [p(1, "컵라면"), p(2, "라면사리"), p(3, "라면"), p(4, "Milk"), p(5, "봉지라면", "2000000000015"), p(6, "라면 5개입")]);
    expect(searchCatalog(c, " 라면 ").map((x) => x.name)).toEqual(["라면", "라면 5개입", "라면사리", "봉지라면", "컵라면"]);
    expect(searchCatalog(c, "MIL").map((x) => x.id)).toEqual([4]);
    expect(searchCatalog(c, "")).toEqual([]);
    expect(searchCatalog(makeCatalog("t", Array.from({ length: 30 }, (_, i) => p(i, `콩${i}`))), "콩")).toHaveLength(10);
  });
  it("같은 바코드가 둘이면 먼저 만든 상품", () => {
    expect(makeCatalog("t", [p(3, "앞", "1"), p(9, "뒤", "1")]).byBarcode.get("1")!.name).toBe("앞");
  });
});

// 사용자 이벤트로 한 번: 넣기부터 기록까지 마우스 없이.
it("고객을 찾아 넣고, 찍고, 기록하고, 다음 고객을 바로 친다", async () => {
  extra["GET /api/customers/search?q=%EA%B9%80"] = () => ({ body: { customers: [person(SKY, "김하늘").customer] } });
  extra["GET /api/customers/7/provision-status"] = () => ({ body: person(SKY, "김하늘") });
  const user = userEvent.setup();
  open();
  const search = await screen.findByRole("combobox", { name: "고객 찾기" });
  await user.type(search, "김");
  await screen.findByRole("option", { name: /김하늘/, selected: true });
  await user.keyboard("{Enter}");
  await card("김하늘");
  await user.keyboard("{ArrowDown}{Enter}");
  await waitFor(() => expect(entry()).toHaveFocus());
  await user.keyboard(`${rice.barcode}{Enter}${milk.barcode}{Enter}`);
  expect(shown()).toEqual([["물품01", 1], ["물품02", 1]]);
  await user.keyboard("{Control>}{Enter}{/Control}");
  // 30점이 안 되면 한 번 알리고, 커서는 확인 단추에 있어 Enter로 넘긴다(#99).
  expect(screen.getByRole("group", { name: "이대로 기록할까요?" })).toHaveTextContent("합계가 1점이에요. 29점 더 담을 수 있어요.");
  await user.keyboard("{Enter}");
  expect(await toast(/김하늘님 제공을 기록했어요\(1점\)/)).toBeInTheDocument();
  await waitFor(() => expect(search).toHaveFocus());
});

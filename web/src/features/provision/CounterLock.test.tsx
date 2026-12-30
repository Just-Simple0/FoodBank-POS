import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast as sonner } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Product, ProvisionStatus } from "../../api/provision";
import { markPinLocked } from "../../app/pinLocal";
import { FakeCounter, LEE } from "../../test/fakeCounter";
import type { Handler } from "../../test/fetchMock";
import { enterAs, lockNow, office, OFFICE_STAFF } from "../../test/office";
import { renderApp } from "../../test/render";

/**
 * 창구를 쓰다 잠갔을 때(app/desk.ts, counterSync.ts의 pause): 보낼 수 있는 것은 잠기기 전에 보내고, 못 보낸 것은 그 직원이 돌아왔을 때 그 직원의 이름으로만 간다.
 * 서버 흉내는 진짜처럼 세션을 본다: 잠겼으면 403, 보낸 사람(by)이 지금 직원이 아니면 409. 사람과 상품은 모두 가짜다.
 */
vi.mock("../../lib/motionFeatures", () => {
  throw new Error("받지 못함");
});
vi.mock("@number-flow/react", () => ({ default: ({ value }: { value: number }) => <span aria-hidden="true">{value}</span> }));

const rice: Product = { id: 1, name: "쌀 4kg", category: "곡류", price: 7, barcode: "2000000000015" };
const milk: Product = { id: 2, name: "두유", category: "음료", price: 1, barcode: "2000000000022" };
const SKY = 7;
const SEA = 8;
const person = (id: number, name: string): ProvisionStatus => ({
  customer: { id, name, birth: "1948-03-12", gender: "여", region1: "가나동", phone: "01000000001", status: "지원", address: "", note: "" },
  lastVisit: null,
  visitedThisMonth: null,
  lifeloveThisQuarter: false,
  quarter: "2026-Q4",
  lastProvision: null,
});

let counter: FakeCounter;
let pc: ReturnType<typeof office>["pc"];
let calls: ReturnType<typeof office>["calls"];
/** 서버가 받아들인 것. 차례와 보낸 사람. */
let log: string[];
const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

beforeEach(() => {
  const people = new Map([[SKY, person(SKY, "김하늘")], [SEA, person(SEA, "박바다")]]);
  counter = new FakeCounter((id) => people.get(id) ?? null);
  counter.products = [rice, milk];
  counter.wait(SKY);
  log = [];
});
afterEach(() => {
  vi.useRealTimers();
  sonner.dismiss();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

function open(extra: Record<string, Handler> = {}, path = "/provision", start = 2) {
  const guard =
    (name: string, h: Handler): Handler =>
    async (init, url) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as { by?: number; counter?: { by: number } }) : null;
      const by = body?.by ?? body?.counter?.by;
      const refuse = () => {
        if (pc.me.state !== "ok") return { status: 403, body: { error: "PIN_REQUIRED", message: "직원을 고르고 PIN을 넣으세요." } };
        if (by !== undefined && by !== pc.me.user.id) return { status: 409, body: { error: "OTHER_STAFF", message: "다른 직원이 쓰고 있어요." } };
        return null;
      };
      const no = refuse();
      if (no) return no;
      const r = await h(init, url);
      if (by !== undefined) log.push(`${name} ${by}`);
      return r;
    };
  const { "GET /api/counter*": look, "POST /api/counter/ops": send, "POST /api/provisions": record, ...rest } = counter.routes();
  const o = office(
    {
      "GET /api/category-policies": () => ({ body: { policies: [] } }),
      "GET /api/counter*": guard("보기", look!),
      "POST /api/counter/ops": guard("담기", send!),
      "POST /api/provisions": guard("기록", record!),
      "POST /api/pin/lock": () => {
        log.push(`잠금 ${pc.me.user?.id}`);
        pc.me = pc.door();
        return { body: { ok: true } };
      },
      ...rest,
      ...extra,
    },
    start,
  );
  ({ pc, calls } = o);
  return { ...o, ...renderApp(path) };
}
const entry = () => screen.getByRole("combobox", { name: "바코드 또는 상품 이름" });
async function choose(name: string) {
  fireEvent.click((await within(await screen.findByRole("list", { name: "대기 고객" })).findByText(name)).closest("button")!);
  await screen.findByRole("heading", { name });
  await waitFor(() => expect(entry()).toHaveFocus());
}
function scan(p: Product) {
  fireEvent.change(entry(), { target: { value: p.barcode } });
  fireEvent.keyDown(entry(), { key: "Enter" });
}
const confirmButton = () => screen.queryByRole("button", { name: "이대로 기록" });
/** 기록을 누르고, 30점이 안 돼 묻는 띠(#99)에서 「이대로 기록」까지 누른다. 띠가 이미 떠 있으면 거기서 누른다. */
function record() {
  if (!confirmButton()) fireEvent.click(screen.getByRole("button", { name: /^제공 기록/ }));
  fireEvent.click(confirmButton()!);
}
const shown = () => [...document.querySelectorAll<HTMLElement>("tr[data-row]")].map((r) => [r.querySelector("b, s")!.textContent, Number(r.querySelector<HTMLInputElement>("input")?.value ?? 0)]);
const toasts = () => document.querySelectorAll("[data-sonner-toast]").length;
const counterCalls = () => calls.filter((c) => c.url.startsWith("/api/counter")).length;
const opIds = () => calls.filter((c) => c.url === "/api/counter/ops").flatMap((c) => (JSON.parse(String(c.init!.body)) as { ops: { opId: string }[] }).ops.map((o) => o.opId));
const door = () => screen.findByRole("heading", { name: "누가 쓰나요?" });
/** 저절로 잠기거나 다른 탭에서 잠갔을 때처럼, 단추를 거치지 않고 가려진다. */
const hide = async () => {
  act(() => markPinLocked(pc.me.pin!.id));
  await door();
};

describe("잠그기 전에 보낼 수 있는 것", () => {
  it("막 담은 것은 느린 연결에서도 잠금보다 먼저 서버에 들어간다. 화면은 그것을 기다리지 않고 바로 가린다", async () => {
    const u = userEvent.setup();
    counter.before = () => new Promise((r) => setTimeout(r, 250));
    open();
    await choose("김하늘");
    scan(rice);
    scan(milk);
    const at = performance.now();
    await u.click(document.querySelector<HTMLElement>('[data-part="lock"]')!);
    expect(document.body).not.toHaveTextContent("김하늘");
    expect(performance.now() - at).toBeLessThan(200);
    await waitFor(() => expect(log.at(-1)).toBe("잠금 2"));
    expect(log.filter((l) => l.startsWith("담기")).length).toBeGreaterThan(0);
    expect(log.filter((l) => !l.startsWith("담기 2"))).toEqual(["잠금 2"]);
    expect(counter.cart(SKY)).toEqual([["쌀 4kg", 1], ["두유", 1]]);
  });

  it("적던 비고도 함께 간다. 돌아오면 칸은 그대로다", async () => {
    const u = userEvent.setup();
    open();
    await choose("김하늘");
    const note = screen.getByRole("textbox", { name: /비고/ });
    await u.type(note, "보청기");
    await lockNow(u);
    await waitFor(() => expect(log.at(-1)).toBe("잠금 2"));
    expect(counter.visitors[0]!.note).toBe("보청기");
    await enterAs(u, "이사무");
    expect(note).toHaveValue("보청기");
    expect(note).toHaveFocus();
  });

  it("기록을 누르고 바로 잠그면 한 번 기록되고, 결과는 돌아온 뒤에 알린다", async () => {
    const u = userEvent.setup();
    counter.before = (what) => (what === "record" ? new Promise((r) => setTimeout(r, 300)) : undefined);
    open();
    await choose("김하늘");
    scan(rice);
    await waitFor(() => expect(counter.cart(SKY)).toEqual([["쌀 4kg", 1]]));
    record();
    await u.click(document.querySelector<HTMLElement>('[data-part="lock"]')!);
    await waitFor(() => expect(log.at(-1)).toBe("잠금 2"));
    expect(log.slice(-2)).toEqual(["기록 2", "잠금 2"]);
    await sleep(50);
    expect(document.documentElement.outerHTML).not.toContain("김하늘");
    expect(toasts()).toBe(0);

    await enterAs(u, "정도움");
    await sleep(50);
    expect(toasts()).toBe(0);
    await lockNow(u);
    await enterAs(u, "이사무");
    expect(await screen.findByText("김하늘님 제공을 기록했어요(7점).")).toBeInTheDocument();
    expect(counter.recorded.size).toBe(1);
    expect(within(screen.getByRole("region", { name: "담기" })).queryByRole("heading", { name: "김하늘" })).not.toBeInTheDocument();
  });

  it.each([true, false])("답이 오지 않는 기록을 두고 잠갔다 돌아오면, 됐는지 확인해 한 번만 기록하고 됐으면 됐다고만 알린다(서버에 닿았는지: %s)", async (reached) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    counter.apply([{ type: "add_line", visitorId: counter.visitors[0]!.id, productId: 1, delta: 1 }] as never, LEE);
    open();
    await choose("김하늘");
    await waitFor(() => expect(shown()).toEqual([["쌀 4kg", 1]]));
    const real = globalThis.fetch;
    let first = true;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url !== "/api/provisions" || !first) return real(url, init);
      first = false;
      if (reached) await real(url, init);
      return new Promise<Response>(() => {});
    });
    record();
    await u.click(document.querySelector<HTMLElement>('[data-part="lock"]')!);
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    await waitFor(() => expect(log.at(-1)).toBe("잠금 2"));
    await act(() => vi.advanceTimersByTimeAsync(7_000));
    expect(toasts()).toBe(0);
    await enterAs(u, "이사무");
    if (!reached) {
      expect(await screen.findByText(/김하늘님 제공이 기록됐는지 아직 몰라요/)).toBeInTheDocument();
      expect(counter.recorded.size).toBe(0);
      await waitFor(() => expect(confirmButton()).not.toHaveAttribute("aria-busy"));
      record();
    }
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(await screen.findByText("김하늘님 제공을 기록했어요(7점).")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/아직 몰라요/)).not.toBeInTheDocument());
    expect(counter.recorded.size).toBe(1);
  });

  it("「담은 것까지 다시 넣기」를 누르고 바로 잠가도 물품까지 들어간 뒤에 잠긴다", async () => {
    const u = userEvent.setup();
    counter.apply([{ type: "add_line", visitorId: counter.visitors[0]!.id, productId: 1, delta: 2 }] as never, LEE);
    open();
    await choose("김하늘");
    await waitFor(() => expect(shown()).toEqual([["쌀 4kg", 2]]));
    counter.end(counter.visitors[0]!.id, "removed");
    const back = await screen.findByRole("button", { name: "담은 것까지 다시 넣기" });
    counter.before = (what) => (what === "send" ? new Promise((r) => setTimeout(r, 200)) : undefined);
    fireEvent.click(back);
    await u.click(document.querySelector<HTMLElement>('[data-part="lock"]')!);
    await waitFor(() => expect(log.at(-1)).toBe("잠금 2"));
    expect(counter.cart(SKY)).toEqual([["쌀 4kg", 2]]);
  });

  it("세션이 끝난 채 기록을 눌렀으면, 돌아온 뒤 아직 기록하지 않았다고 알린다", async () => {
    const u = userEvent.setup();
    counter.apply([{ type: "add_line", visitorId: counter.visitors[0]!.id, productId: 1, delta: 1 }] as never, LEE);
    open();
    await choose("김하늘");
    await waitFor(() => expect(shown()).toEqual([["쌀 4kg", 1]]));
    // 책임자가 PIN을 다시 주어 서버에서 먼저 끝났다. 못 보낸 것이 있어도 없어도 같다.
    for (const pending of [false, true]) {
      if (pending) scan(milk);
      pc.me = pc.door();
      record();
      await door();
      expect(document.body).not.toHaveTextContent("김하늘");
      await enterAs(u, "이사무");
      expect(await screen.findByText("김하늘님 제공은 아직 기록하지 않았어요.")).toBeInTheDocument();
      expect(toasts()).toBe(1);
      expect(counter.recorded.size).toBe(0);
      fireEvent.click(screen.getByRole("button", { name: "닫기" }));
      await waitFor(() => expect(toasts()).toBe(0));
      await waitFor(() => expect(confirmButton() ?? screen.getByRole("button", { name: /^제공 기록/ })).toBeEnabled());
    }
  });

  it("다른 탭에서 다른 직원이 들어왔으면(OTHER_STAFF) 내 상태를 다시 물어 화면을 바꾼다", async () => {
    open();
    await choose("김하늘");
    pc.me = pc.as(4);
    scan(rice);
    expect(await screen.findByRole("link", { name: /^내 정보: 정도움/ })).toBeInTheDocument();
    expect(counter.cart(SKY)).toEqual([]);
  });

  it("서버의 답이 오지 않으면 3초까지만 기다리고 잠근다. 돌아오면 같은 번호로 다시 보내 한 번만 담긴다", async () => {
    const u = userEvent.setup();
    let stuck = false;
    open();
    await choose("김하늘");
    // 서버는 받았는데 답이 돌아오지 않는다.
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const r = await real(url, init);
      return stuck && url === "/api/counter/ops" ? new Promise<Response>(() => {}) : r;
    });
    stuck = true;
    scan(rice);
    const at = performance.now();
    await u.click(document.querySelector<HTMLElement>('[data-part="lock"]')!);
    await waitFor(() => expect(log.at(-1)).toBe("잠금 2"));
    expect(performance.now() - at).toBeGreaterThan(2_500);
    expect(performance.now() - at).toBeLessThan(4_000);
    const before = opIds();
    stuck = false;
    await enterAs(u, "이사무");
    expect(shown()).toEqual([["쌀 4kg", 1]]);
    await waitFor(() => expect(opIds().length).toBe(before.length * 2));
    expect(opIds().slice(before.length)).toEqual(before);
    await sleep(100);
    expect(counter.cart(SKY)).toEqual([["쌀 4kg", 1]]);
    expect(shown()).toEqual([["쌀 4kg", 1]]);
  }, 15_000);
});

describe("못 보낸 것", () => {
  /** 끊긴 채 담고 잠근다. */
  async function offlineThenLock(u: ReturnType<typeof userEvent.setup>, extra: Record<string, Handler> = {}) {
    const app = open(extra);
    await choose("김하늘");
    counter.before = () => {
      throw new TypeError("끊김");
    };
    scan(rice);
    scan(milk);
    await screen.findByText(/아직 다른 PC에 안 보여요/);
    await lockNow(u);
    counter.before = () => {};
    return app;
  }

  it("잠긴 동안이나 다른 직원이 쓰는 동안에는 가지 않고, 그 직원이 돌아오면 그 이름으로 한 번 간다. 그사이 바뀐 것도 함께 보인다", async () => {
    const u = userEvent.setup();
    await offlineThenLock(u);
    // 끊긴 줄 알면 기다리지 않고 바로 잠근다.
    await waitFor(() => expect(log.at(-1)).toBe("잠금 2"));
    const at = counterCalls();
    await sleep(2_600);
    window.dispatchEvent(new Event("online"));
    await sleep(100);
    expect(counterCalls()).toBe(at);

    await enterAs(u, "정도움");
    await u.click(screen.getByRole("link", { name: "창구" }));
    await choose("김하늘");
    expect(shown()).toEqual([]);
    scan(milk);
    await waitFor(() => expect(counter.cart(SKY)).toEqual([["두유", 1]]));
    counter.apply([{ type: "add_visitor", customerId: SEA }] as never, LEE);
    await sleep(1_500);
    expect(log.filter((l) => l === "담기 2")).toEqual([]);
    expect(shown()).toEqual([["두유", 1]]);
    await lockNow(u);

    await enterAs(u, "이사무");
    await waitFor(() => expect(counter.cart(SKY)).toEqual([["두유", 2], ["쌀 4kg", 1]]));
    await waitFor(() => expect(shown()).toEqual([["두유", 2], ["쌀 4kg", 1]]));
    expect(await screen.findByText("박바다")).toBeInTheDocument();
    expect(log.filter((l) => l === "담기 2")).toHaveLength(1);
    await sleep(1_500);
    expect(counter.cart(SKY)).toEqual([["두유", 2], ["쌀 4kg", 1]]);
  }, 20_000);

  it("그 직원의 역할이 바뀌어 화면을 새로 열어도 못 보낸 것은 마저 간다", async () => {
    const u = userEvent.setup();
    const { desks } = await offlineThenLock(u);
    pc.staff = OFFICE_STAFF.map((s) => (s.id === 2 ? { ...s, role: "manager" as const } : s));
    await enterAs(u, "이사무");
    expect(desks).toHaveLength(2);
    expect(desks[1]!.router.state.location.pathname).toBe("/");
    await waitFor(() => expect(counter.cart(SKY)).toEqual([["쌀 4kg", 1], ["두유", 1]]));
    expect(log.filter((l) => l.startsWith("담기"))).toEqual(["담기 2"]);
    await waitFor(() => expect(desks[0]!.qc.getQueryCache().getAll()).toEqual([]));
  });

  it("네 사람이 넘게 쓰고 가도, 못 보낸 것이 있는 직원의 화면은 버리지 않는다", async () => {
    const u = userEvent.setup();
    const { desks } = await offlineThenLock(u);
    for (const name of ["박관리", "정도움", "한보탬", "오나눔"]) {
      await enterAs(u, name);
      await lockNow(u);
    }
    await enterAs(u, "이사무");
    expect(desks).toHaveLength(5);
    await waitFor(() => expect(counter.cart(SKY)).toEqual([["쌀 4kg", 1], ["두유", 1]]));
  }, 20_000);

  it("담은 것은 다 보냈어도 기록이 됐는지 모르는 직원의 화면은 네 사람이 넘게 쓰고 가도 버리지 않고, 돌아오면 같은 번호로 확인한다", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    counter.apply([{ type: "add_line", visitorId: counter.visitors[0]!.id, productId: 1, delta: 1 }] as never, LEE);
    const { desks } = open();
    await choose("김하늘");
    await waitFor(() => expect(shown()).toEqual([["쌀 4kg", 1]]));
    const real = globalThis.fetch;
    let first = true;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url !== "/api/provisions" || !first) return real(url, init);
      first = false;
      await real(url, init);
      return new Promise<Response>(() => {});
    });
    record();
    await u.click(document.querySelector<HTMLElement>('[data-part="lock"]')!);
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    await waitFor(() => expect(log.at(-1)).toBe("잠금 2"));
    for (const name of ["박관리", "정도움", "한보탬", "오나눔"]) {
      await enterAs(u, name);
      await lockNow(u);
    }
    expect(toasts()).toBe(0);
    await enterAs(u, "이사무");
    expect(desks).toHaveLength(5);
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(await screen.findByText("김하늘님 제공을 기록했어요(7점).")).toBeInTheDocument();
    expect(counter.recorded.size).toBe(1);
  }, 20_000);

  it("창을 닫으려 하면 잠긴 화면에서도 브라우저가 묻게 한다", async () => {
    const u = userEvent.setup();
    await offlineThenLock(u);
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });
});

describe("잠긴 동안", () => {
  it("창구를 보러 가지 않고, 돌아오면 고른 고객 그대로 지금 모습으로 맞춘다. 고치던 수량도 남는다", async () => {
    const u = userEvent.setup();
    counter.apply([{ type: "add_line", visitorId: counter.visitors[0]!.id, productId: 1, delta: 1 }] as never, LEE);
    open();
    await choose("김하늘");
    const qty = await screen.findByRole("textbox", { name: "쌀 4kg 수량" });
    await u.clear(qty);
    await u.type(qty, "12");
    await hide();
    const at = counterCalls();
    await sleep(3_000);
    expect(counterCalls()).toBe(at);
    // 잠그면서 칸을 떠난 것으로 쳐 반영하지도 않는다.
    expect(counter.cart(SKY)).toEqual([["쌀 4kg", 1]]);
    // 이 브라우저에 남는 것에 이름이 없다.
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toMatch(/김하늘|쌀/);

    counter.apply([{ type: "add_line", visitorId: counter.visitors[0]!.id, productId: 2, delta: 3 }] as never, LEE);
    await enterAs(u, "이사무");
    expect(screen.getByRole("heading", { name: "김하늘" })).toBeInTheDocument();
    expect(qty).toHaveValue("12");
    expect(qty).toHaveFocus();
    expect(await screen.findByRole("textbox", { name: "두유 수량" })).toHaveValue("3");
    expect(qty).toHaveValue("12");
    await u.keyboard("{Enter}");
    await waitFor(() => expect(counter.cart(SKY)).toEqual([["쌀 4kg", 12], ["두유", 3]]));
  }, 15_000);

  it("담던 고객을 그사이 남이 기록했으면, 돌아왔을 때 누가 했는지 보인다", async () => {
    const u = userEvent.setup();
    open();
    await choose("김하늘");
    await hide();
    counter.end(counter.visitors[0]!.id, "recorded", LEE);
    await enterAs(u, "이사무");
    expect(await screen.findByText(/이담당님이/)).toBeInTheDocument();
  });
});

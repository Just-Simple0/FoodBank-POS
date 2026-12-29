import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enterAs, lockNow, office } from "../test/office";
import { App } from "./App";
import { resetDeskHistoryForTest } from "./deskHistory";
import { resetPinLocal } from "./pinLocal";
import { createQueryClient } from "./queryClient";

// 진짜 주소창(jsdom)과 잇는 라우터로 본다. 모두 가짜 데이터.
const LISTS = {
  "GET /api/customers": () => ({ body: { customers: [], total: 0, page: 1, pageSize: 50 } }),
  [`GET /api/customers?q=${encodeURIComponent("김하늘")}`]: () => ({ body: { customers: [], total: 0, page: 1, pageSize: 50 } }),
};
const at = () => decodeURIComponent(window.location.pathname + window.location.search);
const looking = () => screen.getByRole<HTMLInputElement>("searchbox", { name: "고객 찾기" }).value;
/** 이 탭의 브라우저 기록에 적힌 모든 것(주소와 값). */
let written: string[] = [];
const title = (name: string) => screen.findByRole("heading", { level: 1, name });

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  written = [];
  for (const how of ["pushState", "replaceState"] as const) {
    const real = window.history[how].bind(window.history);
    vi.spyOn(window.history, how).mockImplementation((state, _, url) => {
      written.push(decodeURIComponent(`${JSON.stringify(state)} ${url}`));
      real(state, "", url);
    });
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  resetDeskHistoryForTest();
  resetPinLocal();
  vi.unstubAllGlobals();
});

function start(url: string) {
  window.history.pushState(null, "", url);
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <App />
    </QueryClientProvider>,
  );
}
const back = () =>
  act(async () => {
    window.history.back();
    await new Promise((r) => setTimeout(r, 30));
  });

const forward = () =>
  act(async () => {
    window.history.forward();
    await new Promise((r) => setTimeout(r, 30));
  });

describe("직원마다 따로 갖는 주소", () => {
  it("잠그면 주소창에서 찾던 이름이 사라지고, 뒤로 가기를 눌러도 나오지 않는다. 돌아오면 보던 주소다", async () => {
    const u = userEvent.setup();
    office(LISTS);
    start("/customers?q=김하늘");
    await title("고객");
    await u.click(screen.getByRole("link", { name: "오늘" }));
    await title("오늘");
    await back();
    await title("고객");
    expect(at()).toBe("/customers");
    expect(looking()).toBe("김하늘");

    await lockNow(u);
    expect(at()).toBe("/");
    await enterAs(u, "이사무");
    expect(at()).toBe("/customers");
    expect(looking()).toBe("김하늘");
    await u.click(screen.getByRole("link", { name: "오늘" }));
    await title("오늘");
    await lockNow(u);
    // 앞 칸은 찾던 이름이 든 주소다.
    await back();
    expect(at()).toBe("/");
    expect(screen.getByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    await enterAs(u, "이사무");
    await title("오늘");
  });

  it("사이에 다른 직원이 쓰고 가도, 뒤로 가기는 저마다 자기 화면으로 간다", async () => {
    const u = userEvent.setup();
    office(LISTS);
    start("/customers?q=김하늘");
    await title("고객");
    await u.click(screen.getByRole("link", { name: "상품" }));
    await title("상품");
    await lockNow(u);

    await enterAs(u, "정도움");
    await title("오늘");
    expect(at()).toBe("/");
    // 첫 화면에서 뒤로 가도 앞 직원의 주소가 열리지 않는다.
    await back();
    expect(at()).toBe("/");
    await title("오늘");
    await u.click(screen.getByRole("link", { name: "상품" }));
    await title("상품");
    await u.click(screen.getByRole("link", { name: "창구" }));
    await title("창구");
    await back();
    await title("상품");
    await lockNow(u);

    await enterAs(u, "이사무");
    await title("상품");
    expect(at()).toBe("/products");
    await back();
    await title("고객");
    expect(at()).toBe("/customers");
    expect(looking()).toBe("김하늘");
  });

  it("새로 고친 뒤에도 내가 지나온 칸으로 돌아간다", async () => {
    const u = userEvent.setup();
    office(LISTS);
    const first = start("/customers?q=김하늘");
    await title("고객");
    await u.click(screen.getByRole("link", { name: "상품" }));
    await title("상품");
    first.unmount();
    render(
      <QueryClientProvider client={createQueryClient()}>
        <App />
      </QueryClientProvider>,
    );
    await title("상품");
    await back();
    await title("고객");
    expect(at()).toBe("/customers");
    // 찾던 글자는 메모리에만 있었다.
    expect(looking()).toBe("");
  });

  it("찾던 글자와 화면이 넘긴 값은 브라우저의 방문 기록에 적지 않는다. 뒤로 가면 이 탭의 기억으로 되살린다", async () => {
    const u = userEvent.setup();
    const { calls } = office({ ...LISTS, "GET /api/customers?q=*": () => ({ body: { customers: [], total: 0, page: 1, pageSize: 50 } }) });
    start("/customers");
    await u.type(await screen.findByRole("searchbox", { name: "고객 찾기" }), "박구름");
    await waitFor(() => expect(calls.some((c) => c.url === `/api/customers?q=${encodeURIComponent("박구름")}`)).toBe(true));
    await u.click(await screen.findByRole("link", { name: "상품" }));
    await title("상품");
    await back();
    await title("고객");
    expect(looking()).toBe("박구름");
    expect(at()).toBe("/customers");
    await lockNow(u);
    await enterAs(u, "이사무");
    expect(looking()).toBe("박구름");
    expect(written.length).toBeGreaterThan(3);
    expect(written.join("\n")).not.toMatch(/박|q=/);
    for (const w of written.slice(1)) expect(w).toMatch(/^\{"slot":-?\d+,"owner":("2:7\.0"|null)\} /);
  });

  it("이 화면을 열기 전의 칸으로 뒤로 가도 보던 화면 그대로고, 앞으로 가면 지나온 차례대로 열린다", async () => {
    const u = userEvent.setup();
    office(LISTS);
    window.history.replaceState(null, "", "/register");
    start("/customers?q=김하늘");
    await title("고객");
    await u.click(screen.getByRole("link", { name: "상품" }));
    await title("상품");
    await back();
    await title("고객");
    await back();
    expect(at()).toBe("/customers");
    expect(looking()).toBe("김하늘");
    await forward();
    expect(at()).toBe("/customers");
    expect(looking()).toBe("김하늘");
    await forward();
    await title("상품");
    expect(at()).toBe("/products");
    // 본문으로 건너뛰는 링크는 칸을 만들지 않는다.
    const length = window.history.length;
    await u.click(screen.getByRole("link", { name: "본문으로 건너뛰기" }));
    expect(document.getElementById("main")).toHaveFocus();
    expect(window.history.length).toBe(length);
    expect(window.location.hash).toBe("");
    await back();
    await title("고객");
  });

  it.each(["아는", "모르는"])("이 화면을 열기 전의 칸이 같은 주소에 #이 붙은 것이어도 뒤로 간 것으로 본다(몇 번째인지 %s 브라우저)", async (how) => {
    const u = userEvent.setup();
    office(LISTS);
    window.history.replaceState(null, "", "/customers#main");
    start("/customers?q=김하늘");
    const nav = { currentEntry: { index: 1 } };
    if (how === "아는") vi.stubGlobal("navigation", nav);
    await title("고객");
    nav.currentEntry.index = 2;
    await u.click(screen.getByRole("link", { name: "상품" }));
    await title("상품");
    // 두 칸을 한 번에 건너뛴다.
    nav.currentEntry.index = 0;
    await act(async () => {
      window.history.go(-2);
      await new Promise((r) => setTimeout(r, 30));
    });
    await title("상품");
    expect(window.location.hash).toBe("");
    // 앞으로 가던 기록이 그대로 남아 있다.
    nav.currentEntry.index = 1;
    await forward();
    await title("고객");
    expect(looking()).toBe("김하늘");
    nav.currentEntry.index = 2;
    await forward();
    await title("상품");
    expect(at()).toBe("/products");
  });

  it("주소창에 #을 쳐서 브라우저가 만든 칸은 앞으로 간 것이다", async () => {
    const u = userEvent.setup();
    office(LISTS);
    const nav = { currentEntry: { index: 1 } };
    vi.stubGlobal("navigation", nav);
    start("/customers?q=김하늘");
    await title("고객");
    nav.currentEntry.index = 2;
    await u.click(screen.getByRole("link", { name: "상품" }));
    await title("상품");
    nav.currentEntry.index = 3;
    await act(async () => {
      window.location.hash = "main";
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(at()).toBe("/products");
    nav.currentEntry.index = 2;
    await back();
    await title("상품");
    nav.currentEntry.index = 1;
    await back();
    await title("고객");
    expect(looking()).toBe("김하늘");
  });

  it("새로 고친 탭의 주소가 다른 직원이 보던 것이면 열지 않고 첫 화면에서 시작한다", async () => {
    const { pc } = office(LISTS);
    const first = start("/customers?q=김하늘");
    await title("고객");
    first.unmount();
    // 브라우저가 이 탭을 재워 둔 사이 다른 탭에서 직원이 바뀌었다.
    window.history.replaceState({ slot: 0, owner: "2:7.0" }, "", "/customers?q=김하늘");
    pc.me = pc.as(4);
    render(
      <QueryClientProvider client={createQueryClient()}>
        <App />
      </QueryClientProvider>,
    );
    await title("오늘");
    expect(at()).toBe("/");
    expect(JSON.stringify(window.history.state)).not.toContain('"2:7.0"');
  });

  it("PIN으로 막 들어오면 주소창의 깊은 주소가 아니라 오늘이다", async () => {
    const u = userEvent.setup();
    office(LISTS, null);
    start("/customers?q=김하늘");
    await enterAs(u, "이사무");
    await title("오늘");
    expect(at()).toBe("/");
  });

  it("적던 것과 받은 자료를 브라우저 저장소에 쓰지 않는다", async () => {
    const u = userEvent.setup();
    const { calls } = office(LISTS);
    start("/customers");
    await u.type(await screen.findByRole("searchbox", { name: "고객 찾기" }), "김하늘");
    await waitFor(() => expect(calls.some((c) => c.url === `/api/customers?q=${encodeURIComponent("김하늘")}`)).toBe(true));
    await lockNow(u);
    const stored = [window.localStorage, window.sessionStorage].flatMap((s) => Array.from({ length: s.length }, (_, i) => decodeURIComponent(`${s.key(i)}=${s.getItem(s.key(i)!)}`))).join();
    expect(stored).not.toContain("김하늘");
    expect(JSON.stringify(window.history.state)).not.toContain("김하늘");
  });
});

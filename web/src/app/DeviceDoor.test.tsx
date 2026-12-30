import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDeviceSessionForTest } from "../api/deviceSession";
import { registerPc } from "../api/deviceSession";
import { stubPublicServer } from "../test/fakeDevice";
import { mockFetch } from "../test/fetchMock";
import { me } from "../test/fixtures";
import { reloadPage } from "../lib/reloadPage";
import { renderApp } from "../test/render";

vi.mock("../lib/reloadPage", () => ({ reloadPage: vi.fn() }));

const UA = navigator.userAgent;
const stubNavigator = (over: object) => {
  for (const [k, value] of Object.entries(over)) Object.defineProperty(navigator, k, { configurable: true, value });
};
beforeEach(() => vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"], shouldAdvanceTime: true }));
afterEach(() => {
  resetDeviceSessionForTest();
  stubNavigator({ userAgent: UA, maxTouchPoints: 0 });
  window.history.replaceState(null, "", "/");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const who = () => screen.getByRole("complementary", { name: "접속 정보" });

describe("등록 안 된 PC", () => {
  it("번호 칸만 보이고 직원도 PC 이름도 없다. 번호를 넣으면 등록하고 직원 고르기로 간다", async () => {
    const u = user();
    const s = stubPublicServer();
    renderApp("/customers");
    expect(await screen.findByRole("heading", { name: "이 PC를 먼저 등록해 주세요" })).toBeInTheDocument();
    expect(who()).toHaveTextContent(/^FoodBank POS$/);
    const code = screen.getByLabelText("등록 번호");
    expect(code).toHaveFocus();
    await u.keyboard("123{Enter}");
    expect(screen.getByText("등록 번호는 숫자 8자리예요.")).toBeInTheDocument();
    await u.clear(code);
    await u.type(code, "4827 1590{Enter}");
    expect(await screen.findByText("쓸 수 없는 번호예요. 책임자에게 번호를 확인하세요.")).toBeInTheDocument();
    // 틀린 번호는 견줘 볼 수 있게 남고, 새로 치면 처음부터
    expect(code).toHaveValue("48271590");
    await u.type(code, "4");
    expect(code).toHaveValue("4");
    await u.clear(code);
    await u.paste("4827-1593");
    expect(code).toHaveValue("48271593");
    await u.click(screen.getByRole("button", { name: /등록하기/ }));
    expect(await screen.findByRole("heading", { name: "창구 2번 PC로 등록했어요" })).toBeInTheDocument();
    pass(2_300);
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /이사무/ })).toBeInTheDocument();
    expect(who()).toHaveTextContent("이 PC창구 2번 PC");
    // 등록한 뒤 직원 고르기까지 다시 묻지 않는다
    expect(s.calls.slice(s.calls.lastIndexOf("POST /api/register") + 1).sort()).toEqual(["GET /api/me", "GET /api/pin/staff"]);
  });

  it("카카오톡 안이나 아이패드 브라우저면 번호 칸 대신 어디서 열지 알린다", async () => {
    stubPublicServer();
    stubNavigator({ userAgent: "Mozilla/5.0 (Linux; Android 15; wv) Chrome/140.0 KAKAOTALK 11.0" });
    renderApp();
    expect(await screen.findByRole("heading", { name: "크롬이나 엣지에서 열어 주세요" })).toBeInTheDocument();
    expect(screen.getByText("카카오톡 안에서 열림")).toBeInTheDocument();
    cleanup();
    stubPublicServer();
    stubNavigator({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15", maxTouchPoints: 5 });
    renderApp();
    expect(await screen.findByRole("heading", { name: "홈 화면에 먼저 추가해 주세요" })).toBeInTheDocument();
    cleanup();
    // 홈 화면에 추가한 앱 안에서는 번호 칸
    stubPublicServer();
    vi.stubGlobal("matchMedia", (q: string) => Object.assign(new EventTarget(), { matches: q.includes("standalone"), media: q }));
    renderApp();
    expect(await screen.findByLabelText("등록 번호")).toBeInTheDocument();
  });
});

describe("등록 링크를 열면", () => {
  const openLink = (token = "TOKEN") => {
    window.history.replaceState(null, "", `/register#${token}`);
    return renderApp();
  };

  it("주소에서 토큰을 지우고 바로 등록해 직원 고르기로 간다", async () => {
    const s = stubPublicServer();
    openLink();
    expect(window.location.href).not.toContain("TOKEN");
    expect(await screen.findByRole("heading", { name: "창구 2번 PC로 등록했어요" })).toBeInTheDocument();
    pass(2_300);
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
    expect(window.location.pathname + window.location.hash).toBe("/");
    expect(s.calls.filter((c) => c === "POST /api/register")).toHaveLength(1);
  });

  it("못 쓰는 링크면 까닭을 가르지 않고 번호 넣기로 보낸다", async () => {
    const u = user();
    stubPublicServer();
    openLink("낡은것");
    expect(await screen.findByRole("heading", { name: "쓸 수 없는 등록 링크예요" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /번호 넣기/ })).toHaveFocus();
    await u.keyboard("{Enter}");
    expect(await screen.findByLabelText("등록 번호")).toHaveFocus();
  });

  it("같은 탭 주소창에 새 링크를 붙여 넣어도 등록한다", async () => {
    stubPublicServer();
    openLink("낡은것");
    await screen.findByRole("heading", { name: "쓸 수 없는 등록 링크예요" });
    act(() => void (window.location.hash = "#TOKEN"));
    expect(await screen.findByRole("heading", { name: "창구 2번 PC로 등록했어요" })).toBeInTheDocument();
  });

  it("이미 등록된 PC면 링크를 쓰지 않고 그 PC의 이름을 보인다", async () => {
    const u = user();
    const s = stubPublicServer();
    await registerPc({ token: "TOKEN" });
    s.token = "NEXT";
    openLink("NEXT");
    expect(await screen.findByRole("heading", { name: "이미 등록된 PC예요" })).toBeInTheDocument();
    expect(who()).toHaveTextContent("창구 2번 PC");
    expect(s.token).toBe("NEXT");
    expect(screen.getByText("이미 등록돼 있어서 이번에는 링크를 쓰지 않았어요.")).toBeInTheDocument();
    await u.keyboard("{Enter}");
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
  });

  it("닿지 못하면 토큰을 잊지 않고 다시 할 수 있다", async () => {
    const u = user();
    stubPublicServer();
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("x")));
    openLink();
    expect(await screen.findByRole("heading", { name: "서버에 연결하지 못했어요" })).toBeInTheDocument();
    vi.stubGlobal("fetch", real);
    await u.click(screen.getByRole("button", { name: /다시 시도/ }));
    expect(await screen.findByRole("heading", { name: "창구 2번 PC로 등록했어요" })).toBeInTheDocument();
  });

  it("카카오톡 안에서는 쓰지 않고, 링크째 복사하게 한다(주소에도 남겨 다른 브라우저로 열기가 되게)", async () => {
    const u = user();
    const s = stubPublicServer();
    stubNavigator({ userAgent: "Mozilla/5.0 (Linux; Android 15; wv) KAKAOTALK 11.0" });
    openLink();
    await u.click(await screen.findByRole("button", { name: "링크 복사" }));
    expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/register#TOKEN`);
    expect(window.location.hash).toBe("#TOKEN");
    expect(s.calls).toEqual([]);
  });

  it("아이패드 브라우저에서는 쓰지 않고, 홈 화면에 담길 주소에서 토큰을 뺀다", async () => {
    const s = stubPublicServer();
    stubNavigator({ userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Safari/604.1" });
    openLink();
    expect(await screen.findByRole("heading", { name: "홈 화면에 먼저 추가해 주세요" })).toBeInTheDocument();
    expect(window.location.pathname + window.location.hash).toBe("/");
    expect(s.calls).toEqual([]);
  });

  it("휴대폰에서 열면 안내만 띄우고 링크를 쓰지도 지우지도 않는다", async () => {
    const s = stubPublicServer();
    vi.stubGlobal("screen", { width: 390, height: 844 });
    vi.stubGlobal("matchMedia", (q: string) => Object.assign(new EventTarget(), { matches: q === "(pointer: coarse)" }));
    openLink();
    expect(await screen.findByRole("heading", { name: "PC나 태블릿에서 써 주세요" })).toBeInTheDocument();
    expect(s.calls).toEqual([]);
    expect(window.location.hash).toBe("#TOKEN");
  });

  it("토큰이 없거나 메인 PC 안의 주소로 열었으면 앱으로 보낸다", async () => {
    const routes = { "GET /api/me": () => ({ body: me({ device: { id: 1, kind: "main", name: "메인 PC" } }) }) };
    stubPublicServer();
    mockFetch(routes);
    openLink();
    expect(await screen.findByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
    cleanup();
    openLink("");
    expect(await screen.findByRole("navigation", { name: "메뉴" })).toBeInTheDocument();
  });
});

describe("쓰던 PC가 멈추거나 삭제되면", () => {
  const DRAFT = "pos.provision.draft:2:4:2026-12-23";
  async function working() {
    const ok = me({ user: { id: 2, displayName: "이사무", role: "staff", status: "active" }, device: { id: 4, kind: "shared", name: "창구 2번 PC" } });
    let state: unknown = ok;
    const s = stubPublicServer({
      "GET /api/me": () => ({ body: state }),
      "POST /api/pin/lock": () => (back(), { body: { ok: true } }),
      "POST /api/pin/login": () => ({ body: { ok: true, sessionId: 99 } }),
      "GET /api/pin/staff": () => ({ body: { staff: [{ id: 2, name: "이사무", role: "staff", locked: false }] } }),
    });
    await registerPc({ token: "TOKEN" });
    localStorage.setItem(DRAFT, "{}");
    localStorage.setItem("pos.device.other", "그대로");
    const { qc, meClient, desks } = renderApp("/me");
    await screen.findByRole("navigation", { name: "메뉴" });
    const login = () => (state = { ...ok, pin: { ...ok.pin, id: 99 } });
    return { s, qc, meClient, desks, login, back };
    function back() {
      state = { state: "pin_required", user: null, device: { id: 4, kind: "shared", name: "창구 2번 PC" }, pin: null };
    }
  }

  it("중지하면 이름 없이 멈춘 화면이 되고 받아 둔 것과 임시 저장을 지운다. 재연결하면 저절로 직원 고르기로", async () => {
    const { s, qc, meClient, back } = await working();
    s.device = "suspended";
    s.session = false;
    act(() => void window.dispatchEvent(new Event("focus")));
    pass(61_000);
    expect(await screen.findByRole("heading", { name: "책임자가 사용을 멈춘 PC예요" })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/이사무|창구 2번/);
    for (const c of [qc, meClient]) expect(c.getQueryCache().getAll()).toEqual([]);
    expect(localStorage.getItem(DRAFT)).toBeNull();
    expect(localStorage.getItem("pos.device.other")).toBe("그대로");
    pass(31_000);
    await waitFor(() => expect(s.calls.filter((c) => c === "POST /api/device/session").length).toBeGreaterThan(1));
    expect(screen.getByRole("heading", { name: "책임자가 사용을 멈춘 PC예요" })).toBeInTheDocument();

    back();
    s.device = "active";
    pass(31_000);
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
  });

  it("잠가 둔 채 중지되면 치워 둔 화면도 모두 버린다. 재연결하고 같은 직원이 들어와도 오늘에서 시작한다", async () => {
    const u = user();
    const { s, desks, login } = await working();
    await u.click(screen.getByRole("button", { name: "잠금" }));
    await screen.findByRole("heading", { name: "누가 쓰나요?" });
    s.device = "suspended";
    s.session = false;
    pass(61_000);
    expect(await screen.findByRole("heading", { name: "책임자가 사용을 멈춘 PC예요" })).toBeInTheDocument();
    expect(desks[0]!.qc.getQueryCache().getAll()).toEqual([]);
    s.device = "active";
    pass(31_000);
    await u.click(await screen.findByRole("button", { name: /이사무/ }));
    login();
    await u.type(screen.getByLabelText("PIN"), "482913{Enter}");
    expect(await screen.findByRole("heading", { level: 1, name: "오늘" })).toBeInTheDocument();
    expect(desks).toHaveLength(2);
  });

  it("쓰던 채 중지되면 주소에서도 보던 곳을 지우고, 뒤로 가기로도 되살아나지 않는다", async () => {
    const { s } = await working();
    window.history.replaceState({ slot: 0, owner: "2:4.0" }, "", "/customers/12?q=x");
    s.device = "suspended";
    s.session = false;
    pass(61_000);
    await screen.findByRole("heading", { name: "책임자가 사용을 멈춘 PC예요" });
    expect(window.location.pathname + window.location.search).toBe("/");
    window.history.replaceState({ slot: 0 }, "", "/customers/12");
    act(() => void window.dispatchEvent(new PopStateEvent("popstate")));
    expect(window.location.pathname).toBe("/");
  });

  it("삭제하면 등록 안 된 화면이 된다", async () => {
    const { s } = await working();
    s.device = "none";
    s.session = false;
    pass(61_000);
    expect(await screen.findByRole("heading", { name: "이 PC를 먼저 등록해 주세요" })).toBeInTheDocument();
    expect(localStorage.getItem(DRAFT)).toBeNull();
    expect(s.store.has("key")).toBe(false);
  });

  it("다른 탭이 먼저 알았으면 이 탭도 바로 확인하고, 다른 탭이 다시 이어졌으면 함께 풀린다", async () => {
    const { s, back } = await working();
    s.device = "suspended";
    s.session = false;
    fireEvent(window, new StorageEvent("storage", { key: "pos.device.session", newValue: null }));
    expect(await screen.findByRole("heading", { name: "책임자가 사용을 멈춘 PC예요" })).toBeInTheDocument();
    back();
    s.device = "active";
    s.session = true;
    fireEvent(window, new StorageEvent("storage", { key: "pos.device.session", newValue: String(Date.now()) }));
    expect(await screen.findByRole("heading", { name: "누가 쓰나요?" })).toBeInTheDocument();
  });
});

describe("업데이트한 뒤에도 열려 있던 등록·중지 화면", () => {
  const NEW = ["/assets/index-new.js"];
  beforeEach(() => {
    vi.mocked(reloadPage).mockClear();
    sessionStorage.clear();
  });

  it("모든 PC를 새로 고치기로 했으면 스스로 새로 고치되, 적던 번호가 있으면 기다리고 한 번만 한다", async () => {
    const u = user();
    const s = stubPublicServer();
    renderApp();
    const code = await screen.findByLabelText("등록 번호");
    await u.type(code, "48");
    s.web = NEW;
    const asked = s.calls.length;
    pass(61_000);
    await waitFor(() => expect(s.calls.length).toBeGreaterThan(asked));
    await act(async () => {});
    expect(reloadPage).not.toHaveBeenCalled();
    await u.clear(code);
    await waitFor(() => expect(reloadPage).toHaveBeenCalledTimes(1));
    // 새로 고쳤는데도 옛 화면이면 되풀이하지 않는다.
    cleanup();
    renderApp();
    await screen.findByLabelText("등록 번호");
    pass(61_000);
    await act(async () => {});
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it("그러기로 하지 않았으면 그대로 둔다", async () => {
    const s = stubPublicServer();
    renderApp();
    await screen.findByLabelText("등록 번호");
    const asked = s.calls.length;
    pass(61_000);
    await waitFor(() => expect(s.calls.length).toBeGreaterThan(asked));
    await act(async () => {});
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it("중지된 PC의 화면도 새로 고친다", async () => {
    const s = stubPublicServer();
    await registerPc({ token: "TOKEN" });
    s.device = "suspended";
    s.session = false;
    renderApp();
    await screen.findByRole("heading", { name: "책임자가 사용을 멈춘 PC예요" });
    expect(reloadPage).not.toHaveBeenCalled();
    s.web = NEW;
    pass(31_000);
    await waitFor(() => expect(reloadPage).toHaveBeenCalledTimes(1));
  });
});

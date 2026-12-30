import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { meKey } from "../api/me";
import { reloadPage } from "../lib/reloadPage";
import { enterAs, lockNow, office } from "../test/office";
import { renderApp } from "../test/render";
import { resetPinLocal } from "./pinLocal";

// 업데이트한 뒤에도 열려 있던 옛 화면. 모두 지어낸 가짜 데이터.
vi.mock("../lib/reloadPage", () => ({ reloadPage: vi.fn() }));
const A = ["/assets/index-a.js", "/assets/index-a.css"];
const B = ["/assets/index-b.js", "/assets/index-a.css"];
beforeEach(() => {
  vi.mocked(reloadPage).mockClear();
  // 앞 시험에서 새로 고쳐 본 것을 잊는다(새 탭).
  sessionStorage.clear();
  // 이 창은 A로 열렸다.
  for (const href of A) {
    const el = document.createElement("link");
    el.setAttribute("href", href);
    el.dataset.build = "";
    document.head.append(el);
  }
});
afterEach(() => {
  resetPinLocal();
  document.head.querySelectorAll("[data-build]").forEach((e) => e.remove());
  vi.unstubAllGlobals();
});

/** 서버가 내보내는 화면의 빌드 파일을 함께 주는 가짜 사무실. */
function withBuild(start: number | null, routes: Parameters<typeof office>[0] = {}) {
  const web = { build: A };
  const o = office(routes, start);
  const real = o.pc;
  const get = globalThis.fetch;
  vi.stubGlobal("fetch", (async (url: string, init?: RequestInit) => {
    if (url === "/api/me") return new Response(JSON.stringify({ ...real.me, web: web.build }), { status: 200, headers: { "content-type": "application/json" } });
    return get(url, init);
  }) as typeof fetch);
  return web;
}
const renew = () => screen.queryByRole("button", { name: /새 버전/ });

describe("업데이트한 뒤에도 열려 있던 화면", () => {
  it("쓰는 중에는 스스로 새로 고치지 않고 옆 줄에 단추를 둔다", async () => {
    const u = userEvent.setup();
    const web = withBuild(2);
    const { meClient } = renderApp("/");
    await screen.findByRole("navigation", { name: "메뉴" });
    await meClient.invalidateQueries({ queryKey: meKey, exact: true });
    expect(renew()).toBeNull();
    web.build = B;
    await meClient.invalidateQueries({ queryKey: meKey, exact: true });
    await waitFor(() => expect(renew()).not.toBeNull());
    expect(reloadPage).not.toHaveBeenCalled();
    await u.click(renew()!);
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it("첫 답을 받기 전에 이미 업데이트됐어도 알아챈다", async () => {
    withBuild(2).build = B;
    renderApp("/");
    await screen.findByRole("navigation", { name: "메뉴" });
    await waitFor(() => expect(renew()).not.toBeNull());
  });

  it("직원 고르기에서는 적던 PIN이 없을 때 스스로 새로 고친다", async () => {
    const u = userEvent.setup();
    const web = withBuild(null);
    const { meClient } = renderApp("/");
    await u.click(await screen.findByRole("button", { name: /이사무/ }));
    await u.type(screen.getByLabelText("PIN"), "48");
    web.build = B;
    await meClient.invalidateQueries({ queryKey: meKey, exact: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(reloadPage).not.toHaveBeenCalled();
    await u.clear(screen.getByLabelText("PIN"));
    await waitFor(() => expect(reloadPage).toHaveBeenCalled());
  });

  it("PIN이 틀렸다는 말이 떠 있는 동안에는 새로 고치지 않는다", async () => {
    const u = userEvent.setup();
    const web = withBuild(null, { "POST /api/pin/login": () => ({ status: 401, body: { error: "WRONG_PIN", message: "x", details: { remaining: 4 } } }) });
    const { meClient } = renderApp("/");
    await u.click(await screen.findByRole("button", { name: /이사무/ }));
    await u.type(screen.getByLabelText("PIN"), "000000{Enter}");
    const wrong = await screen.findByText(/PIN이 맞지 않아요/);
    expect(screen.getByLabelText("PIN")).toHaveValue("");
    web.build = B;
    await meClient.invalidateQueries({ queryKey: meKey, exact: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(wrong).toBeInTheDocument();
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it("잠근 직원의 적던 것이 치워져 있으면 버리지 않고, 돌아온 직원에게 단추를 보인다", async () => {
    const u = userEvent.setup();
    const web = withBuild(2);
    const { meClient } = renderApp("/");
    await screen.findByRole("navigation", { name: "메뉴" });
    await lockNow(u);
    web.build = B;
    await meClient.invalidateQueries({ queryKey: meKey, exact: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(reloadPage).not.toHaveBeenCalled();
    await enterAs(u, "이사무");
    await waitFor(() => expect(renew()).not.toBeNull());
  });
});

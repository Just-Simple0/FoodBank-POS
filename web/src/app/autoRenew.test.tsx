import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdateInfo } from "../api/admin";
import { meKey, type Updated } from "../api/me";
import { currentTurn } from "../api/turn";
import { toastError } from "../components/toast";
import { reloadPage } from "../lib/reloadPage";
import { enterAs, lockNow, office } from "../test/office";
import { renderApp } from "../test/render";
import { markUpdateStarted } from "./autoRenew";

// 업데이트가 끝난 뒤 옛 화면이 스스로 새로 고치기. 모두 지어낸 가짜 데이터.
vi.mock("../lib/reloadPage", () => ({ reloadPage: vi.fn() }));
const OLD = ["/assets/index-a.js"];
const NEW = ["/assets/index-b.js"];
beforeEach(() => {
  vi.mocked(reloadPage).mockClear();
  sessionStorage.clear();
  markUpdateStarted(null);
  const el = document.createElement("link");
  el.setAttribute("href", OLD[0]!);
  el.dataset.build = "";
  document.head.append(el);
});
afterEach(() => {
  document.head.querySelectorAll("[data-build]").forEach((e) => e.remove());
  vi.unstubAllGlobals();
});

/** 스스로 새로 고칠 때를 넘겨 기다린다(손을 뗀 뒤 2초 + 보는 간격). */
const longEnough = () => act(() => new Promise((r) => setTimeout(r, 3_300)));
const renewed = () => waitFor(() => expect(reloadPage).toHaveBeenCalledTimes(1));
/** 떠 있는 오류 알림을 읽고 닫는다. */
const closeError = async (u: ReturnType<typeof userEvent.setup>) => u.click((await waitFor(() => document.querySelector("[data-sonner-toast] [data-close-button]") ?? Promise.reject(new Error("알림이 없어요"))))!);
const button = () => screen.queryByRole("button", { name: /새 버전/ });

/** 열려 있던 사무실 화면. finish로 업데이트가 끝나 새 화면을 내보내기 시작한다. */
function site(start: number | null, routes: Parameters<typeof office>[0] = {}) {
  const server: { web: string[]; updated?: Updated | undefined; screens: string[] } = { web: OLD, screens: [] };
  const o = office(
    {
      "GET /api/me": (init) => {
        server.screens.push(new Headers(init?.headers).get("X-Pos-Screen") ?? "");
        return { body: { ...o.pc.me, web: server.web, updated: server.updated } };
      },
      ...routes,
    },
    start,
  );
  const open = (path = "/") => {
    const app = renderApp(path);
    const finish = async (updated?: Updated) => {
      server.web = NEW;
      server.updated = updated;
      await act(() => app.meClient.invalidateQueries({ queryKey: meKey, exact: true }));
    };
    return { ...app, finish };
  };
  return { ...o, server, open };
}
const menu = () => screen.findByRole("navigation", { name: "메뉴" });
const ALL: Updated = { to: "1.0.1", reload: true };

describe("다른 PC의 화면", () => {
  it("켰으면 쉬고 있는 화면이 저절로 한 번 새로 고치고, 또 옛 화면이 열리면 단추만 남긴다", async () => {
    const s = site(2);
    const first = s.open();
    await menu();
    await first.finish(ALL);
    await renewed();
    // 새 파일을 받지 못해 옛 화면이 다시 열렸다.
    first.unmount();
    s.open();
    await waitFor(() => expect(button()).not.toBeNull());
    await longEnough();
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it("껐으면 단추만 보이고 저절로 바뀌지 않는다", async () => {
    const { finish } = site(2).open();
    await menu();
    await finish({ to: "1.0.1", reload: false });
    await waitFor(() => expect(button()).not.toBeNull());
    await longEnough();
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it("업데이트가 끝나지 않았거나 되돌려졌으면 새로 고치지 않는다", async () => {
    const { finish } = site(2).open();
    await menu();
    await finish(undefined);
    await longEnough();
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it("보내는 중인 것, 열린 창, 적는 중인 칸, 읽지 않은 오류가 있으면 기다린다", async () => {
    const u = userEvent.setup();
    let answer = () => {};
    const s = site(2, {
      "PUT /api/me/today": () => new Promise((r) => (answer = () => r({ body: { settings: { order: [], extras: [] } } }))),
    });
    const { finish } = s.open("/me");
    await menu();
    // 전체 찾기 창을 열어 둔 채 끝났다.
    await u.click(screen.getByRole("button", { name: /찾기/ }));
    await finish(ALL);
    await longEnough();
    expect(reloadPage).not.toHaveBeenCalled();
    await u.keyboard("{Escape}");
    // 넣다 만 PIN.
    await u.type(screen.getByLabelText("지금 PIN"), "12");
    act(() => (document.activeElement as HTMLElement).blur());
    await longEnough();
    expect(reloadPage).not.toHaveBeenCalled();
    await u.clear(screen.getByLabelText("지금 PIN"));
    // 읽지 않은 오류.
    act(() => toastError(null, "예시 오류예요."));
    await longEnough();
    expect(reloadPage).not.toHaveBeenCalled();
    await closeError(u);
    // 보내는 중.
    const { api } = await import("../api/client");
    const sent = api.put("/api/me/today", {});
    await longEnough();
    expect(reloadPage).not.toHaveBeenCalled();
    await act(async () => {
      answer();
      await sent;
    });
    await renewed();
  }, 40_000);

  it("서버에 닿지 않는 동안에는 새로 고치지 않고, 다시 닿으면 새로 고친다", async () => {
    const u = userEvent.setup();
    let down = false;
    const s = site(2, {
      "GET /api/me": () => {
        if (down) throw new TypeError("network");
        return { body: { ...s.pc.me, web: s.server.web, updated: s.server.updated } };
      },
    });
    const { finish, meClient } = s.open();
    await menu();
    await u.click(screen.getByRole("button", { name: /찾기/ }));
    await finish(ALL);
    // 기다리는 사이 메인 PC가 꺼졌다. 지금 새로 고치면 브라우저의 오류 화면만 남는다.
    down = true;
    act(() => void meClient.invalidateQueries({ queryKey: meKey, exact: true }));
    await waitFor(() => expect(meClient.getQueryState(meKey)?.status).toBe("error"), { timeout: 8_000 });
    await u.keyboard("{Escape}");
    await longEnough();
    expect(reloadPage).not.toHaveBeenCalled();
    await lockNow(u);
    await longEnough();
    expect(reloadPage).not.toHaveBeenCalled();
    down = false;
    await act(() => meClient.invalidateQueries({ queryKey: meKey, exact: true }));
    await renewed();
  }, 30_000);

  it("창구에서 아직 보내지 못했거나 기록됐는지 모르는 것이 있으면 기다린다", async () => {
    const { finish } = site(2).open();
    await menu();
    let unsent = true;
    currentTurn()!.add({ pause() {}, resume() {}, done: () => Promise.resolve(), unsent: () => unsent });
    await finish(ALL);
    await longEnough();
    expect(reloadPage).not.toHaveBeenCalled();
    unsent = false;
    await renewed();
  });

  it("적다 만 것이 있으면 저장할 때까지 기다린다. 업데이트하는 동안 저장이 실패해도 적던 것은 남는다", async () => {
    const u = userEvent.setup();
    const row = { id: 7, name: "김하늘", birth: "1948-03-12", gender: "여", region1: "가나동", address: "", phonePrimary: "01000000001", phoneSecondary: null, note: "휠체어", lastVisit: null };
    let down = true;
    let saves = 0;
    const s = site(2, {
      "GET /api/customers": () => ({ body: { customers: [row], total: 1, page: 1, pageSize: 50 } }),
      "GET /api/customers/7": () => ({ body: { customer: { ...row, status: "지원", userType: "", category: "", version: "v1" } } }),
      "PATCH /api/customers/7": () => {
        if (down) throw new TypeError("network");
        saves++;
        return { body: { customer: { id: 7 } } };
      },
    });
    const { finish } = s.open("/customers/7");
    const p = await screen.findByRole("complementary", { name: "고객 정보" });
    const note = await within(p).findByLabelText("비고");
    await u.type(note, " 추가");
    // 책임자가 업데이트하기 전에 볼 수 있게, 있다는 것만 바로 알린다.
    await waitFor(() => expect(s.server.screens.at(-1)).toMatch(/^[0-9a-f]{16};1$/));
    expect(JSON.stringify(s.server.screens)).not.toContain("추가");
    // 서버가 멈춘 동안 저장했다.
    await u.click(within(p).getByRole("button", { name: "저장" }));
    expect((await screen.findAllByText(/서버에 연결하지 못했어요/)).length).toBeGreaterThan(0);
    expect(note).toHaveValue("휠체어 추가");
    down = false;
    await finish(ALL);
    await closeError(u);
    await longEnough();
    expect(reloadPage).not.toHaveBeenCalled();
    await u.click(within(p).getByRole("button", { name: "저장" }));
    await renewed();
    expect(saves).toBe(1);
    await waitFor(() => expect(s.server.screens.at(-1)).toMatch(/;0$/));
  }, 30_000);
});

describe("업데이트를 누른 화면", () => {
  const info = (over: Partial<UpdateInfo>): UpdateInfo => ({ current: "1.0.0", latest: "1.0.1", newer: true, checkedAt: null, checkError: null, mode: "screen", run: null, running: false, ...over });
  const run = { from: "1.0.0", to: "1.0.1", startedAt: "2026-12-23T02:00:00.000Z" };

  /** 관리 → 알림에서 업데이트를 누르고, 끝난 뒤의 답을 정한다. */
  async function press(end: Partial<UpdateInfo>, updated: Updated | undefined) {
    const u = userEvent.setup();
    let now = info({});
    const s = site(3, {
      "GET /api/admin/update": () => ({ body: now }),
      "GET /api/admin/update/before*": () => ({ body: { pcs: [], waiting: 0 } }),
      "POST /api/admin/update": () => ({ status: 202, body: (now = info({ running: true, run: { ...run, state: "queued" } })) }),
    });
    const app = s.open("/admin/alerts");
    await u.click(await screen.findByRole("button", { name: "1.0.1로 업데이트" }));
    await u.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "업데이트 시작" }));
    await screen.findByText(/업데이트하는 중이에요/);
    now = info(end);
    s.server.web = NEW;
    s.server.updated = updated;
    if (!updated) s.server.web = OLD;
    await act(() => app.qc.invalidateQueries({ queryKey: ["admin", "update"] }));
    return s;
  }

  it("모든 PC를 껐어도 끝나면 바로 새 화면으로 바뀐다", async () => {
    await press({ current: "1.0.1", newer: false, run: { ...run, state: "done", ok: true, finishedAt: "2026-12-23T02:05:00.000Z" } }, { to: "1.0.1", reload: false });
    await renewed();
  });

  it("실패해 되돌렸으면 새로 고치지 않고 결과를 보인다", async () => {
    await press({ run: { ...run, state: "done", ok: false, message: "새 버전이 켜지지 않았어요.", finishedAt: "2026-12-23T02:05:00.000Z" } }, undefined);
    expect(await screen.findByText(/업데이트를 하지 못했어요: 새 버전이 켜지지 않았어요/)).toBeInTheDocument();
    await longEnough();
    expect(reloadPage).not.toHaveBeenCalled();
  });
});

describe("잠긴 화면", () => {
  it("켰으면 치워 둔 화면이 있어도 잃을 것이 없을 때 새로 고친다", async () => {
    const u = userEvent.setup();
    const { finish } = site(2).open();
    await menu();
    await lockNow(u);
    await finish(ALL);
    await renewed();
  });

  it("치워 둔 화면에 적다 만 것이나 읽지 않은 오류가 있으면 돌아올 때까지 둔다", async () => {
    const u = userEvent.setup();
    const s = site(2);
    const { finish } = s.open();
    await menu();
    act(() => toastError(null, "예시 오류예요."));
    await lockNow(u);
    await finish(ALL);
    await longEnough();
    expect(reloadPage).not.toHaveBeenCalled();
    await enterAs(u, "이사무");
    await waitFor(() => expect(button()).not.toBeNull());
    expect(screen.getAllByText("예시 오류예요.").length).toBeGreaterThan(0);
  });
});

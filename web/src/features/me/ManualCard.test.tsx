import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { office } from "../../test/office";
import { renderApp } from "../../test/render";
import * as saving from "../../lib/saveBlob";

// 앱 안에서 받는 설명서(#100).
const card = async () => within(await screen.findByRole("region", { name: "설명서" }));
/** 새 탭. */
function newTab() {
  const tab = { closed: false, opener: window as unknown, document: document.implementation.createHTMLDocument(), location: { replace: vi.fn() }, close: vi.fn() };
  const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
  return { tab, open };
}
const url = (book: string) => () => ({ body: { url: `/api/manuals/${book}.pdf` } });
afterEach(() => void vi.restoreAllMocks());

describe("설명서", () => {
  it("담당자에게는 담당자용만, 책임자에게는 둘 다 보인다", async () => {
    office({}, 2);
    const { unmount } = renderApp("/me");
    expect((await card()).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["담당자용열기내려받기"]);
    unmount();
    office({}, 3);
    renderApp("/me");
    expect((await card()).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["책임자용열기내려받기", "담당자용열기내려받기"]);
  });

  it("열기: 누른 순간 새 탭을 열어 두고, 서버에 물어 기기 세션을 살린 뒤 그 탭을 보낸다", async () => {
    const u = userEvent.setup();
    const { tab, open } = newTab();
    let answer = () => {};
    const asked = new Promise<void>((r) => (answer = r));
    office({ "GET /api/manuals/staff": async () => (await asked, url("staff")()) }, 2);
    renderApp("/me");
    const b = (await card()).getByRole("button", { name: "담당자용 설명서 새 탭에서 열기" });
    await u.click(b);
    expect(open).toHaveBeenCalledWith("", "_blank");
    expect(tab.document.body.textContent).toBe("설명서를 여는 중이에요.");
    expect(tab.location.replace).not.toHaveBeenCalled();
    // 기다리는 동안 또 눌러도 탭이 더 열리지 않는다.
    await u.click(b);
    expect(open).toHaveBeenCalledTimes(1);
    answer();
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith("/api/manuals/staff.pdf"));
    expect(tab.opener).toBeNull();
    expect(tab.close).not.toHaveBeenCalled();
  });

  it("열기: 파일이 없으면 빈 탭을 닫고 까닭을 보인다", async () => {
    const u = userEvent.setup();
    const { tab } = newTab();
    office({ "GET /api/manuals/staff": () => ({ status: 404, body: { error: "MANUAL_MISSING", message: "설명서 파일이 없어요." } }) }, 2);
    renderApp("/me");
    await u.click((await card()).getByRole("button", { name: /열기/ }));
    expect(await screen.findByText("설명서 파일이 없어요.")).toBeInTheDocument();
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.replace).not.toHaveBeenCalled();
  });

  it("열기: 브라우저가 새 탭을 막으면 어떻게 할지 알린다", async () => {
    const u = userEvent.setup();
    vi.spyOn(window, "open").mockReturnValue(null);
    const { count } = office({}, 2);
    renderApp("/me");
    await u.click((await card()).getByRole("button", { name: /열기/ }));
    expect(await screen.findByText(/새 탭을 막았어요/)).toBeInTheDocument();
    expect(count("GET /api/manuals/staff")).toBe(0);
  });

  it("내려받기: 서버가 정한 한글 이름으로 받는다", async () => {
    const u = userEvent.setup();
    const save = vi.spyOn(saving, "saveBlob").mockImplementation(() => undefined);
    office({}, 3);
    const plain = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === "/api/manuals/manager.pdf"
        ? Promise.resolve(new Response("%PDF-", { headers: { "Content-Disposition": `inline; filename="a.pdf"; filename*=UTF-8''${encodeURIComponent("FoodBank POS 설명서 책임자용 1.0.1.pdf")}` } }))
        : plain(input, init),
    );
    renderApp("/me");
    await u.click((await card()).getByRole("button", { name: "책임자용 설명서 내려받기" }));
    expect(await screen.findByText("책임자용 설명서를 내려받았어요.")).toBeInTheDocument();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ size: 5 }), "FoodBank POS 설명서 책임자용 1.0.1.pdf");
  });
});

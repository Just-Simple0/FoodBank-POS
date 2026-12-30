import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Me } from "../../api/me";
import { enterAs, office } from "../../test/office";
import { renderApp } from "../../test/render";

// 업데이트한 뒤의 「바뀐 점」. 모두 지어낸 가짜 글.
const V101 = { version: "1.0.1", everyone: ["같은 바코드를 다시 찍으면 새로 찾아요.", "<b>굵은 글</b> [링크](https://example.com)"], managers: ["책임자만 볼 글이에요."] };
const V100 = { version: "1.0.0", everyone: ["첫 정식 버전이에요."], managers: [] as string[] };

/** 업데이트한 뒤의 사무실. 서버처럼 담당자에게는 책임자용 글을 주지 않는다. */
function updated(start: number | null) {
  const seen: string[] = [];
  const o = office(
    {
      "GET /api/me": () => ({ body: { ...o.pc.me, news: o.pc.me.state === "ok" && seen.length === 0 } as Me }),
      "GET /api/me/changes": () => {
        const manager = o.pc.me.user?.role === "manager";
        const of = ({ managers, ...v }: typeof V101, isNew: boolean) => ({ ...v, ...(manager && { managers }), isNew });
        return { body: { current: "1.0.1", versions: [of(V101, seen.length === 0), of(V100, false)] } };
      },
      "POST /api/me/changes/seen": (init) => {
        seen.push(JSON.parse(String(init?.body)).version as string);
        return { body: { ok: true } };
      },
    },
    start,
  );
  return { ...o, seen };
}
const row = () => screen.queryByRole("button", { name: "바뀐 점" });
const dialog = () => screen.queryByRole("dialog", { name: "바뀐 점" });

describe("업데이트한 뒤의 바뀐 점", () => {
  it("들어와서 오늘이 열리면 한 번 보이고, 닫으면 본 것으로 적고 다시 뜨지 않는다", async () => {
    const u = userEvent.setup();
    const { seen, count } = updated(null);
    renderApp("/");
    await enterAs(u, "이사무");
    const d = await screen.findByRole("dialog", { name: "바뀐 점" });
    expect(within(d).getByText("1.0.1")).toBeInTheDocument();
    // 이미 본 앞 버전은 나오지 않는다.
    expect(within(d).queryByText("1.0.0")).toBeNull();
    // 바코드의 Enter가 들어와도 닫히지 않는다.
    await u.keyboard("{Enter}");
    expect(dialog()).not.toBeNull();
    await u.keyboard("{Escape}");
    await waitFor(() => expect(dialog()).toBeNull());
    await waitFor(() => expect(seen).toEqual(["1.0.1"]));
    expect(row()).toBeNull();
    expect(count("GET /api/me/changes")).toBe(1);
  });

  it("받은 글의 HTML과 링크는 글자로만 보인다", async () => {
    updated(2);
    renderApp("/");
    const d = await screen.findByRole("dialog", { name: "바뀐 점" });
    expect(within(d).getByText("<b>굵은 글</b> [링크](https://example.com)")).toBeInTheDocument();
    expect(within(d).queryByRole("link")).toBeNull();
    expect(d.querySelector("b")).toBeNull();
  });

  it("담당자에게는 책임자용 글이 보이지 않고, 책임자에게는 나눠 보인다", async () => {
    updated(2);
    const { unmount } = renderApp("/");
    expect(within(await screen.findByRole("dialog", { name: "바뀐 점" })).queryByText(/책임자/)).toBeNull();
    unmount();
    updated(3);
    renderApp("/");
    const d = await screen.findByRole("dialog", { name: "바뀐 점" });
    expect(within(d).getByRole("heading", { name: "책임자에게만" })).toBeInTheDocument();
    expect(within(d).getByText("책임자만 볼 글이에요.")).toBeInTheDocument();
  });

  it("창구 같은 다른 화면이 열렸으면 막지 않고 옆 줄에 두고, 눌러서 본 뒤 닫으면 사라진다", async () => {
    const u = userEvent.setup();
    const { seen, count } = updated(2);
    renderApp("/me");
    await waitFor(() => expect(row()).not.toBeNull());
    expect(dialog()).toBeNull();
    expect(count("GET /api/me/changes")).toBe(0);
    await u.click(row()!);
    const d = await screen.findByRole("dialog", { name: "바뀐 점" });
    await u.click(within(d).getAllByRole("button", { name: /닫기/ })[0]!);
    await waitFor(() => expect(seen).toEqual(["1.0.1"]));
    await waitFor(() => expect(row()).toBeNull());
  });

  it("바뀐 점이 없으면(새로 설치, 이미 봄) 아무것도 묻지도 보이지도 않는다", async () => {
    const { count } = office({}, 2);
    renderApp("/");
    await screen.findByRole("navigation", { name: "메뉴" });
    expect(row()).toBeNull();
    expect(count("GET /api/me/changes")).toBe(0);
  });

  it("내 정보에서 지난 버전까지 모두 다시 본다", async () => {
    const u = userEvent.setup();
    const { seen } = updated(2);
    renderApp("/me");
    await u.click(await screen.findByRole("button", { name: "바뀐 점 보기" }));
    const d = await screen.findByRole("dialog", { name: "바뀐 점" });
    expect(within(d).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["1.0.1", "1.0.0"]);
    await u.keyboard("{Escape}");
    await waitFor(() => expect(seen).toEqual(["1.0.1"]));
  });
});

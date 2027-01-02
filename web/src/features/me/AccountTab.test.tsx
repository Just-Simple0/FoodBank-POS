import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Me } from "../../api/me";
import { resetPinLocal } from "../../app/pinLocal";
import { mockFetch } from "../../test/fetchMock";
import { me, thisPc } from "../../test/fixtures";
import { renderApp } from "../../test/render";

// 모두 지어낸 가짜 데이터.
afterEach(() => {
  resetPinLocal();
  vi.unstubAllGlobals();
});

const staffUser = { id: 2, displayName: "이사무", role: "staff", status: "active" } as const;

function open(who: Me, extra: Parameters<typeof mockFetch>[0] = {}) {
  const m = mockFetch({ "GET /api/me": () => ({ body: who }), ...extra });
  renderApp("/me");
  return m;
}
const region = (name: string) => screen.findByRole("region", { name });

describe("계정", () => {
  it("담당자는 탭 둘. 이름, 역할, 지금 PC와 종류, 잠기는 시간을 보이고 PIN을 바꿀 수 있다", async () => {
    const { calls } = open(me({ user: staffUser, device: thisPc({ name: "창구 2번 PC" }) }));
    expect((await screen.findAllByRole("tab")).map((t) => t.textContent)).toEqual(["내 요청", "계정"]);
    const account = await region("계정");
    expect(account).toHaveTextContent("이름이사무역할담당자지금 PC창구 2번 PC여러 직원이 쓰는 PC잠금손대지 않으면 10분 뒤 저절로 잠겨요");
    expect(await region("PIN")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Tailscale|내 기기|공용/);
    expect(calls.some((c) => c.url.startsWith("/api/me/devices"))).toBe(false);
  });

  it("이름을 바꾸지 않은 메인 PC면 종류를 한 번 더 적지 않는다", async () => {
    open(me({ device: thisPc({ kind: "main", name: "메인 PC" }) }));
    expect(await region("계정")).toHaveTextContent("지금 PC메인 PC잠금");
  });
});

describe("이 PC: 막혔을 때 알림음(#40)", () => {
  it("처음엔 켜져 있고, 끄면 이 브라우저에만 저장하며 서버에 보내지 않는다. 다시 열어도 꺼져 있다", async () => {
    const u = userEvent.setup();
    const { calls } = open(me());
    const sw = await screen.findByRole("switch", { name: "막혔을 때 알림음" });
    expect(sw).toBeChecked();
    await u.click(sw);
    expect(sw).not.toBeChecked();
    expect(await screen.findByText("이 PC에서 알림음을 껐어요.")).toBeInTheDocument();
    expect(localStorage.getItem("fbpos.alertSound")).toBe("off");
    expect(calls.every((c) => (c.init?.method ?? "GET") === "GET")).toBe(true);

    cleanup();
    open(me());
    const again = await screen.findByRole("switch", { name: "막혔을 때 알림음" });
    expect(again).not.toBeChecked();
    again.focus();
    await u.keyboard(" ");
    expect(again).toBeChecked();
    expect(await screen.findByText("이 PC에서 알림음을 켰어요.")).toBeInTheDocument();
  });

  it("스위치를 잇달아 바꿔도 알림은 지금 것 한 장이다", async () => {
    const u = userEvent.setup();
    open(me());
    const sw = await screen.findByRole("switch", { name: "막혔을 때 알림음" });
    for (let i = 0; i < 3; i++) await u.click(sw);
    expect(await screen.findByText("이 PC에서 알림음을 껐어요.")).toBeInTheDocument();
    expect(screen.queryByText("이 PC에서 알림음을 켰어요.")).not.toBeInTheDocument();
    await u.click(sw);
  });

  it("소리를 못 내는 브라우저에서 들어 보기를 눌러도 아무 일 없이 넘어간다", async () => {
    const u = userEvent.setup();
    open(me());
    await u.click(await screen.findByRole("button", { name: "들어 보기" }));
    const pc = screen.getByRole("region", { name: "이 PC" });
    expect(within(pc).getByText("이 PC에서만 바뀌어요.")).toBeInTheDocument();
    expect(pc).not.toHaveTextContent("다른 PC는 그대로예요");
  });
});

describe("이 PC: 글자 크기(#41)", () => {
  it("크게를 고르면 바로 커지고 이 브라우저에만 저장한다. 다시 열어도 크게이고, 보통으로 돌릴 수 있다", async () => {
    const u = userEvent.setup();
    const { calls } = open(me());
    const group = await screen.findByRole("radiogroup", { name: "글자 크기" });
    expect(within(group).getByRole("radio", { name: "보통" })).toBeChecked();
    expect(screen.getByText("크게는 모든 화면을 12.5% 키워요")).toBeInTheDocument();
    await u.click(within(group).getByRole("radio", { name: "크게" }));
    expect(document.documentElement.style.fontSize).toBe("112.5%");
    expect(await screen.findByText("이 PC에서 글자를 크게 했어요.")).toBeInTheDocument();
    expect(localStorage.getItem("fbpos.textSize")).toBe("large");
    expect(calls.every((c) => (c.init?.method ?? "GET") === "GET")).toBe(true);

    cleanup();
    open(me());
    const again = await screen.findByRole("radio", { name: "크게" });
    expect(again).toBeChecked();
    again.focus();
    await u.keyboard("{ArrowLeft}");
    expect(screen.getByRole("radio", { name: "보통" })).toBeChecked();
    expect(document.documentElement.style.fontSize).toBe("");
    expect(await screen.findByText("이 PC에서 글자를 보통으로 했어요.")).toBeInTheDocument();
    expect(localStorage.getItem("fbpos.textSize")).toBeNull();
  });
});

describe("PIN 바꾸기", () => {
  const fill = async (u: ReturnType<typeof userEvent.setup>, current: string, next: string, again: string) => {
    for (const [label, v] of [["지금 PIN", current], ["새 PIN", next], ["새 PIN 한 번 더", again]] as const) {
      const el = await screen.findByLabelText(label);
      await u.clear(el);
      if (v) await u.type(el, v);
    }
  };

  it("틀린 칸 아래에 알리고 첫 틀린 칸으로 커서를 옮기며, 바꾸면 칸이 빈다", async () => {
    const u = userEvent.setup();
    let answer: { status?: number; body: unknown } = { status: 401, body: { error: "WRONG_PIN", message: "x", details: { remaining: 4 } } };
    const { calls } = open(me({ user: staffUser }), { "POST /api/me/pin": () => answer });
    await fill(u, "", "123456", "");
    await u.keyboard("{Enter}");
    expect(screen.getByText("지금 PIN을 넣으세요.")).toBeInTheDocument();
    expect(screen.getByText("123456처럼 이어지는 숫자는 쓸 수 없어요.")).toBeInTheDocument();
    expect(screen.getByLabelText("지금 PIN")).toHaveFocus();
    expect(calls.some((c) => c.url === "/api/me/pin")).toBe(false);

    await fill(u, "333333", "482913", "482913");
    await u.keyboard("{Enter}");
    expect(await screen.findByText("PIN이 맞지 않아요. 4번 더 틀리면 잠겨요.")).toBeInTheDocument();
    expect(screen.getByLabelText("지금 PIN")).toHaveFocus();

    answer = { status: 500, body: { error: "INTERNAL", message: "x" } };
    await fill(u, "222222", "482913", "482913");
    await u.keyboard("{Enter}");
    expect(await screen.findByText("PIN을 바꾸지 못했어요. 잠시 뒤 다시 눌러 주세요.")).toBeInTheDocument();
    expect(screen.getByLabelText("새 PIN")).toHaveValue("482913");

    answer = { body: { ok: true } };
    await u.keyboard("{Enter}");
    expect(await screen.findByText("PIN을 바꿨어요.")).toBeInTheDocument();
    expect(screen.getByLabelText("지금 PIN")).toHaveValue("");
    expect(screen.getByLabelText("새 PIN 한 번 더")).toHaveValue("");
  });
});

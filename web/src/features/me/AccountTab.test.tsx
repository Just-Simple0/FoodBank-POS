import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Me } from "../../api/me";
import { resetPinLocal } from "../../app/pinLocal";
import { mockFetch } from "../../test/fetchMock";
import { device, me } from "../../test/fixtures";
import { renderApp } from "../../test/render";

// 모두 지어낸 가짜 데이터.
afterEach(() => {
  resetPinLocal();
  vi.unstubAllGlobals();
});

const staffUser = { id: 2, login: "lee.staff@example.com", displayName: "이사무", role: "staff", status: "active", mainPcOnly: false, pinSet: true } as const;

function open(who: Me, extra: Parameters<typeof mockFetch>[0] = {}) {
  const m = mockFetch({ "GET /api/me": () => ({ body: who }), "GET /api/me/devices": () => ({ body: { devices: [] } }), ...extra });
  renderApp("/me");
  return m;
}
const region = (name: string) => screen.findByRole("region", { name });

describe("계정·기기", () => {
  it("담당자는 탭 둘, 왼쪽에 계정과 PIN, 오른쪽에 내 기기", async () => {
    open(me({ user: staffUser }), {
      "GET /api/me/devices": () => ({
        body: {
          devices: [
            device({ id: 1, name: "lee-laptop", current: true }),
            device({ id: 2, name: "lee-phone", status: "pending" }),
            device({ id: 3, name: "old-tablet", status: "revoked", blocked: true }),
          ],
        },
      }),
    });
    expect((await screen.findAllByRole("tab")).map((t) => t.textContent)).toEqual(["내 요청", "계정·기기"]);
    const account = await region("계정");
    expect(account).toHaveTextContent("lee.staff@example.com");
    expect(account).toHaveTextContent("담당자");
    expect(account).not.toHaveTextContent("잠금");
    const table = await screen.findByRole("table", { name: "내 기기 목록" });
    expect(await within(table).findByRole("row", { name: /lee-laptop .*지금 쓰는 기기 지금/ })).toBeInTheDocument();
    expect(within(table).getByText("등록 대기")).toBeInTheDocument();
    expect(within(table).getByText("책임자가 해제")).toBeInTheDocument();
    expect(screen.getByText("등록 1대 · 3대까지")).toBeInTheDocument();
  });

  it("지금 쓰는 기기에서 Delete를 누르면 안 된다고 알리고, 다른 기기면 묻는다. 닫으면 그 줄로", async () => {
    const u = userEvent.setup();
    open(me({ user: staffUser }), {
      "GET /api/me/devices": () => ({ body: { devices: [device({ id: 1, name: "lee-laptop", current: true }), device({ id: 2, name: "lee-phone" })] } }),
    });
    const table = await screen.findByRole("table", { name: "내 기기 목록" });
    (await within(table).findByRole("row", { name: /lee-laptop/ })).focus();
    await u.keyboard("{Delete}");
    expect(await screen.findByText("지금 쓰는 기기는 해제할 수 없어요.")).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await u.keyboard("{ArrowDown}{Delete}");
    expect(await screen.findByRole("alertdialog", { name: "lee-phone 기기를 해제할까요?" })).toBeInTheDocument();
    await u.keyboard("{Escape}");
    await waitFor(() => expect(within(table).getByRole("row", { name: /lee-phone/ })).toHaveFocus());
  });

  it("지금 쓰는 기기에서 Delete를 거듭 눌러도 알림은 한 장이다", async () => {
    const u = userEvent.setup();
    open(me({ user: staffUser }), { "GET /api/me/devices": () => ({ body: { devices: [device({ id: 1, name: "tap-laptop", current: true })] } }) });
    const table = await screen.findByRole("table", { name: "내 기기 목록" });
    (await within(table).findByRole("row", { name: /tap-laptop/ })).focus();
    await u.keyboard("{Delete}{Delete}{Delete}{Delete}");
    expect(await screen.findAllByText("지금 쓰는 기기는 해제할 수 없어요.")).toHaveLength(1);
  });

  it("해제할 기기가 있을 때만 아래 줄에 Delete를 알린다", async () => {
    const mine = device({ id: 1, name: "lee-laptop", current: true });
    const old = device({ id: 2, name: "old-tablet", status: "revoked" });
    open(me({ user: staffUser }), { "GET /api/me/devices": () => ({ body: { devices: [mine, old] } }) });
    await screen.findByText("lee-laptop");
    const foot = () => screen.getByRole("navigation", { name: "쪽 이동" });
    expect(foot()).toHaveTextContent("옮기기");
    expect(foot()).not.toHaveTextContent("해제");
    cleanup();
    open(me({ user: staffUser }), { "GET /api/me/devices": () => ({ body: { devices: [mine, device({ id: 3, name: "lee-phone" })] } }) });
    await screen.findByText("lee-phone");
    expect(foot()).toHaveTextContent(/옮기기 · Delete 해제/);
  });

  it("스스로 해제한 기기는 막히지 않으니, 들어올 수 없다고 하지 않고 다시 등록된다고만 알린다", async () => {
    const u = userEvent.setup();
    open(me({ user: staffUser }), { "GET /api/me/devices": () => ({ body: { devices: [device({ id: 2, name: "lee-phone" })] } }) });
    await u.click(await screen.findByRole("button", { name: "lee-phone 해제" }));
    const ask = await screen.findByRole("alertdialog");
    expect(ask).toHaveTextContent("그 기기로 다시 접속하면 자리가 있을 때 다시 등록돼요.");
    expect(ask).not.toHaveTextContent("들어올 수 없어요");
  });

  it("사무실 PC에서 들어왔으면 공용 표시와 잠금 시간, 목록에 사무실 PC가 없는 까닭을 보인다", async () => {
    open(me({ user: staffUser, device: device({ id: 7, name: "office-main" }), shared: true, pin: { id: 31, mustChange: false, idleMs: 600_000 } }));
    const account = await region("계정");
    expect(account).toHaveTextContent("사무실 PC 공용");
    expect(account).toHaveTextContent("손대지 않으면 10분 뒤 저절로 잠겨요");
    expect(screen.getByText(/사무실 PC는 여럿이 함께 쓰는 기기라 이 목록에 없어요/)).toBeInTheDocument();
  });

  it("사무실 PC에서만 쓰는 직원은 기기 목록 대신 안내를 보이고, 목록을 부르지 않는다", async () => {
    const { calls } = open(
      me({ user: { ...staffUser, login: null, mainPcOnly: true }, device: device({ id: 7, name: "office-main" }), shared: true, pin: { id: 31, mustChange: false, idleMs: 600_000 } }),
    );
    expect(await region("계정")).toHaveTextContent("없음 · 사무실 PC에서만 쓰는 계정");
    expect(await region("내 기기")).toHaveTextContent("사무실 PC에서만 쓰는 계정이라 등록된 기기가 없어요.");
    expect(calls.some((c) => c.url === "/api/me/devices")).toBe(false);
  });

  it("기기 목록을 못 불러오면 상자로 알리고 다시 불러온다", async () => {
    const u = userEvent.setup();
    let down = true;
    open(me(), { "GET /api/me/devices": () => (down ? { status: 500, body: { error: "INTERNAL", message: "x" } } : { body: { devices: [device({ current: true })] } }) });
    expect(await screen.findByText("기기 목록을 불러오지 못했어요")).toBeInTheDocument();
    down = false;
    await u.click(screen.getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByText("지금 쓰는 기기")).toBeInTheDocument();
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
    expect(screen.getByRole("region", { name: "이 PC" })).toBeInTheDocument();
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

  it("PIN을 받지 않은 사람에게는 PIN 칸이 없다", async () => {
    open(me());
    await region("계정");
    expect(screen.queryByRole("region", { name: "PIN" })).not.toBeInTheDocument();
  });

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

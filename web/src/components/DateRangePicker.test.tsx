import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DateRangePicker, parseDay, type DateRange } from "./DateRangePicker";

// 오늘은 2026. 12. 18.(금)로 둔다.
beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-18T03:00:00Z"), toFake: ["Date"] }));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup(initial: DateRange = { from: "2026-12-12", to: "2026-12-18" }) {
  const onChange = vi.fn();
  function Host() {
    const [v, setV] = useState(initial);
    return (
      <DateRangePicker
        value={v}
        onChange={(r) => {
          onChange(r);
          setV(r);
        }}
        quicks={[{ id: "month", label: "이번 달", from: "2026-12-01", to: "2026-12-18" }]}
      />
    );
  }
  render(<Host />);
  return { onChange, user: userEvent.setup(), from: screen.getByLabelText("시작일"), to: screen.getByLabelText("끝일") };
}
const day = (name: RegExp) => screen.getByRole("button", { name });

describe("직접 친 날짜 읽기", () => {
  it("여러 모양을 받고, 없는 날짜는 받지 않는다", () => {
    const t = "2026-12-18";
    for (const s of ["2026. 12. 1.", "2026-12-01", "2026.12.1", "20261201", "261201", "12.1", " 12/1 "]) expect(parseDay(s, t), s).toBe("2026-12-01");
    for (const s of ["", "2026-02-30", "12", "2026-13-01", "어제", "2026-12-01-05", "0001-01-01"]) expect(parseDay(s, t), s).toBeNull();
  });
});

describe("기간 고르기", () => {
  it("칸을 누르면 두 달 달력이 열리고, 시작일과 끝일을 차례로 고른다. 앞날을 누르면 새 시작일", async () => {
    const { onChange, user, from } = setup();
    await user.click(from);
    const pop = await screen.findByRole("dialog", { name: "기간 고르기" });
    expect(within(pop).getAllByRole("grid").map((g) => g.getAttribute("aria-label"))).toEqual(["2026년 11월", "2026년 12월"]);
    // 연 뒤에도 칸에서 바로 칠 수 있다
    expect(from).toHaveFocus();
    await user.click(day(/2026년 12월 10일/));
    expect(onChange).not.toHaveBeenCalled();
    expect(from).toHaveValue("2026. 12. 10.");
    await user.click(day(/2026년 11월 20일/));
    expect(onChange).not.toHaveBeenCalled();
    await user.click(day(/2026년 12월 3일/));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ from: "2026-11-20", to: "2026-12-03" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(from).toHaveFocus();
  });

  it("끝일 칸에서 열면 끝일만 바꾼다", async () => {
    const { onChange, user, to } = setup();
    await user.click(to);
    await user.click(day(/2026년 12월 15일/));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ from: "2026-12-12", to: "2026-12-15" });
  });

  it("끝일을 고르다 시작일보다 앞을 누르면 새 시작일로 잡았다고 말한 뒤 끝일을 받는다", async () => {
    const { onChange, user, to } = setup();
    await user.click(to);
    const pop = await screen.findByRole("dialog", { name: "기간 고르기" });
    expect(pop).toHaveTextContent("끝일을 고르세요.");
    await user.click(day(/2026년 12월 10일/));
    expect(pop).toHaveTextContent("시작일보다 앞이라 2026. 12. 10. 날짜를 새 시작일로 잡았어요.");
    expect(onChange).not.toHaveBeenCalled();
    await user.click(day(/2026년 12월 15일/));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ from: "2026-12-10", to: "2026-12-15" });
  });

  it("시작일과 끝일이 두 달보다 멀어도, ↓로 연 쪽의 날짜가 보이고 초점이 간다", async () => {
    const { onChange, user, from, to } = setup({ from: "2026-03-01", to: "2026-12-18" });
    await user.click(from);
    await user.keyboard("{ArrowDown}");
    expect(day(/2026년 3월 1일/)).toHaveFocus();
    await user.keyboard("{Escape}");
    to.focus();
    await user.keyboard("{ArrowDown}");
    expect(day(/2026년 12월 18일/)).toHaveFocus();
    // 열린 채 다른 칸으로 옮겨도 그 칸의 달로
    await user.click(from);
    await user.keyboard("{ArrowDown}");
    expect(day(/2026년 3월 1일/)).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(from).toHaveValue("2026. 3. 1.");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("시작일을 고른 뒤 끝일 칸에서 ↓로 달력에 들어가도 고른 시작일이 남는다", async () => {
    const { onChange, user, from, to } = setup();
    await user.click(from);
    await user.click(day(/2026년 12월 10일/));
    await user.click(to);
    await user.keyboard("{ArrowDown}");
    expect(day(/2026년 12월 10일/)).toHaveFocus();
    await user.click(day(/2026년 12월 18일/));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ from: "2026-12-10", to: "2026-12-18" });
  });

  it("친 날짜나 넘겨 둔 달과 상관없이, ↓는 그 칸의 날짜로 들어간다", async () => {
    const { onChange, user, from } = setup({ from: "2026-03-01", to: "2026-12-18" });
    await user.clear(from);
    await user.type(from, "2026. 12. 5.");
    await user.keyboard("{ArrowDown}");
    expect(onChange).toHaveBeenLastCalledWith({ from: "2026-12-05", to: "2026-12-18" });
    expect(day(/2026년 12월 5일/)).toHaveFocus();
    for (let i = 0; i < 3; i++) await user.click(screen.getByRole("button", { name: "이전 달" }));
    await user.click(from);
    await user.keyboard("{ArrowDown}");
    expect(day(/2026년 12월 5일/)).toHaveFocus();
  });

  it("오늘 뒤는 고를 수 없고 다음 달로 넘어가지 않는다", async () => {
    const { user, from } = setup();
    await user.click(from);
    expect(day(/2026년 12월 19일/)).toBeDisabled();
    expect(day(/^오늘, 2026년 12월 18일/)).toBeEnabled();
    expect(screen.getByRole("button", { name: "다음 달" })).toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("button", { name: "이전 달" }));
    expect(screen.getAllByRole("grid").map((g) => g.getAttribute("aria-label"))).toEqual(["2026년 10월", "2026년 11월"]);
  });

  it("키보드만으로: ↓로 열어 ←→↑↓·PageUp·PageDown으로 옮기고 Enter로 고른다. Esc는 아무것도 바꾸지 않고 닫는다", async () => {
    const { onChange, user, from } = setup();
    from.focus();
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(day(/2026년 12월 12일/)).toHaveFocus());
    await user.keyboard("{ArrowLeft}{ArrowUp}"); // 12-11 → 12-04
    expect(day(/2026년 12월 4일/)).toHaveFocus();
    await user.keyboard("{PageUp}{PageUp}");
    expect(day(/2026년 10월 4일/)).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.keyboard("{PageDown}{ArrowRight}{Enter}");
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ from: "2026-10-04", to: "2026-11-05" });
    expect(from).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(from).not.toHaveFocus());
    await user.keyboard("{Enter}{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(from).toHaveFocus();
    expect(from).toHaveValue("2026. 10. 4.");
  });

  it("닫히며 사라지는 동안 달력 위의 글이 바뀌지 않는다", async () => {
    const { user, from } = setup();
    // 브라우저처럼 닫힐 때 움직임(CSS animation)이 있는 것으로 본다.
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      const style = real(el, pseudo);
      if (el.getAttribute("role") !== "dialog") return style;
      const get = (t: CSSStyleDeclaration, k: string | symbol): unknown => {
        const v: unknown = k === "animationName" ? `pop-${el.getAttribute("data-state")}` : Reflect.get(t, k, t);
        return typeof v === "function" ? v.bind(t) : v;
      };
      return new Proxy(style, { get });
    });
    await user.click(from);
    const pop = await screen.findByRole("dialog", { name: "기간 고르기" });
    expect(pop).toHaveTextContent("시작일을 고르세요.");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(pop).toHaveAttribute("data-state", "closed"));
    expect(pop).toBeInTheDocument();
    expect(pop).toHaveTextContent("시작일을 고르세요.");
  });

  it("왼쪽 바로 고르기로도 고른다", async () => {
    const { onChange, user, from } = setup();
    await user.click(from);
    await user.click(screen.getByRole("button", { name: "이번 달" }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ from: "2026-12-01", to: "2026-12-18" });
  });

  it("직접 치면 칸을 떠나거나 Enter 때 반영하고, 알 수 없는 글자는 되돌린다", async () => {
    const { onChange, user, from, to } = setup();
    await user.clear(from);
    await user.type(from, "20261101");
    expect(onChange).not.toHaveBeenCalled();
    await user.tab();
    expect(onChange).toHaveBeenLastCalledWith({ from: "2026-11-01", to: "2026-12-18" });
    expect(to).toHaveFocus();
    await user.clear(to);
    await user.type(to, "언제{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(to).toHaveValue("2026. 12. 18.");
  });

  it("달력에서 시작일을 고른 뒤 끝일을 쳐서 Enter를 눌러도 고른 시작일이 남는다", async () => {
    const { onChange, user, from, to } = setup();
    await user.click(from);
    await user.click(day(/2026년 12월 3일/));
    // 칸에 들어오면 글자가 골라져 있어 바로 새로 친다
    await user.click(to);
    await user.keyboard("2026. 12. 15.{Enter}");
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ from: "2026-12-03", to: "2026-12-15" });
    expect(from).toHaveValue("2026. 12. 3.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("고른 시작일은 끝일을 원래와 같은 날로 쳐도 반영하고, 시작일만 고르고 떠나면 버린다", async () => {
    const { onChange, user, from, to } = setup();
    await user.click(from);
    await user.click(day(/2026년 12월 3일/));
    await user.click(to);
    await user.keyboard("2026. 12. 18.{Enter}");
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ from: "2026-12-03", to: "2026-12-18" });
    await user.click(from);
    await user.click(day(/2026년 12월 1일/));
    await user.click(document.body);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(from).toHaveValue("2026. 12. 3.");
  });

  it.each(["달력을 연 채", "달력 없이"])("%s 치다가 Esc를 누르면 원래 날짜로 되돌리고, 떠나도 반영하지 않는다", async (how) => {
    const { onChange, user, from, to } = setup();
    if (how === "달력을 연 채") {
      await user.click(from);
      await user.click(to);
    } else to.focus();
    await user.clear(to);
    await user.keyboard("2026. 12. 1.{Escape}");
    expect(to).toHaveValue("2026. 12. 18.");
    expect(to).toHaveFocus();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.tab();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("달력을 연 채 Tab으로 끝일에 가면 끝일을 고르라고 하고, 고르면 끝일만 바뀐다", async () => {
    const { onChange, user, from, to } = setup();
    await user.click(from);
    const pop = await screen.findByRole("dialog", { name: "기간 고르기" });
    expect(pop).toHaveTextContent("시작일을 고르세요.");
    await user.tab();
    expect(to).toHaveFocus();
    expect(pop).toHaveTextContent("끝일을 고르세요.");
    await user.click(day(/2026년 12월 15일/));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ from: "2026-12-12", to: "2026-12-15" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(to).toHaveFocus();
  });
});

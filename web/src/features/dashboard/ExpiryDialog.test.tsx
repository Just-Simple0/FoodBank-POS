import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { todayKst } from "../../lib/format";
import { ExpiryDialog } from "./ExpiryDialog";

// 날짜 계산기는 오늘 화면에서 숨겼지만(#28) 바로 살릴 수 있게 계산기 자체는 여기서 계속 본다.
function Harness() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        열기
      </button>
      <ExpiryDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

describe("ExpiryDialog", () => {
  it("기준 날짜에서 20일·30일, 원하는 일수 뒤를 계산한다", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const today = todayKst();
    const dialog = await screen.findByRole("dialog", { name: "날짜 계산기" });
    const base = within(dialog).getByLabelText("기준 날짜");
    expect(base).toHaveValue(today);
    fireEvent.change(base, { target: { value: "2026-02-10" } });
    expect(within(dialog).getByText("2026. 3. 2.")).toBeInTheDocument(); // +20(윤년 아님)
    expect(within(dialog).getByText("2026. 3. 12.")).toBeInTheDocument(); // +30

    await user.click(within(dialog).getByText("사용자 지정 계산"));
    const n = within(dialog).getByLabelText("더할 일수");
    await user.type(n, "-1");
    await user.click(within(dialog).getByRole("button", { name: "계산" }));
    expect(within(dialog).getByText(/0에서 3,650 사이의 정수로/)).toBeInTheDocument();
    expect(n).toHaveAttribute("aria-invalid", "true");
    await user.clear(n);
    await user.type(n, "45{Enter}");
    expect(within(dialog).getByText("2026. 3. 27.")).toBeInTheDocument();

    // 기준 날짜를 비우면 결과도 비운다
    fireEvent.change(base, { target: { value: "" } });
    expect(within(dialog).getAllByText("-")).toHaveLength(2);
    await user.click(within(dialog).getByRole("button", { name: "계산" }));
    expect(within(dialog).getByText("기준 날짜를 골라 주세요.")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "오늘" }));
    expect(base).toHaveValue(today);
    await user.click(within(dialog).getAllByRole("button", { name: "닫기" })[0]!);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    // 다시 열면 오늘로 돌아간다(예전 앱과 같음).
    fireEvent.click(screen.getByRole("button", { name: "열기" }));
    const again = await screen.findByRole("dialog", { name: "날짜 계산기" });
    expect(within(again).getByLabelText("기준 날짜")).toHaveValue(today);
  });
});

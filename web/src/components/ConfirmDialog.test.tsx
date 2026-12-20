import { render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ConfirmDialog } from "./ConfirmDialog";

describe("ConfirmDialog", () => {
  it("본문은 창 안에서 스크롤하고, 버튼은 그 밖에 두어 화면이 낮아도 보이게 한다", () => {
    render(
      <ConfirmDialog open onOpenChange={() => undefined} title="요청을 거부할까요?" description="사유를 적을 수 있어요." confirmLabel="거부" onConfirm={() => undefined}>
        <textarea aria-label="거부 사유" />
      </ConfirmDialog>,
    );
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.className).toMatch(/max-h-\[85vh\]/);
    const field = within(dialog).getByRole("textbox", { name: "거부 사유" });
    const scroller = field.closest(".overflow-y-auto");
    expect(scroller).not.toBeNull();
    // 확인·취소 버튼은 스크롤 영역 밖에 있다
    expect(scroller!.contains(within(dialog).getByRole("button", { name: "거부" }))).toBe(false);
    expect(scroller!.contains(within(dialog).getByRole("button", { name: "취소" }))).toBe(false);
  });

  it("처음 초점은 취소(Esc 꼬리표). 되돌릴 수 있는 일만 실행 단추에 두고 Enter 꼬리표를 붙인다", async () => {
    const { rerender } = render(
      <ConfirmDialog open onOpenChange={() => undefined} title="지울까요?" description="되돌릴 수 없어요." confirmLabel="지우기" destructive onConfirm={() => undefined} />,
    );
    const cancel = screen.getByRole("button", { name: "취소" });
    await waitFor(() => expect(cancel).toHaveFocus());
    expect(cancel).toHaveAttribute("aria-keyshortcuts", "Escape");
    expect(screen.getByRole("button", { name: "지우기" })).not.toHaveAttribute("aria-keyshortcuts");

    rerender(<ConfirmDialog open={false} onOpenChange={() => undefined} title="지울까요?" description="" confirmLabel="지우기" onConfirm={() => undefined} />);
    rerender(
      <ConfirmDialog open onOpenChange={() => undefined} title="대기에서 뺄까요?" description="다시 넣으면 처음부터 담아요." confirmLabel="대기에서 빼기" initialFocus="confirm" onConfirm={() => undefined} />,
    );
    const confirm = await screen.findByRole("button", { name: "대기에서 빼기" });
    await waitFor(() => expect(confirm).toHaveFocus());
    expect(confirm).toHaveAttribute("aria-keyshortcuts", "Enter");
  });
});

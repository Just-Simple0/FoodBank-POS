import { render, screen, within } from "@testing-library/react";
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
});

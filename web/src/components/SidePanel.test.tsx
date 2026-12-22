import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Button } from "./Button";
import { Modal } from "./Modal";
import { PanelBar, SidePanel } from "./SidePanel";

function setup(extra: Partial<Parameters<typeof SidePanel>[0]> = {}) {
  const onClose = vi.fn();
  const onSubmit = vi.fn();
  render(
    <SidePanel title="고객 정보" onClose={onClose} onSubmit={onSubmit} footer={<Button type="submit">저장</Button>} {...extra}>
      <input aria-label="이름" />
      <input aria-label="주소" />
    </SidePanel>,
  );
  return { onClose, onSubmit, user: userEvent.setup() };
}

describe("오른쪽 판", () => {
  it("열리면 첫 칸에 초점, Enter는 다음 칸으로만, Ctrl+Enter로 저장, Esc로 닫기", async () => {
    const { onClose, onSubmit, user } = setup();
    expect(screen.getByRole("complementary", { name: "고객 정보" })).toBeInTheDocument();
    expect(screen.getByLabelText("이름")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByLabelText("주소")).toHaveFocus();
    expect(onSubmit).not.toHaveBeenCalled();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Alt+Enter는 둘째 단추, Esc는 닫기와 다르게 둘 수 있다. 확인 띠가 있으면 Alt+Enter를 듣지 않는다", async () => {
    const onMore = vi.fn();
    const onEscape = vi.fn();
    const { onClose, onSubmit, user } = setup({ onMore, onEscape });
    await user.keyboard("{Alt>}{Enter}{/Alt}");
    expect(onMore).toHaveBeenCalledTimes(1);
    // 다음 칸으로 가지도, 저장하지도 않는다
    expect(screen.getByLabelText("이름")).toHaveFocus();
    expect(onSubmit).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    cleanup();
    const again = setup({ onMore, bar: <PanelBar title="버릴까요?"><Button>계속</Button></PanelBar> });
    await again.user.keyboard("{Alt>}{Enter}{/Alt}");
    expect(onMore).toHaveBeenCalledTimes(1);
  });

  it("확인 띠가 있으면 Ctrl+Enter로 저장하지 않는다", async () => {
    const { onSubmit, user } = setup({ bar: <PanelBar title="고친 내용을 버릴까요?"><Button autoFocus>계속 고치기</Button></PanelBar> });
    expect(screen.queryByRole("button", { name: "저장" })).not.toBeInTheDocument();
    // 띠를 띄운 채 열려도 초점은 뒤의 칸이 아니라 띠의 단추에 있다.
    expect(screen.getByRole("button", { name: "계속 고치기" })).toHaveFocus();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each([
    ["막혀 있으면", { disabled: true }],
    ["처리 중이면", { pending: true }],
  ])("주 단추가 %s 단추로도 Ctrl+Enter로도 저장하지 않는다", async (_, state) => {
    const { onSubmit, user } = setup({ footer: <Button type="submit" {...state}>저장</Button> });
    await user.keyboard("{Control>}{Enter}{/Control}");
    await user.click(screen.getByRole("button", { name: "저장" }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("다른 창이 위에 떠 있으면 Esc·Ctrl+Enter를 듣지 않는다", async () => {
    const { onClose, onSubmit, user } = setup();
    render(<Modal open onOpenChange={() => {}} title="위에 뜬 창"><button>안</button></Modal>);
    await user.keyboard("{Control>}{Enter}{/Control}{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("떠 있는 판(floating)은 창으로 열리고 같은 키를 쓴다", async () => {
    const { onClose, onSubmit, user } = setup({ floating: true });
    expect(screen.getByRole("dialog", { name: "고객 정보" })).toBeInTheDocument();
    expect(screen.getByLabelText("이름")).toHaveFocus();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubAnimate } from "../test/motion";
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

  it("돌아갈 곳을 따로 주지 않으면 연 단추로 초점이 돌아간다", async () => {
    function Opener() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>열기</button>
          <ConfirmDialog open={open} onOpenChange={setOpen} title="지울까요?" description="되돌릴 수 없어요." confirmLabel="지우기" onConfirm={() => undefined} />
        </>
      );
    }
    render(<Opener />);
    await userEvent.click(screen.getByRole("button", { name: "열기" }));
    await screen.findByRole("alertdialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("button", { name: "열기" })).toHaveFocus());
  });

  it("마우스를 쓰다 단축키로 연 창은 초점이 보이게 표시하고, 눌러서 연 창은 하지 않는다", async () => {
    function Opener() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)} onKeyDown={(e) => e.key === "k" && e.ctrlKey && setOpen(true)}>
            열기
          </button>
          <ConfirmDialog open={open} onOpenChange={setOpen} title="기록할까요?" description="설명" confirmLabel="기록" onConfirm={() => {}} />
        </>
      );
    }
    const u = userEvent.setup();
    render(<Opener />);
    await u.click(screen.getByRole("button", { name: "열기" }));
    expect(await screen.findByRole("alertdialog")).not.toHaveAttribute("data-by-key");
    await u.click(screen.getByRole("button", { name: "취소" }));
    await u.keyboard("{Control>}k{/Control}");
    expect(await screen.findByRole("alertdialog")).toHaveAttribute("data-by-key");
  });

  describe("실행하면 창을 띄운 판까지 없어질 때(고객·상품 지우기)", () => {
    let stub: ReturnType<typeof stubAnimate>;
    afterEach(() => {
      stub.restore();
      vi.restoreAllMocks();
    });
    function Panel({ keep = false }: { keep?: boolean }) {
      const [shown, setShown] = useState(true);
      const [open, setOpen] = useState(true);
      return shown ? (
        <ConfirmDialog open={open} onOpenChange={setOpen} title="지울까요?" description="되돌릴 수 없어요." confirmLabel="지우기" destructive onConfirm={() => void (keep || setShown(false))} />
      ) : null;
    }
    const setup = async (keep?: boolean) => {
      stub = stubAnimate();
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 200, 440, 200));
      render(<Panel keep={keep} />);
      await userEvent.click(screen.getByRole("button", { name: "지우기" }));
    };
    const left = () => [...document.querySelectorAll<HTMLElement>("[data-leaving]")];

    it("창과 가림막은 누를 수 없는 그림으로 남아 옅어진다. 단축키를 막는 창으로 세지 않는다", async () => {
      await setup();
      await waitFor(() => expect(left()).toHaveLength(2));
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(document.querySelector('[role="alertdialog"]')).toBeNull();
      const [scrim, dialog] = left();
      expect(dialog).toHaveTextContent("지울까요?");
      for (const el of [scrim!, dialog!]) {
        expect(el).toHaveAttribute("inert");
        const p = stub.played.find((x) => x.el === el)!;
        expect(p.frames).toMatchObject([{ opacity: 1 }, { opacity: 0 }]);
        p.finish();
      }
      expect(left()).toHaveLength(0);
    });

    it("닫히는 도중에 판과 함께 지워지면 가림막도 그때 옅기에서 이어서 옅어진다(한 번에 환해지지 않는다)", async () => {
      stub = stubAnimate();
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 200, 440, 200));
      render(<Panel />);
      const dialog = screen.getByRole("alertdialog");
      const scrim = document.querySelector<HTMLElement>(".overlay")!;
      for (const [el, opacity] of [[dialog, "0.5"], [scrim, "0.7"]] as const) {
        el.dataset.state = "closed";
        el.style.opacity = opacity;
        el.getAnimations = () => [{ playState: "running", currentTime: 60, effect: { getComputedTiming: () => ({ endTime: 160 }) } } as unknown as Animation];
      }
      await userEvent.click(screen.getByRole("button", { name: "지우기" }));
      await waitFor(() => expect(left()).toHaveLength(2));
      expect(stub.played.find((x) => x.el === scrim)!.frames).toMatchObject([{ opacity: "0.7" }, { opacity: 0 }]);
      expect(stub.played.find((x) => x.el === dialog)!.frames).toMatchObject([{ opacity: "0.5" }, { opacity: 0 }]);
      for (const el of left()) stub.played.find((x) => x.el === el)!.finish();
    });

    it("판이 남아 있으면 창이 스스로 닫히고 그림을 남기지 않는다", async () => {
      await setup(true);
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      expect(left()).toHaveLength(0);
    });
  });
});

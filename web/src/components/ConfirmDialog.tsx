import { AlertDialog } from "radix-ui";
import { useState, type ReactNode } from "react";
import { Button } from "./Button";

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  /** 확인 버튼 글자. 하는 일을 그대로 쓴다(예: "기기 해제"). */
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  /** 실패하면 창을 열어 둔다. 오류 안내는 부르는 쪽에서 토스트로. */
  onConfirm: () => Promise<unknown> | void;
}

/** 되돌리기 어려운 일 앞에서 한 번 더 묻는 창. 처음 초점은 취소 버튼에 둔다. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = "취소",
  destructive = false,
  onConfirm,
}: ConfirmDialogProps) {
  const [pending, setPending] = useState(false);

  async function confirm() {
    setPending(true);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch {
      // 창은 열어 둔다.
    } finally {
      setPending(false);
    }
  }

  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="overlay fixed inset-0 z-40 bg-ink/35" />
        <AlertDialog.Content className="dialog fixed top-1/2 left-1/2 z-50 w-[min(92vw,26rem)] rounded-panel bg-paper p-6 shadow-[0_12px_40px_-12px_rgb(27_35_30/0.35)]">
          <AlertDialog.Title className="text-lg font-bold">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-ink-soft">{description}</AlertDialog.Description>
          <div className="mt-6 flex justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button disabled={pending}>{cancelLabel}</Button>
            </AlertDialog.Cancel>
            <Button variant={destructive ? "danger" : "primary"} pending={pending} onClick={confirm}>
              {confirmLabel}
            </Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

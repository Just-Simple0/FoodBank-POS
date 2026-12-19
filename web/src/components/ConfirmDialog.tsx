import { AlertDialog } from "radix-ui";
import { useEffect, useState, type ReactNode } from "react";
import { ApiError } from "../api/client";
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
  /** 던지면 창을 열어 둔 채 창 안에 오류 안내를 띄운다(서버가 준 문구). */
  onConfirm: () => Promise<unknown> | void;
  /** 닫힌 뒤 초점을 둘 곳. 없으면 연 버튼으로 돌아간다. 연 버튼이 사라지는 경우에 쓴다. */
  restoreFocus?: () => void;
  /** 설명 아래에 넣는 입력 칸(예: 거부 사유). 설명은 문단이라 입력 칸을 그 안에 넣지 않는다. */
  children?: ReactNode;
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
  restoreFocus,
  children,
}: ConfirmDialogProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) setError(null);
  }, [open]);

  async function confirm() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch (err) {
      // 창이 열려 있는 동안 바깥은 화면 읽기 프로그램에서 가려지므로 안내는 창 안에.
      setError(err instanceof ApiError ? err.message : "처리하지 못했어요. 잠시 뒤 다시 시도하세요.");
    } finally {
      setPending(false);
    }
  }

  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="overlay fixed inset-0 z-40 bg-ink/35" />
        <AlertDialog.Content
          onCloseAutoFocus={(e) => {
            if (restoreFocus) {
              e.preventDefault();
              restoreFocus();
            }
          }}
          // 화면이 낮거나 크게 키워도 버튼이 밖으로 밀리지 않게, 창은 화면 높이 안에 두고 본문만 스크롤한다(Modal과 같은 85vh).
          className="dialog fixed top-1/2 left-1/2 z-50 flex max-h-[85vh] w-[min(92vw,26rem)] flex-col rounded-panel bg-paper p-6 shadow-[0_12px_40px_-12px_rgb(27_35_30/0.35)]">
          <div className="-mx-1 min-h-0 overflow-y-auto overscroll-contain px-1">
            <AlertDialog.Title className="text-lg font-bold">{title}</AlertDialog.Title>
            <AlertDialog.Description className="mt-2 text-ink-soft">{description}</AlertDialog.Description>
            {children && <div className="mt-4">{children}</div>}
            <p role="alert" className="empty:hidden mt-4 rounded-ctl bg-danger-soft px-3 py-2 text-[15px] font-medium text-danger-strong">
              {error}
            </p>
          </div>
          <div className="mt-6 flex shrink-0 justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button aria-disabled={pending || undefined} onClick={(e) => pending && e.preventDefault()}>
                {cancelLabel}
              </Button>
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

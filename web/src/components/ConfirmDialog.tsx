import { AlertDialog } from "radix-ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError } from "../api/client";
import { cn } from "../lib/cn";
import { Button } from "./Button";
import { dialogBodyClass, dialogClass, dialogFooterClass, dialogTitleClass, overlayClass } from "./Modal";

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  /** 확인 버튼 글자. 하는 일을 그대로 쓴다(예: "기기 해제"). */
  confirmLabel: string;
  cancelLabel?: string;
  /** 되돌릴 수 없는 일(지우기·정리). 제목과 확인 단추가 빨갛다. */
  destructive?: boolean;
  /**
   * 처음 초점. 기본은 취소(Enter를 한 번 더 눌러도 바로 실행되지 않게). "confirm"이면 실행 단추에 두고 Enter 꼬리표를 붙인다
   * (시안의 '대기에서 빼기'처럼 되돌릴 수 있는 일에만).
   */
  initialFocus?: "cancel" | "confirm";
  /** 던지면 창을 열어 둔 채 창 안에 오류 안내를 띄운다(서버가 준 문구). */
  onConfirm: () => Promise<unknown> | void;
  /** 닫힌 뒤 초점을 둘 곳. 없으면 연 버튼으로 돌아간다. 연 버튼이 사라지는 경우에 쓴다. */
  restoreFocus?: () => void;
  /** 설명 아래에 넣는 입력 칸(예: 거부 사유). 설명은 문단이라 입력 칸을 그 안에 넣지 않는다. */
  children?: ReactNode;
}

/** 한 번 더 묻는 가운데 창(4판). Esc로 닫힌다. 실행 단추는 읽는 끝인 오른쪽에. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = "취소",
  destructive = false,
  initialFocus = "cancel",
  onConfirm,
  restoreFocus,
  children,
}: ConfirmDialogProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const confirmFirst = initialFocus === "confirm" && !destructive;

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
        <AlertDialog.Overlay className={overlayClass} />
        <AlertDialog.Content
          onOpenAutoFocus={(e) => {
            if (confirmFirst && confirmRef.current) {
              e.preventDefault();
              confirmRef.current.focus();
            }
          }}
          onCloseAutoFocus={(e) => {
            if (restoreFocus) {
              e.preventDefault();
              restoreFocus();
            }
          }}
          // 화면이 낮거나 크게 키워도 버튼이 밖으로 밀리지 않게, 창은 화면 높이 안에 두고 본문만 스크롤한다(Modal과 같은 85vh).
          className={cn(dialogClass, "w-[min(92vw,27.5rem)]")}
        >
          <div className="shrink-0 px-6 pt-5 pb-1">
            <AlertDialog.Title className={cn(dialogTitleClass, destructive ? "text-red" : "text-forest")}>{title}</AlertDialog.Title>
          </div>
          <div className={dialogBodyClass}>
            <AlertDialog.Description>{description}</AlertDialog.Description>
            {children && <div className="mt-4">{children}</div>}
            <p role="alert" className="mt-4 rounded-note bg-redbg px-3.5 py-2.5 text-[14px] font-semibold text-red empty:hidden">
              {error}
            </p>
          </div>
          <div className={dialogFooterClass}>
            <AlertDialog.Cancel asChild>
              <Button keys={["Esc"]} aria-disabled={pending || undefined} onClick={(e) => pending && e.preventDefault()}>
                {cancelLabel}
              </Button>
            </AlertDialog.Cancel>
            <Button
              ref={confirmRef}
              variant={destructive ? "danger" : "primary"}
              keys={confirmFirst ? ["Enter"] : undefined}
              pending={pending}
              onClick={confirm}
            >
              {confirmLabel}
            </Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

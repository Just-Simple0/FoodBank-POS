import { AlertDialog } from "radix-ui";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ApiError } from "../api/client";
import { cn } from "../lib/cn";
import { DUR } from "../lib/motion";
import { useOpener } from "../lib/useOpener";
import { Button } from "./Button";
import { dialogBodyClass, dialogClass, dialogFooterClass, dialogTitleClass, overlayClass } from "./Modal";
import { LeaveImage } from "./Motion";
import { openedByKey } from "../lib/pressGuard";
import { useChangeEffect } from "../lib/useChangeEffect";
import { usePortalHost, usePutAway } from "./PortalHost";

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
   * (시안의 '대기에서 빼기'처럼 되돌릴 수 있는 일에만). "content"면 창 안의 첫 입력 칸(거부 사유 등).
   */
  initialFocus?: "cancel" | "confirm" | "content";
  /** 실행 단추를 Ctrl+Enter로도 누른다(입력 칸이 있는 창). 꼬리표도 붙는다. */
  submitKey?: boolean;
  /** 표나 입력 칸이 든 창은 넓게(560px). */
  wide?: boolean;
  /** 취소와 실행 단추 사이의 다른 길(예: 「본인 빼고 하기」). 창을 닫는 것은 부르는 쪽이 한다. */
  extra?: ReactNode;
  /** 고친 것을 버리고 나갈지 묻는 창(4판). 주 단추는 오른쪽의 취소(「계속 고치기」)이고, 실행(「버리고 이동」)은 그 왼쪽에 옅은 빨강으로. */
  keepFirst?: boolean;
  /** 실행 단추를 막는다(이미 기다리는 요청이 있을 때 등). 까닭은 children으로 알린다. */
  confirmDisabled?: boolean;
  /** 던지면 창을 열어 둔 채 창 안에 오류 안내를 띄운다(서버가 준 문구). false를 돌려주면 안내 없이 열어 둔다. */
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
  submitKey = false,
  wide = false,
  extra,
  keepFirst = false,
  confirmDisabled = false,
  onConfirm,
  restoreFocus,
  children,
}: ConfirmDialogProps) {
  const opener = useOpener();
  const host = usePortalHost();
  const putAway = usePutAway();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const confirmFirst = initialFocus === "confirm" && !destructive;

  useChangeEffect(() => {
    if (open) setError(null);
  }, [open]);

  // 실행 단추를 누른 뒤 막혔으면 초점이 사라지지 않게 닫는 단추로 옮긴다. 막힌 채로 열었거나 칸에 적는 중이면 그대로 둔다.
  useChangeEffect(() => {
    const at = document.activeElement;
    if (open && confirmDisabled && !pending && (at === confirmRef.current || at === document.body)) cancelRef.current?.focus();
  }, [open, confirmDisabled, pending]);

  async function confirm() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const done = await onConfirm();
      if (done !== false) onOpenChange(false);
    } catch (err) {
      // 창이 열려 있는 동안 바깥은 화면 읽기 프로그램에서 가려지므로 안내는 창 안에.
      setError(err instanceof ApiError ? err.message : "처리하지 못했어요. 잠시 뒤 다시 시도하세요.");
    } finally {
      setPending(false);
    }
  }

  const confirmButton = (
    <Button
      ref={confirmRef}
      variant={keepFirst ? "danger-soft" : destructive ? "danger" : "primary"}
      keys={submitKey ? ["Ctrl", "Enter"] : confirmFirst ? ["Enter"] : undefined}
      pending={pending}
      disabled={confirmDisabled}
      onClick={confirm}
    >
      {confirmLabel}
    </Button>
  );

  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <AlertDialog.Portal container={host}>
        <AlertDialog.Overlay ref={scrimRef} className={overlayClass}>
          {/* 지우고 나면 창을 띄운 판까지 함께 없어진다. 그때도 닫을 때(styles.css의 dialog-out)처럼 옅어지며 나가게. */}
          <LeaveImage box={dialogRef} scrim={scrimRef} scrimMs={DUR.base} ms={DUR.fast} out={() => ({ opacity: 0, transform: "scale(0.98)" })} />
        </AlertDialog.Overlay>
        <AlertDialog.Content
          ref={dialogRef}
          onKeyDown={(e: KeyboardEvent) => {
            if (!submitKey || confirmDisabled || e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.repeat || e.nativeEvent.isComposing) return;
            e.preventDefault();
            void confirm();
          }}
          onOpenAutoFocus={(e) => {
            opener.see();
            // 마우스를 쓰다 단축키(Ctrl+Enter)로 연 창은 브라우저가 초점 테두리를 숨긴다. Enter가 어디로 갈지 보이게 켠다.
            dialogRef.current?.toggleAttribute("data-by-key", openedByKey());
            const field = initialFocus === "content" ? contentRef.current?.querySelector<HTMLElement>("textarea, input, select") : null;
            if (field) {
              e.preventDefault();
              field.focus();
            }
            if (confirmFirst && confirmRef.current) {
              e.preventDefault();
              confirmRef.current.focus();
            }
          }}
          onCloseAutoFocus={(e) => {
            if (putAway()) e.preventDefault();
            else if (restoreFocus) {
              e.preventDefault();
              restoreFocus();
            } else opener.back(e);
          }}
          // 화면이 낮거나 크게 키워도 버튼이 밖으로 밀리지 않게, 창은 화면 높이 안에 두고 본문만 스크롤한다(Modal과 같은 85vh).
          className={cn(dialogClass, wide ? "w-[min(92vw,35rem)]" : "w-[min(92vw,27.5rem)]")}
        >
          <div className="shrink-0 px-6 pt-5 pb-1">
            <AlertDialog.Title className={cn(dialogTitleClass, destructive ? "text-red" : "text-forest")}>{title}</AlertDialog.Title>
          </div>
          <div className={dialogBodyClass}>
            <AlertDialog.Description>{description}</AlertDialog.Description>
            {children && (
              <div ref={contentRef} className="mt-4">
                {children}
              </div>
            )}
            <p role="alert" className="mt-4 rounded-note bg-redbg px-3.5 py-2.5 text-[14px] font-semibold text-red empty:hidden">
              {error}
            </p>
          </div>
          {/* 초점 순서도 보이는 순서와 같게, order가 아니라 놓는 자리를 바꾼다. */}
          <div className={dialogFooterClass}>
            {keepFirst && confirmButton}
            <AlertDialog.Cancel asChild>
              <Button ref={cancelRef} variant={keepFirst ? "primary" : "secondary"} keys={["Esc"]} aria-disabled={pending || undefined} onClick={(e) => pending && e.preventDefault()}>
                {cancelLabel}
              </Button>
            </AlertDialog.Cancel>
            {extra}
            {!keepFirst && confirmButton}
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

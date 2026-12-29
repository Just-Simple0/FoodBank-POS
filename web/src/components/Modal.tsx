import { Dialog } from "radix-ui";
import type { ReactNode } from "react";
import { cn } from "../lib/cn";
import { useOpener } from "../lib/useOpener";
import { IconButton } from "./Button";
import { usePortalHost, usePutAway } from "./PortalHost";

interface ModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  /** 아래쪽 버튼 줄. 실행 단추는 읽는 끝인 오른쪽에. */
  footer?: ReactNode;
  className?: string;
  /** 오른쪽 위 닫기(×) 단추. Esc·바깥 누르기로도 닫힌다. */
  closeButton?: boolean;
  /** 닫힌 뒤 초점을 둘 곳. 없으면 연 버튼으로 돌아간다(닫히는 움직임이 끝난 뒤라 여기서 정해야 한다). */
  restoreFocus?: () => void;
  /** 열릴 때 처음 초점을 둘 곳. 없으면 창 안 첫 칸. */
  initialFocus?: () => HTMLElement | null;
}

/** 창 모양(4판)을 Modal과 ConfirmDialog가 같이 쓴다. */
export const dialogClass =
  "dialog fixed top-1/2 left-1/2 z-50 flex max-h-[85vh] flex-col rounded-dialog bg-surface shadow-dialog focus-visible:outline-none";
export const overlayClass = "overlay fixed inset-0 z-40 bg-scrim";
export const dialogTitleClass = "text-[19px] leading-snug font-extrabold tracking-[-0.02em] text-balance";
/** 본문은 창 안에서 스크롤하고, 버튼 줄은 그 밖에 두어 화면이 낮아도 보이게 한다. */
export const dialogBodyClass = "min-h-0 overflow-y-auto overscroll-contain px-6 pt-2 pb-5 text-[14.5px] leading-[1.6] text-ink2";
export const dialogFooterClass = "flex shrink-0 justify-end gap-2 px-5 pt-3.5 pb-[18px]";

/** 일반 창. Esc·바깥 누르기로 닫히고, 닫히면 연 버튼으로 초점이 돌아간다. */
export function Modal({ open, onOpenChange, title, description, children, footer, className, closeButton = false, restoreFocus, initialFocus }: ModalProps) {
  const opener = useOpener();
  const host = usePortalHost();
  const putAway = usePutAway();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal container={host}>
        <Dialog.Overlay className={overlayClass} />
        <Dialog.Content
          className={cn(dialogClass, "w-[min(92vw,30rem)]", className)}
          {...(description ? {} : { "aria-describedby": undefined })}
          onOpenAutoFocus={(e) => {
            opener.see();
            const el = initialFocus?.();
            if (el) {
              e.preventDefault();
              el.focus();
            }
          }}
          onCloseAutoFocus={(e) => {
            if (putAway()) e.preventDefault();
            else if (restoreFocus) {
              e.preventDefault();
              restoreFocus();
            } else opener.back(e);
          }}
        >
          <div className={cn("flex shrink-0 items-start justify-between gap-3 pt-5 pb-1 pl-6", closeButton ? "pr-4" : "pr-6")}>
            <Dialog.Title className={cn(dialogTitleClass, "text-forest")}>{title}</Dialog.Title>
            {closeButton && (
              <Dialog.Close asChild>
                <IconButton icon="x" label="닫기" className="-mt-1.5" />
              </Dialog.Close>
            )}
          </div>
          <div className={dialogBodyClass}>
            {description && <Dialog.Description className="text-mut">{description}</Dialog.Description>}
            {children && <div className={cn(description && "mt-4")}>{children}</div>}
          </div>
          {footer && <div className={dialogFooterClass}>{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

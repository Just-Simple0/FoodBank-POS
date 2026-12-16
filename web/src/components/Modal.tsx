import { Dialog } from "radix-ui";
import type { ReactNode } from "react";
import { cn } from "../lib/cn";

export interface ModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  /** 아래쪽 버튼 줄. */
  footer?: ReactNode;
  className?: string;
}

/** 일반 모달. Esc·바깥 누르기로 닫히고, 닫히면 연 버튼으로 초점이 돌아간다. */
export function Modal({ open, onOpenChange, title, description, children, footer, className }: ModalProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay fixed inset-0 z-40 bg-ink/35" />
        <Dialog.Content
          className={cn(
            "dialog fixed top-1/2 left-1/2 z-50 w-[min(92vw,30rem)] rounded-panel bg-paper p-6 shadow-[0_12px_40px_-12px_rgb(27_35_30/0.35)]",
            "max-h-[85vh] overflow-y-auto overscroll-contain",
            className,
          )}
          {...(description ? {} : { "aria-describedby": undefined })}
        >
          <Dialog.Title className="text-lg font-bold">{title}</Dialog.Title>
          {description && <Dialog.Description className="mt-2 text-ink-soft">{description}</Dialog.Description>}
          {children && <div className="mt-4">{children}</div>}
          {footer && <div className="mt-6 flex justify-end gap-2">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

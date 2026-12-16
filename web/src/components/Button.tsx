import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "../lib/cn";

type Variant = "primary" | "secondary" | "danger" | "ghost";
type Size = "md" | "sm";

const variants: Record<Variant, string> = {
  primary: "bg-leaf text-white hover:bg-leaf-strong",
  secondary: "bg-paper text-ink border border-line hover:bg-husk",
  danger: "bg-danger text-white hover:bg-danger-strong",
  ghost: "text-ink-soft hover:bg-husk hover:text-ink",
};

const sizes: Record<Size, string> = {
  md: "h-10 px-4 text-[15px]",
  sm: "h-8 px-3 text-sm",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  /** 처리 중. 누를 수 없고 글자 옆에 진행 표시가 붙는다. */
  pending?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", pending = false, disabled, className, children, type = "button", onClick, ...rest },
  ref,
) {
  // 처리 중에는 disabled 대신 aria-disabled로 막는다. disabled로 바꾸면 초점이 버튼에서 빠져 키보드로 이어 쓰기 어렵다.
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled}
      aria-disabled={pending || undefined}
      aria-busy={pending || undefined}
      onClick={(e) => {
        if (pending) {
          e.preventDefault();
          return;
        }
        onClick?.(e);
      }}
      className={cn(
        "inline-flex shrink-0 items-center justify-center gap-2 rounded-ctl font-semibold whitespace-nowrap select-none",
        "transition-[background-color,color,transform] duration-150 ease-out-quick active:scale-[0.97]",
        "disabled:opacity-55 disabled:active:scale-100 aria-disabled:opacity-70 aria-disabled:active:scale-100",
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {pending && <Spinner />}
      {children}
    </button>
  );
});

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent", className)}
    />
  );
}

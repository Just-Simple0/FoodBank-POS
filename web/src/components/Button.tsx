import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "../lib/cn";
import { Icon, type IconName } from "./Icon";
import { ariaKeys, Kbd } from "./Kbd";

/**
 * 4판 단추. 테두리 없이 바탕색만 둔다(키보드 초점 테두리 한 줄만 보이게).
 * - primary: 숲색. 한 화면에 하나만.
 * - secondary: 옅은 회색(입력 칸의 옅은 초록과 다른 색).
 * - danger: 빨강으로 채움(되돌릴 수 없는 일의 확인 단추).
 * - danger-soft: 옅은 빨강(줄 빼기처럼 작은 지우기).
 * - quiet: 바탕 없이 솔색 글자(엑셀로 받기, 되돌리기 등).
 */
export type ButtonVariant = "primary" | "secondary" | "danger" | "danger-soft" | "quiet";
type Size = "md" | "sm" | "lg";

const variants: Record<ButtonVariant, string> = {
  primary: "bg-forest text-on hover:bg-forest3 active:bg-forest4",
  secondary: "bg-btn text-forest hover:bg-btnh active:bg-btnp",
  danger: "bg-red text-on hover:bg-red2",
  "danger-soft": "bg-redbg text-red hover:bg-redh",
  quiet: "bg-transparent text-pine hover:bg-fill",
};

/** 처리 중에 글자를 가린 단추의 도는 표시 색(위의 글자 색과 같게). */
const spinnerColor: Record<ButtonVariant, string> = {
  primary: "text-on",
  secondary: "text-forest",
  danger: "text-on",
  "danger-soft": "text-red",
  quiet: "text-pine",
};

const sizes: Record<Size, string> = {
  md: "h-10.5 touch:h-11 gap-[7px] rounded-ctl px-4 text-[14.5px]",
  sm: "h-8.5 touch:h-11 gap-1.5 rounded-ctl-sm px-3 text-[13.5px]",
  lg: "h-14.5 gap-2 rounded-ctl-lg px-6 text-[17px]",
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: Size;
  /** 글자 앞 아이콘. 처리 중에는 도는 표시로 바뀐다. */
  icon?: IconName;
  /** 단축키 꼬리표(예: ["Ctrl", "Enter"]). 글자 뒤에 보이고 aria-keyshortcuts로도 알린다. 키 처리는 화면이 따로 한다. */
  keys?: readonly string[];
  /** 처리 중. 누를 수 없고 도는 표시가 보인다. 옆 단추가 밀리지 않게 폭은 그대로다(아이콘 → 키 꼬리표 → 글자 자리 차례로 있는 곳에 돈다). */
  pending?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", icon, keys, pending = false, disabled, className, children, type = "button", onClick, ...rest },
  ref,
) {
  const dark = variant === "primary" || variant === "danger";
  const iconSize = size === "sm" ? 16 : 18;
  /** 아이콘도 키 꼬리표도 없는 단추는 글자를 가리고(이름은 남는다) 그 위에서 돈다. */
  const overText = pending && !icon && !keys?.length;
  /** 키 꼬리표 자리에서 돈다. 꼬리표를 숨기는 태블릿에서는 그 자리가 없어 글자 위에서 돈다. */
  const overKeys = pending && !icon && !!keys?.length;
  // 처리 중에는 disabled 대신 aria-disabled로 막는다. disabled로 바꾸면 초점이 버튼에서 빠져 키보드로 이어 쓰기 어렵다.
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled}
      aria-disabled={pending || undefined}
      aria-busy={pending || undefined}
      aria-keyshortcuts={keys?.length ? ariaKeys(keys) : undefined}
      onClick={(e) => {
        if (pending) {
          e.preventDefault();
          return;
        }
        onClick?.(e);
      }}
      className={cn(
        "inline-flex shrink-0 items-center justify-center font-bold whitespace-nowrap select-none",
        // 마우스로 누를 때만 살짝 줄어든다. 키보드로 누를 때(초점 테두리가 보일 때)와 움직임 줄이기 설정에서는 움직이지 않는다.
        "transition-[background-color,color,transform] duration-150 ease-out-quick motion-safe:active:not-focus-visible:scale-[0.97]",
        variants[variant],
        sizes[size],
        variant === "quiet" && (size === "sm" ? "px-2" : "px-2.5"),
        "disabled:bg-off disabled:text-dis disabled:scale-100 aria-disabled:scale-100",
        overText && "relative text-transparent!",
        overKeys && "relative touch:text-transparent!",
        className,
      )}
      {...rest}
    >
      {icon && (pending ? <Spinner className={size === "sm" ? undefined : "size-4.5!"} /> : <Icon name={icon} size={iconSize} />)}
      {children}
      {keys?.length ? (
        overKeys ? (
          <span className="relative ml-0.5 inline-flex touch:absolute touch:inset-0 touch:ml-0">
            <Kbd keys={keys} onDark={dark && !disabled} className="invisible" />
            <Spinner className={cn("absolute inset-0 m-auto", spinnerColor[variant])} />
          </span>
        ) : (
          <Kbd keys={keys} onDark={dark && !disabled} className="ml-0.5" />
        )
      ) : null}
      {overText && <Spinner className={cn("absolute inset-0 m-auto", spinnerColor[variant])} />}
    </button>
  );
});

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block size-4 shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent", className)}
    />
  );
}

/** 아이콘만 있는 단추(줄 고치기·빼기, 닫기 등). 이름표(label)는 꼭 단다. */
export const IconButton = forwardRef<
  HTMLButtonElement,
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { icon: IconName; label: string; size?: "md" | "sm"; tone?: "default" | "on-dark" }
>(function IconButton({ icon, label, size = "md", tone = "default", className, type = "button", ...rest }, ref) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-ctl-sm transition-colors duration-150 ease-out",
        // 작은 단추는 손가락으로 쓸 때 모양은 그대로 두고 누르는 자리만 44px로 넓힌다. 그래서 absolute나 relative인 단추에만 쓴다.
        size === "sm" ? "size-7 touch:after:absolute touch:after:-inset-2" : "size-9.5 touch:size-11",
        tone === "on-dark" ? "text-on hover:bg-on/15" : "text-mut hover:bg-fill hover:text-forest",
        "disabled:text-dis disabled:hover:bg-transparent",
        className,
      )}
      {...rest}
    >
      <Icon name={icon} size={18} />
    </button>
  );
});

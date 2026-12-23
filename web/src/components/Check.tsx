import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, type InputHTMLAttributes, type ReactNode } from "react";
import { cn } from "../lib/cn";
import { Icon } from "./Icon";

/** 고르기 네모(4판). 글이 있으면 글을 눌러도 바뀐다. 글이 없으면(표 줄) aria-label을 단다. some은 모두 고르기에서 일부만 골랐을 때의 가로줄. */
export const Checkbox = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { children?: ReactNode; some?: boolean }>(function Checkbox(
  { children, className, disabled, some = false, ...rest },
  ref,
) {
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input.current!);
  // 속성으로는 줄 수 없고, 누르면 브라우저가 풀어 버려서 그릴 때마다 맞춘다.
  useLayoutEffect(() => {
    input.current!.indeterminate = some;
  });
  return (
    <label className={cn("inline-flex items-center gap-[9px] align-middle touch:min-h-11 touch:min-w-11", disabled ? "cursor-not-allowed text-dis" : "cursor-pointer", className)}>
      <span className="relative inline-flex size-[22px] shrink-0">
        <input
          ref={input}
          type="checkbox"
          disabled={disabled}
          className="peer size-full appearance-none rounded-tag bg-fill shadow-[inset_0_0_0_1.5px_var(--under)] transition-colors duration-150 ease-out checked:bg-pine checked:shadow-none indeterminate:bg-pine indeterminate:shadow-none disabled:opacity-50"
          {...rest}
        />
        <Icon name="check" size={14} className="pointer-events-none absolute inset-0 m-auto text-on opacity-0 peer-checked:opacity-100" />
        <Icon name="minus" size={14} className="pointer-events-none absolute inset-0 m-auto text-on opacity-0 peer-indeterminate:opacity-100" />
      </span>
      {children}
    </label>
  );
});

/** 켜고 끄기(4판). 누르는 즉시 바뀌는 설정에만 쓴다. */
export const Switch = forwardRef<HTMLButtonElement, { checked: boolean; onChange: (on: boolean) => void; children: ReactNode; disabled?: boolean; className?: string }>(
  function Switch({ checked, onChange, children, disabled, className }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn("inline-flex items-center gap-2.5 rounded-ctl-sm align-middle text-left touch:min-h-11 disabled:text-dis", className)}
      >
        <span aria-hidden className={cn("relative inline-block h-[26px] w-[42px] shrink-0 rounded-full transition-colors duration-150 ease-out", checked ? "bg-pine" : "bg-dis2")}>
          <span
            className={cn(
              "absolute top-[3px] left-[3px] size-5 rounded-full bg-surface shadow-card transition-transform duration-150 ease-out-quick",
              checked && "translate-x-4",
            )}
          />
        </span>
        {children}
      </button>
    );
  },
);

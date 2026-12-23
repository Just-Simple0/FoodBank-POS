import { useId, type ReactNode } from "react";
import { cn } from "../lib/cn";

/**
 * 몇 개 중 하나 고르기(4판): 옅은 초록 바탕 위에 고른 칸만 흰 바탕. 라디오 묶음이라 ←→로 옮긴다.
 * 칸 이름표가 보여야 하면 label, 화면에 따로 제목이 있거나 거르기 줄이면 hideLabel.
 */
export function Segmented<T extends string>({
  label,
  hideLabel = false,
  labelExtra,
  value,
  options,
  onChange,
  full = false,
  disabled = false,
  className,
}: {
  label: string;
  hideLabel?: boolean;
  /** 이름표 옆 꼬리표(예: "승인 요청"). */
  labelExtra?: ReactNode;
  value: T;
  options: readonly { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  /** 줄 너비를 채우고 칸을 똑같이 나눈다(판 안의 칸). */
  full?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const group = useId();
  return (
    <div role="radiogroup" aria-labelledby={`${group}-label`} className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <span className={hideLabel ? "sr-only" : "flex items-baseline gap-1.5 text-[13.5px] font-bold"}>
        <span id={`${group}-label`}>{label}</span>
        {labelExtra}
      </span>
      <div className={cn("gap-0.5 rounded-note bg-fillh p-1", full ? "flex h-11.5" : "inline-flex self-start")}>
        {options.map((o) => (
          <label
            key={o.value}
            className={cn(
              "relative flex cursor-pointer items-center justify-center rounded-ctl-sm px-3.5 py-[7px] text-[15px] whitespace-nowrap select-none",
              "transition-[background-color,color] duration-150 ease-out has-focus-visible:outline-[2.5px] has-focus-visible:outline-offset-1 has-focus-visible:outline-pine",
              full && "min-w-0 flex-1 px-1.5",
              value === o.value ? "bg-surface font-extrabold text-forest shadow-card" : "font-semibold text-mut hover:text-forest",
              disabled && "cursor-not-allowed text-dis hover:text-dis",
            )}
          >
            <input type="radio" name={group} value={o.value} checked={value === o.value} disabled={disabled} onChange={() => onChange(o.value)} className="sr-only" />
            {o.label}
          </label>
        ))}
      </div>
    </div>
  );
}

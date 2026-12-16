import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

export function inputClass(invalid: boolean, extra?: string) {
  return cn(
    "h-10 w-full rounded-ctl border bg-paper px-3 text-[15px] text-ink placeholder:text-ink-faint",
    "transition-[border-color] duration-150 ease-out focus-visible:border-leaf",
    invalid ? "border-danger" : "border-line hover:border-ink-faint",
    extra,
  );
}

/** 이름표 + 입력칸 + 오류. 오류는 입력칸 바로 아래에. */
export function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1.5 flex items-baseline gap-2 text-sm font-semibold">
        {label}
        {hint && " "}
        {hint && <span className="font-medium text-ink-faint">{hint}</span>}
      </label>
      {children}
      {error && (
        <p id={`${id}-error`} className="mt-1.5 text-sm font-medium text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

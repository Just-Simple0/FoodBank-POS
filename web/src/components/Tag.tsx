import type { ReactNode } from "react";
import { cn } from "../lib/cn";

type Tone = "grain" | "leaf" | "neutral" | "danger";

const tones: Record<Tone, string> = {
  grain: "bg-grain text-grain-ink",
  leaf: "bg-leaf-soft text-leaf-strong",
  neutral: "bg-husk text-ink-soft",
  danger: "bg-danger-soft text-danger-strong",
};

/** 상태 표시(대기, 사용 중, 해제 등). 글자로 상태를 말하고 색은 거든다. */
export function Tag({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={cn("inline-flex h-6 items-center rounded-full px-2.5 text-[13px] font-semibold whitespace-nowrap", tones[tone])}>
      {children}
    </span>
  );
}

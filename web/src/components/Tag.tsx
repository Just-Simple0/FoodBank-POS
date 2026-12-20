import type { ReactNode } from "react";
import { cn } from "../lib/cn";

/**
 * 상태 꼬리표(4판). 글자로 상태를 말하고 색은 거든다. 상태 색은 어디서나 같은 뜻이다.
 * - neutral: 기본(중단, 제외 등)
 * - green: 좋은 상태(지원, 받음, 승인)
 * - yellow: 기다림·확인할 것(이번 달 받음, 대기)
 * - orange: 주의
 * - red: 오류·막힘(한도 넘음, 잠김, 거부)
 * - dark: 숲색으로 채움(책임자 표시)
 * - alert: 당근색으로 채움(바코드 겹침·없음처럼 바로 손봐야 할 것)
 */
export type TagTone = "neutral" | "green" | "yellow" | "orange" | "red" | "dark" | "alert";

const tones: Record<TagTone, string> = {
  neutral: "bg-chip text-mut",
  green: "bg-mint text-pine",
  yellow: "bg-warnbg text-warn",
  orange: "bg-carrotbg text-carrotink",
  red: "bg-redbg text-red",
  dark: "bg-forest text-on",
  alert: "bg-carrot text-ink",
};

export function Tag({ tone = "neutral", children, className }: { tone?: TagTone; children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-tag px-[9px] py-[5px] text-[12.5px] leading-none font-bold whitespace-nowrap",
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

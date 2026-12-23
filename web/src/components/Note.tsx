import type { ReactNode } from "react";
import { cn } from "../lib/cn";
import { Icon, type IconName } from "./Icon";

type Tone = "neutral" | "green" | "yellow" | "red";

const tones: Record<Tone, string> = {
  neutral: "bg-chip text-ink",
  green: "bg-mint text-forest",
  yellow: "bg-warnbg text-warn",
  red: "bg-redbg text-red",
};

/**
 * 안내 띠(4판): 아이콘 + 한두 줄. 색은 꼬리표와 같은 뜻(초록 안내, 노랑 확인할 것, 빨강 문제).
 * data-band: 목록 위의 띠면 옆 판을 여닫을 때 목록과 함께 줄고 는다(SidePanel.tsx의 moveList).
 * 글 안의 \n은 줄바꿈으로 둔다. role은 부르는 쪽이 정한다(바뀌어 알려야 하면 "status"나 "alert").
 */
export function Note({
  tone = "neutral",
  icon,
  children,
  className,
  role,
}: {
  tone?: Tone;
  icon?: IconName;
  children: ReactNode;
  className?: string;
  role?: "status" | "alert";
}) {
  return (
    <div role={role} data-band className={cn("flex items-start gap-2.5 rounded-note px-3.5 py-3 text-[14px]", tones[tone], className)}>
      <Icon name={icon ?? (tone === "yellow" || tone === "red" ? "alert" : "info")} className="mt-px" />
      <div className="keep-lines min-w-0">{children}</div>
    </div>
  );
}

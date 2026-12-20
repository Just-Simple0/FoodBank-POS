import type { ReactNode } from "react";
import { cn } from "../lib/cn";
import { GiftBox } from "./Icon";

/**
 * 비어 있을 때(4판): 선으로 그린 선물 상자, 무엇이 비었는지 한 줄, 다음에 할 일. 할 일이 있으면 단추 하나만.
 * 글 안의 \n은 줄바꿈으로 둔다(시안의 줄나눔).
 */
export function EmptyState({ title, children, action, className }: { title: ReactNode; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center gap-2 px-6 py-[34px] text-center", className)}>
      <GiftBox size={44} outline />
      <p className="keep-lines text-[17px] font-bold text-forest">{title}</p>
      {children && <div className="keep-lines max-w-[340px] text-[14px] text-mut">{children}</div>}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

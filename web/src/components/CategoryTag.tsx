import { cn } from "../lib/cn";
import { categoryColor } from "../lib/category";

/** 분류 꼬리표(4판): 진열 라벨처럼 왼쪽에 분류 색 띠. */
export function CategoryTag({ name, className }: { name: string; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 max-w-full align-middle items-center gap-[7px] overflow-hidden rounded-key bg-surface pr-[9px] text-[12.5px] font-bold whitespace-nowrap shadow-[inset_0_0_0_1px_var(--line)]",
        className,
      )}
    >
      <span aria-hidden className="w-1.5 shrink-0 self-stretch" style={{ background: categoryColor(name) }} />
      <span className="truncate">{name.trim() || "분류 없음"}</span>
    </span>
  );
}

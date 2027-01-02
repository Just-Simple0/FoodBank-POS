import { cn } from "../lib/cn";

/** 분류 꼬리표(4판): 이름만. 담은 물품에서는 진열 라벨처럼 왼쪽에 점수 상자와 같은 색 띠(color)를 둔다. */
export function CategoryTag({ name, color, className }: { name: string; color?: string; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 max-w-full align-middle items-center gap-[7px] overflow-hidden rounded-key bg-surface pr-[9px] text-[12.5px] font-bold whitespace-nowrap shadow-[inset_0_0_0_1px_var(--line)]",
        !color && "pl-[9px]",
        className,
      )}
    >
      {color && <span aria-hidden className="w-1.5 shrink-0 self-stretch" style={{ background: color }} />}
      <span className="truncate">{name.trim() || "분류 없음"}</span>
    </span>
  );
}

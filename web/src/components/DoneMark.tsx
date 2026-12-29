import { cn } from "../lib/cn";
import { Icon } from "./Icon";

/** 일이 끝났다는 둥근 확인 표시(PC 등록). 한 번 그려진다. */
export function DoneMark({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn("tick flex size-16 items-center justify-center rounded-full bg-mint text-pine", className)}>
      <Icon name="check" size={34} />
    </span>
  );
}

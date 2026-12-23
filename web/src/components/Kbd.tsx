import { cn } from "../lib/cn";

/** 화면에 적는 키 이름 → aria-keyshortcuts 값. */
const ARIA_KEY: Record<string, string> = { Ctrl: "Control", Esc: "Escape", "↑": "ArrowUp", "↓": "ArrowDown", "←": "ArrowLeft", "→": "ArrowRight" };

/** 단축키 묶음(예: ["Ctrl", "Enter"])을 aria-keyshortcuts 값으로. */
export function ariaKeys(keys: readonly string[]): string {
  return keys.map((k) => ARIA_KEY[k] ?? k).join("+");
}

/**
 * 키 모양 꼬리표. 글자로 보이기만 하고 화면 읽기 프로그램에는 숨긴다(단추에는 aria-keyshortcuts로 알린다).
 * 손가락으로 쓰는 기기에서는 숨긴다. 키 안내만 있는 글은 감싼 곳도 touch:hidden으로 함께 숨긴다.
 * onDark: 진한 바탕(주 단추 등) 위.
 */
export function Kbd({ keys, onDark = false, className }: { keys: readonly string[]; onDark?: boolean; className?: string }) {
  return (
    <span aria-hidden className={cn("inline-flex shrink-0 whitespace-nowrap touch:hidden", className)}>
      {keys.map((k) => (
        <kbd
          key={k}
          className={cn(
            "ml-[3px] inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-key border px-1.5 text-[11.5px] leading-none font-semibold",
            onDark ? "border-on-line bg-transparent text-on" : "border-line3 bg-surface text-mut shadow-[inset_0_-2px_0_var(--btnh)]",
          )}
        >
          {k}
        </kbd>
      ))}
    </span>
  );
}

import { createContext, useContext, useId, type PointerEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { Icon, GiftBox } from "../../components/Icon";
import { RollingNumber } from "../../components/RollingNumber";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import { rem } from "../../lib/textSize";
import { changeOf } from "../stats/StatCards";

/** 카드가 놓인 자리에서 받는 것: 손잡이를 잡는 일과, 켠 카드가 있어 조금 낮아진 자리인지. */
export const SlotContext = createContext<{ onGrip?: (e: PointerEvent<HTMLElement>) => void; compact: boolean }>({ compact: false });
export const useCompact = () => useContext(SlotContext).compact;

const MOVE_KEYS = "Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown";

/**
 * 오늘 화면의 카드(4판). 제목의 링크가 카드 전체를 덮어 어디를 눌러도 그 탭으로 간다.
 * 카드 안에서 따로 누를 것(손잡이, 표로 보기)은 덮개 위(relative z-[1])에 둔다.
 * 갈 곳이 없는 카드는 Alt+화살표로 옮길 수 있게 카드 자체가 초점을 받는다.
 */
export function Card({ title, to, go, busy, small = false, children }: { title: string; to?: string; go?: string; busy?: boolean; small?: boolean; children: ReactNode }) {
  const id = useId();
  const { onGrip, compact } = useContext(SlotContext);
  return (
    <section
      aria-labelledby={id}
      aria-busy={busy || undefined}
      {...(to ? {} : { tabIndex: 0, "aria-keyshortcuts": MOVE_KEYS })}
      className={cn(
        "relative flex min-w-0 flex-1 flex-col rounded-panel bg-surface shadow-card transition-shadow duration-150 ease-out",
        to && "[@media(hover:hover)_and_(pointer:fine)]:hover:shadow-float",
        small ? "gap-1.5 px-[22px] py-3.5" : compact ? "gap-2.5 px-[26px] py-4" : "gap-3 px-[26px] py-5",
      )}
    >
      <header className="flex items-center justify-between gap-2">
        <div className="-ml-3 flex min-w-0 items-center gap-1.5">
          <Grip onPointerDown={onGrip} />
          <h2 id={id} className={cn("truncate font-extrabold text-forest", small ? "text-[16px]" : "text-[18px]")}>
            {to ? (
              // 손잡이를 휙 끌면 들린 카드 밑에서 이 링크가 손에 닿는다. 브라우저의 링크 끌기가 시작되면 카드 옮기기가 취소된다.
              <Link to={to} draggable={false} className="stretch" aria-keyshortcuts={MOVE_KEYS}>
                {title}
              </Link>
            ) : (
              title
            )}
          </h2>
        </div>
        {go && (
          <span aria-hidden className="flex shrink-0 items-center gap-0.5 text-[13.5px] font-semibold text-mut">
            {go}
            <Icon name="right" size={16} />
          </span>
        )}
      </header>
      {children}
    </section>
  );
}

/** 끌어 옮기는 손잡이. 마우스·손가락으로만 쓴다. 키보드는 카드를 고른 채 Alt+화살표. */
function Grip({ onPointerDown }: { onPointerDown?: (e: PointerEvent<HTMLElement>) => void }) {
  return (
    <span
      aria-hidden
      data-grip
      title="끌어서 자리 옮기기"
      onPointerDown={onPointerDown}
      className="relative z-[1] flex h-8 w-6 touch:after:absolute touch:after:-inset-x-2.5 touch:after:-inset-y-1.5 shrink-0 cursor-grab touch-none items-center justify-center rounded-key text-mut2 transition-colors duration-150 ease-out select-none hover:bg-fill hover:text-pine active:cursor-grabbing"
    >
      <svg width={rem(12)} height={rem(18)} viewBox="0 0 12 18" fill="currentColor">
        {[3, 9].map((x) => [3, 9, 15].map((y) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.6" />))}
      </svg>
    </span>
  );
}

/** 큰 숫자 줄. 알림 카드는 조금 작게(sm). */
export function Big({ value, unit, size = "lg", children }: { value: number; unit: string; size?: "lg" | "sm" | "xs"; children?: ReactNode }) {
  const compact = useCompact();
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-1">
      <p className="flex items-baseline gap-1.5 whitespace-nowrap">
        <b
          className={cn(
            "num relative leading-[1.1] font-extrabold tracking-[-0.03em]",
            size === "lg" ? (compact ? "text-[44px]" : "text-[52px]") : size === "sm" ? "text-[40px]" : "text-[32px]",
          )}
        >
          <RollingNumber value={value} enter />
        </b>
        <span className={cn("font-bold text-ink2", size === "xs" ? "text-[16px]" : "text-[20px]")}>{unit}</span>
      </p>
      {children}
    </div>
  );
}

export function Chip({ tone = "neutral", children }: { tone?: "neutral" | "green" | "yellow" | "red"; children: ReactNode }) {
  return (
    <span
      className={cn(
        "num ml-2 inline-flex min-h-7 items-center gap-1 self-center rounded-ctl-sm px-3 py-1 text-[13.5px] leading-tight font-bold",
        { neutral: "bg-chip text-mut", green: "bg-mint text-pine", yellow: "bg-warnbg2 text-warn", red: "bg-redbg text-red" }[tone],
      )}
    >
      {children}
    </span>
  );
}

/** 앞 영업일과 견준 한마디. 앞 값이 0이면 몇 %인지 말할 수 없어 뺀다. */
export function Versus({ now, prev, unit }: { now: number; prev: number; unit: string }) {
  const c = changeOf(now, prev);
  if (c.kind === "same") return <Chip>변동 없음</Chip>;
  return (
    <Chip tone={c.kind === "up" ? "green" : "red"}>
      <Icon name={c.kind} size={14} />
      <span>
        이전 대비 {formatCount(c.diff)}
        {unit}
        {prev !== 0 && `(${c.pct}%)`} {c.kind === "up" ? "늘었어요" : "줄었어요"}
      </span>
    </Chip>
  );
}

export function Sub({ children }: { children: ReactNode }) {
  return <p className="text-[13.5px] text-mut">{children}</p>;
}

/** 빈 카드: 무엇을 하면 채워지는지 한 줄. */
export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2.5 text-center">
      <GiftBox size={36} outline />
      <p className="max-w-[380px] text-[14.5px] leading-[1.55] text-mut">{children}</p>
    </div>
  );
}

/** 불러오는 중의 회색 자리. */
export function Bone({ className, label = false }: { className?: string; label?: boolean }) {
  return <div className={cn("animate-pulse rounded-tag bg-surface2", className)}>{label && <span className="sr-only">불러오는 중…</span>}</div>;
}

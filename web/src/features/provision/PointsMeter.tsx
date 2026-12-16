import { cn } from "../../lib/cn";
import { formatPoints, POINT_LIMIT } from "../../lib/points";

/**
 * 점수 막대: 30칸, 한 칸이 1점. 0.5점은 칸 절반. 다섯 칸마다 틈을 두어 세기 쉽게.
 * floor가 있으면(교환) 원래 합계 자리에 눈금을 그린다.
 */
export function PointsMeter({ total, floor, label = "합계 점수" }: { total: number; floor?: number; label?: string }) {
  const over = total > POINT_LIMIT;
  const below = floor !== undefined && total < floor;
  const remaining = POINT_LIMIT - total;
  return (
    <div className="min-w-0">
      <div className="flex items-baseline gap-2">
        <span className={cn("num text-[34px] leading-none font-bold tracking-tight", over ? "text-danger" : "text-ink")}>
          {formatPoints(total)}
        </span>
        <span className="num text-[15px] font-semibold text-ink-soft">/ {POINT_LIMIT}점</span>
        <span className={cn("num ml-auto text-sm font-semibold", over ? "text-danger" : "text-ink-soft")}>
          {over ? `${formatPoints(-remaining)}점 넘음` : `남은 점수 ${formatPoints(remaining)}점`}
        </span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={POINT_LIMIT}
        aria-valuenow={Math.min(total, POINT_LIMIT)}
        aria-valuetext={[
          `${formatPoints(total)}점`,
          over ? `${POINT_LIMIT}점 넘음` : null,
          floor !== undefined ? `원래 ${formatPoints(floor)}점` : null,
        ]
          .filter(Boolean)
          .join(", ")}
        className="relative mt-2.5 flex h-3.5 gap-[3px]"
      >
        {Array.from({ length: POINT_LIMIT }, (_, i) => {
          const fill = Math.max(0, Math.min(1, total - i));
          const mark = floor !== undefined && floor > i && floor <= i + 1 ? floor - i : null;
          return (
            <span key={i} className={cn("relative flex-1", i % 5 === 4 && i < POINT_LIMIT - 1 && "mr-1.5")}>
              <span className="absolute inset-0 overflow-hidden rounded-[3px] bg-track">
                {fill > 0 && (
                  <span
                    className={cn("absolute inset-y-0 left-0", over ? "bg-danger" : below ? "bg-grain-ink" : "bg-leaf")}
                    style={{ width: `${fill * 100}%` }}
                  />
                )}
              </span>
              {mark !== null && (
                <span
                  aria-hidden
                  className="absolute -inset-y-1 w-0.5 rounded-full bg-ink"
                  style={{ left: `calc(${mark * 100}% - 1px)` }}
                />
              )}
            </span>
          );
        })}
      </div>
    </div>
  );
}

import type { ReactNode } from "react";
import { PointBox, PointLegend, type PointPart } from "../../components/PointBox";
import { RollingNumber } from "../../components/RollingNumber";
import { Tag } from "../../components/Tag";
import { categoryColor } from "../../lib/category";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import { formatPoints, fromTenths, POINT_LIMIT, toTenths } from "../../lib/points";
import type { LimitChip } from "./limits";

/** 오른쪽 점수 상자: 합계 / 30점, 남은(넘은) 점수, 30칸. original이 있으면(교환) 원래 합계와 견준다. */
export function ScoreCard({ total, parts, original, ghost = false }: { total: number; parts: readonly PointPart[]; original?: number; ghost?: boolean }) {
  const over = total > POINT_LIMIT;
  const rest = fromTenths(Math.abs(POINT_LIMIT * 10 - toTenths(total)));
  let compare: ReactNode = null;
  if (original !== undefined) {
    const diff = fromTenths(toTenths(total) - toTenths(original));
    compare = (
      <p className="num flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[14px]">
        <span>
          원래 <b>{formatPoints(original)}점</b>
        </span>
        <span aria-hidden className="text-mut">
          →
        </span>
        <span>
          교환 <b>{formatPoints(total)}점</b>
        </span>
        <Tag tone={diff < 0 ? "red" : diff > 0 ? "green" : "neutral"}>{diffText(diff)}</Tag>
      </p>
    );
  }
  return (
    <div className={cn("flex flex-col gap-3 rounded-panel bg-surface p-[18px] shadow-card", ghost && "opacity-55")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={cn("num relative text-[40px] leading-none font-extrabold tracking-[-0.03em] transition-colors duration-150 ease-out", over ? "text-red" : "text-forest")}>
          <RollingNumber value={total} quick />
          <small className="text-[16px] font-semibold tracking-normal text-mut"> / {POINT_LIMIT}점</small>
        </p>
        {!ghost && (
          <Tag tone={over ? "red" : "green"} className="num">
            {formatPoints(rest)}점 {over ? "넘음" : "남음"}
          </Tag>
        )}
      </div>
      <PointBox parts={parts} original={original} label={original === undefined ? "합계 점수" : "교환 후 합계 점수"} />
      {/* 첫 물품을 담을 때 아래 칸들이 밀려 내려가지 않게, 분류 글 한 줄의 자리를 비워 둔다. */}
      {compare ?? (
        <div className="min-h-[19px]">
          <PointLegend parts={parts} />
        </div>
      )}
      {compare && parts.some((p) => p.over) && <PointLegend parts={parts} />}
    </div>
  );
}

/** '차액 +3점' */
export const diffText = (diff: number) => `차액 ${diff > 0 ? "+" : ""}${formatPoints(diff)}점`;

/**
 * 담은 분류의 한도: 넘으면 빨갛게 바뀌지만 막지 않고, 기록할 때 한 번 묻는다. 몇 개 넘었는지는 점수 상자의 분류 글에 있다.
 * 담고 뺄 때마다 줄이 늘고 줄어, 다른 칸이 밀리지 않게 기둥의 맨 아래(비고 다음)에 둔다.
 */
export function LimitChips({ chips }: { chips: readonly LimitChip[] }) {
  if (chips.length === 0) return null;
  return (
    <ul aria-label="분류 한도" className="flex flex-wrap gap-1.5">
      {chips.map((c) => {
        const over = c.count - c.limit;
        return (
          <li
            key={c.key}
            className={cn(
              "num inline-flex items-center gap-1.5 rounded-ctl-sm px-2.5 py-1.5 text-[13px] transition-colors duration-150 ease-out",
              over > 0 ? "bg-redbg text-red" : "bg-surface shadow-card",
            )}
          >
            <span aria-hidden className="size-[9px] rounded-[3px]" style={{ background: categoryColor(c.category) }} />
            <span>
              {c.category}
              {c.price !== undefined && ` ${formatPoints(c.price)}점짜리`} <b>{formatCount(c.count)}</b> / {c.limit}개
              {over > 0 && <span className="sr-only">{` · ${formatCount(over)}개 넘음`}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

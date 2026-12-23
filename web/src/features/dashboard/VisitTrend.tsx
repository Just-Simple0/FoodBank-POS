import { lazy, Suspense, useRef, type CSSProperties } from "react";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import { dayWithWeekday, shortDay } from "../stats/periods";

export interface VisitPoint {
  day: string;
  visitors: number;
}

export const noVisits = (data: VisitPoint[]) => data.every((p) => p.visitors === 0);

/** 최근 10영업일 방문 추이. 같은 자리에서 그래프와 표를 바꿔 본다. */
export function VisitTrend({ data, table }: { data: VisitPoint[]; table: boolean }) {
  const drawn = useRef(false);
  if (table) return <VisitTable data={data} />;
  return (
    <Suspense fallback={null}>
      <TrendChart data={data} drawn={drawn} />
    </Suspense>
  );
}

/**
 * 날마다 한 칸인 표. 좁은 자리에서는 반씩 두 줄(열흘이면 5+5)로 꺾이고, 그래프 자리(110px)보다 커져 카드를 밀지 않게 칸을 낮춘다.
 * 표 모양(display)을 바꾸면 브라우저가 표로 읽어 주지 않아서 role을 다시 적는다. 화면 읽기 프로그램에는 날마다 한 줄이다.
 */
function VisitTable({ data }: { data: VisitPoint[] }) {
  const n = data.length;
  const cols = { "--all": n, "--half": n > 5 ? Math.ceil(n / 2) : n } as CSSProperties;
  return (
    <div className="@container flex min-h-0 flex-1 items-center overflow-y-auto">
      <table role="table" aria-label="최근 영업일 방문 인원" className="block w-full">
        <tbody
          role="rowgroup"
          style={cols}
          className="grid grid-cols-[repeat(var(--half),minmax(0,1fr))] gap-y-1 @min-[580px]:grid-cols-[repeat(var(--all),minmax(0,1fr))]"
        >
          {data.map((p, i) => (
            <tr role="row" key={p.day} className="flex flex-col text-center">
              <th role="rowheader" scope="row" className="num bg-surface2 py-[3px] text-[13px] leading-[18px] font-bold text-mut @min-[580px]:py-1.5">
                <span aria-hidden>{shortDay(p.day)}</span>
                <span className="sr-only">{dayWithWeekday(p.day)}</span>
              </th>
              <td role="cell" className={cn("num py-[3px] text-[16px] leading-[23px] @min-[580px]:py-2", i === data.length - 1 && "font-extrabold text-forest")}>
                {formatCount(p.visitors)}명
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// Recharts는 크니 그래프를 그릴 때만 따로 받는다(첫 화면 숫자가 먼저 뜨게).
const TrendChart = lazy(() => import("./TrendChart"));

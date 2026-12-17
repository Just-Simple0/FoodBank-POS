import { lazy, Suspense } from "react";
import { formatCount } from "../../lib/format";
import { dayWithWeekday } from "../stats/periods";

export interface VisitPoint {
  day: string;
  visitors: number;
}

/**
 * 최근 10영업일 방문 추이(예전 앱의 선 그래프). 축은 없고, 마우스를 올리면 그날 숫자가 보인다.
 * 화면 읽기 프로그램에는 같은 숫자를 표로 준다. 모든 날이 0이면 그래프 대신 안내 문구.
 */
export function VisitTrend({ data }: { data: VisitPoint[] }) {
  if (data.length === 0 || data.every((p) => p.visitors === 0)) {
    return <p className="rounded-ctl bg-husk/60 px-4 py-6 text-center text-sm text-ink-soft">표시할 방문 기록이 없어요.</p>;
  }
  return (
    <figure>
      <Suspense fallback={<div aria-hidden="true" className="h-36" />}>
        <TrendChart data={data} />
      </Suspense>
      <table className="sr-only">
        <caption>최근 영업일 방문 인원</caption>
        <thead>
          <tr>
            <th scope="col">날짜</th>
            <th scope="col">방문 인원</th>
          </tr>
        </thead>
        <tbody>
          {data.map((p) => (
            <tr key={p.day}>
              <td>{dayWithWeekday(p.day)}</td>
              <td>{formatCount(p.visitors)}명</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

// Recharts는 크니 그래프를 그릴 때만 따로 받는다(첫 화면 숫자가 먼저 뜨게).
const TrendChart = lazy(() => import("./TrendChart"));

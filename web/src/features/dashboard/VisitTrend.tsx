import { lazy, Suspense } from "react";
import { formatCount } from "../../lib/format";
import { dayWithWeekday } from "../stats/periods";

export interface VisitPoint {
  day: string;
  visitors: number;
}

/**
 * 최근 10영업일 방문 추이(예전 앱의 선 그래프). 축은 없고, 마우스를 올리면 그날 숫자가 보인다.
 * 키보드·화면 읽기 프로그램으로는 '표로 보기'를 펼쳐 같은 숫자를 본다. 모든 날이 0이면 그래프 대신 안내 문구.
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
      {/* 그래프는 마우스로만 숫자가 보이니, 키보드·화면 읽기 프로그램으로도 같은 숫자를 볼 수 있게 표를 펼친다. */}
      <details className="mt-1 text-sm">
        <summary className="w-fit cursor-pointer rounded-ctl font-semibold text-leaf">표로 보기</summary>
        <table className="mt-2 w-full">
          <caption className="sr-only">최근 영업일 방문 인원</caption>
          <thead className="text-ink-soft">
            <tr>
              <th scope="col" className="py-1 text-left font-medium">
                날짜
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                방문 인원
              </th>
            </tr>
          </thead>
          <tbody>
            {data.map((p) => (
              <tr key={p.day} className="border-t border-line">
                <td className="py-1">{dayWithWeekday(p.day)}</td>
                <td className="num py-1 text-right">{formatCount(p.visitors)}명</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

// Recharts는 크니 그래프를 그릴 때만 따로 받는다(첫 화면 숫자가 먼저 뜨게).
const TrendChart = lazy(() => import("./TrendChart"));

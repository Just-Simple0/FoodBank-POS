import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatCount } from "../../lib/format";
import { dayWithWeekday } from "../stats/periods";
import type { VisitPoint } from "./VisitTrend";

/**
 * 축·눈금 없는 선 그래프(예전 앱과 같음). 숫자는 아래 '표로 보기'가 키보드·화면 읽기 프로그램에 주므로 그림은 숨긴다.
 * 그래서 Recharts의 키보드 접근 층도 꺼서 Tab 순서에 남지 않게 한다.
 * 움직임 효과는 끈다(디자인을 다시 볼 때 같이 정한다).
 */
export default function TrendChart({ data }: { data: VisitPoint[] }) {
  return (
    <div aria-hidden="true" className="h-36">
      <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 320, height: 144 }}>
        <AreaChart data={data} accessibilityLayer={false} margin={{ top: 8, right: 8, bottom: 8, left: 8 }}>
          <defs>
            <linearGradient id="visit-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--color-leaf)" stopOpacity={0.22} />
              <stop offset="100%" stopColor="var(--color-leaf)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <XAxis dataKey="day" hide />
          <YAxis hide domain={[0, "dataMax"]} allowDecimals={false} />
          <Tooltip
            cursor={{ stroke: "var(--color-line)", strokeWidth: 1 }}
            isAnimationActive={false}
            content={TrendTip}
          />
          <Area
            type="monotone"
            dataKey="visitors"
            stroke="var(--color-leaf)"
            strokeWidth={2}
            fill="url(#visit-fill)"
            dot={false}
            activeDot={{ r: 4, fill: "var(--color-leaf)", stroke: "var(--color-paper)", strokeWidth: 2 }}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function TrendTip({ active, payload }: { active?: boolean; payload?: readonly { payload?: unknown }[] }) {
  const p = payload?.[0]?.payload as VisitPoint | undefined;
  if (!active || !p) return null;
  return (
    <div className="rounded-ctl border border-line bg-paper px-3 py-2 text-sm shadow-sm">
      <div className="text-ink-soft">{dayWithWeekday(p.day)}</div>
      <div className="num font-semibold">{formatCount(p.visitors)}명</div>
    </div>
  );
}

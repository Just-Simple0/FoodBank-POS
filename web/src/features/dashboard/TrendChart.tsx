import { useRef, type Key } from "react";
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useEntrance } from "../../components/Curtain";
import { formatCount } from "../../lib/format";
import { canMove, DUR, EASE_MOVE, play } from "../../lib/motion";
import { useTextScale } from "../../lib/textSize";
import { dayWithWeekday, shortDay } from "../stats/periods";
import type { VisitPoint } from "./VisitTrend";

/**
 * 방문 추이 선 그래프(4판): 아래에 날짜, 날마다 점, 마지막 점(기준일)은 크게. 마우스를 올리면 그날 인원이 보인다.
 * 숫자는 '표로 보기'가 키보드·화면 읽기 프로그램에 주므로 그림은 숨기고, Recharts의 키보드 접근 층도 꺼서 Tab 순서에 남지 않게 한다.
 * 높이는 자리에 맞춘다(부르는 쪽의 상자를 채운다). 화면을 열 때 선이 왼쪽부터 한 번 그려진다(숫자가 새로 와서 바뀔 때는 바로).
 */
export default function TrendChart({ data }: { data: VisitPoint[] }) {
  const last = data.length - 1;
  // 그래프는 숫자(px)로만 받아서, 글자 크기 배율을 곱한다.
  const k = useTextScale();
  const box = useRef<HTMLDivElement>(null);
  useEntrance(() => {
    const el = box.current;
    if (!el || !canMove()) return;
    // Recharts는 선을 몇 장면 뒤에 그린다. 그때까지는 비워 둔다(다 그려진 그래프가 먼저 번쩍 보이지 않게).
    el.style.opacity = "0";
    let frame = 0;
    const show = (tries: number) => {
      if (!el.querySelector(".recharts-area-curve") && tries > 0) {
        frame = requestAnimationFrame(() => show(tries - 1));
        return;
      }
      el.style.removeProperty("opacity");
      drawTrend(el);
    };
    frame = requestAnimationFrame(() => show(30));
    return () => {
      cancelAnimationFrame(frame);
      el.style.removeProperty("opacity");
    };
  });
  return (
    <div ref={box} aria-hidden="true" className="absolute inset-0">
      <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 320, height: 160 }}>
        <AreaChart data={data} accessibilityLayer={false} margin={{ top: 14 * k, right: 26 * k, bottom: 0, left: 26 * k }}>
          <XAxis
            dataKey="day"
            axisLine={false}
            tickLine={false}
            height={24 * k}
            // 자리가 모자라면 하루 걸러 하루처럼 고르게 건너뛰고, 마지막 날(기준일)은 늘 적는다.
            interval="equidistantPreserveEnd"
            minTickGap={6 * k}
            tick={{ fill: "var(--mut)", fontSize: 12.5 * k }}
            tickFormatter={(d: string) => shortDay(d)}
          />
          <YAxis hide domain={[0, "dataMax"]} allowDecimals={false} />
          <Tooltip cursor={{ stroke: "var(--line)", strokeWidth: 1 }} isAnimationActive={false} content={TrendTip} />
          <Area
            type="linear"
            dataKey="visitors"
            stroke="var(--pine)"
            strokeWidth={2.5 * k}
            fill="var(--mint)"
            fillOpacity={1}
            dot={({ key, cx, cy, index }: { key?: Key | null; cx?: number; cy?: number; index?: number }) => (
              <circle key={key} cx={cx} cy={cy} r={(index === last ? 6 : 3.5) * k} fill={index === last ? "var(--pine)" : "var(--surface)"} stroke="var(--pine)" strokeWidth={2 * k} />
            )}
            activeDot={{ r: 6 * k, fill: "var(--pine)", stroke: "var(--surface)", strokeWidth: 2 * k }}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/** 선이 왼쪽부터 그어지고, 선이 지나간 자리에 점과 바탕이 나타난다. */
function drawTrend(el: HTMLElement) {
  const line = el.querySelector(".recharts-area-curve");
  // 그리는 동안 창 크기가 바뀌어도 맞게 길이를 1로 센다.
  line?.setAttribute("pathLength", "1");
  play(line, [{ strokeDasharray: "1 1", strokeDashoffset: "1" }, { strokeDasharray: "1 1", strokeDashoffset: "0" }], DUR.draw, EASE_MOVE);
  play(el.querySelector(".recharts-area-area"), [{ clipPath: "inset(0 100% 0 0)", opacity: 0 }, { clipPath: "inset(0 0% 0 0)", opacity: 1 }], DUR.draw, EASE_MOVE);
  const dots = [...el.querySelectorAll(".recharts-area-dots circle")];
  dots.forEach((dot, i) => play(dot, [{ opacity: 0 }, { opacity: 1 }], DUR.fast, undefined, arrival(dots.length > 1 ? i / (dots.length - 1) : 1) * DUR.draw));
}

/** EASE_MOVE로 가는 선이 그래프의 x(0~1)를 지나는 때(0~1). 앞뒤가 같은 S자라 가운데에 몰린다. */
const arrival = (x: number) => (x < 0.5 ? 0.5 * (2 * x) ** 0.25 : 1 - 0.5 * (2 * (1 - x)) ** 0.25);

export function TrendTip({ active, payload }: { active?: boolean; payload?: readonly { payload?: unknown }[] }) {
  const p = payload?.[0]?.payload as VisitPoint | undefined;
  if (!active || !p) return null;
  return (
    <div className="num flex items-center gap-1.5 rounded-ctl-sm bg-forest px-3 py-2 text-[13px] leading-none text-on shadow-float">
      <span>{dayWithWeekday(p.day)}</span>
      <b>{formatCount(p.visitors)}명</b>
    </div>
  );
}

import { useRef, type Key, type RefObject } from "react";
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useEntrance } from "../../components/Curtain";
import { formatCount } from "../../lib/format";
import { canMove, DUR, EASE_DRAW, play } from "../../lib/motion";
import { useTextScale } from "../../lib/textSize";
import { dayWithWeekday, shortDay } from "../stats/periods";
import type { VisitPoint } from "./VisitTrend";

/**
 * 방문 추이 선 그래프(4판): 아래에 날짜, 날마다 점, 마지막 점(기준일)은 크게. 마우스를 올리면 그날 인원이 보인다.
 * 숫자는 '표로 보기'가 키보드·화면 읽기 프로그램에 주므로 그림은 숨기고, Recharts의 키보드 접근 층도 꺼서 Tab 순서에 남지 않게 한다.
 * 높이는 자리에 맞춘다(부르는 쪽의 상자를 채운다). 화면을 열 때 선이 왼쪽부터 한 번 그려진다(숫자가 새로 와서 바뀌거나, 표로 봤다가 돌아올 때는 바로).
 * drawn은 이 화면에서 이미 그려졌는지. 표로 보는 동안 그래프는 없어지므로 카드가 들고 있는다.
 */
export default function TrendChart({ data, drawn }: { data: VisitPoint[]; drawn: RefObject<boolean> }) {
  const last = data.length - 1;
  // 그래프는 숫자(px)로만 받아서, 글자 크기 배율을 곱한다.
  const k = useTextScale();
  const box = useRef<HTMLDivElement>(null);
  useEntrance(() => {
    const el = box.current;
    if (!el || !canMove() || drawn.current) return;
    // Recharts는 선을 몇 장면 뒤에 그린다. 그때까지는 비워 둔다(다 그려진 그래프가 먼저 번쩍 보이지 않게).
    el.style.opacity = "0";
    let frame = 0;
    const show = (tries: number) => {
      if (!el.querySelector(".recharts-area-curve") && tries > 0) {
        frame = requestAnimationFrame(() => show(tries - 1));
        return;
      }
      el.style.removeProperty("opacity");
      drawn.current = true;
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

/** 선과 바탕이 왼쪽부터 함께 드러나고, 지나간 자리에 점이 나타난다. */
function drawTrend(el: HTMLElement) {
  for (const shape of el.querySelectorAll(".recharts-area-curve, .recharts-area-area")) {
    // 위아래·왼쪽은 선 굵기만큼 남긴다.
    play(shape, [{ clipPath: "inset(-6px 100% -6px -6px)" }, { clipPath: "inset(-6px -6px -6px -6px)" }], DUR.draw, EASE_DRAW);
  }
  const dots = [...el.querySelectorAll(".recharts-area-dots circle")];
  dots.forEach((dot, i) => play(dot, [{ opacity: 0 }, { opacity: 1 }], DUR.fast, undefined, arrival(dots.length > 1 ? i / (dots.length - 1) : 1) * DUR.draw));
}

/** EASE_DRAW로 가는 선이 그래프의 x(0~1)를 지나는 때(0~1). */
const arrival = (x: number) => (x < 0.5 ? Math.sqrt(x / 2) : 1 - Math.sqrt((1 - x) / 2));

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

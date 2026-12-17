import { useState, type ReactNode } from "react";
import { useMonthDays, useOverview } from "../../api/stats";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { cn } from "../../lib/cn";
import { formatCount, todayKst } from "../../lib/format";
import { addMonths, dayWithWeekday } from "./periods";

/** 앞 영업일과 견준 변화. 예전 앱과 같이 백분율은 소수 한 자리, 앞 값이 0이면 0%. */
export function changeOf(now: number, prev: number): { kind: "up" | "down" | "same"; diff: number; pct: string } {
  const diff = now - prev;
  const pct = prev === 0 ? "0" : (Math.round((Math.abs(diff) / prev) * 1000) / 10).toFixed(1).replace(/\.0$/, "");
  return { kind: diff > 0 ? "up" : diff < 0 ? "down" : "same", diff: Math.abs(diff), pct };
}

export function Change({ now, prev, unit }: { now: number; prev: number; unit: string }) {
  const c = changeOf(now, prev);
  if (c.kind === "same") return <p className="mt-1 text-sm text-ink-soft">변동 없음</p>;
  return (
    <p className={cn("num mt-1 text-sm font-semibold", c.kind === "up" ? "text-rise" : "text-fall")}>
      <span aria-hidden="true">{c.kind === "up" ? "▲" : "▼"} </span>
      {formatCount(c.diff)}
      {unit} ({c.pct}%) {c.kind === "up" ? "증가" : "감소"}
    </p>
  );
}

function Card({ label, value, unit, children }: { label: string; value: number | undefined; unit: string; children?: ReactNode }) {
  return (
    <section className="rounded-panel border border-line bg-paper px-5 py-4" aria-label={label} aria-busy={value === undefined}>
      <h2 className="text-sm font-semibold text-ink-soft">{label}</h2>
      <p className="num mt-1 text-[30px] leading-tight font-bold tracking-tight">
        {value === undefined ? (
          <span className="inline-block h-8 w-20 animate-pulse rounded bg-husk align-middle">
            <span className="sr-only">불러오는 중…</span>
          </span>
        ) : (
          formatCount(value)
        )}
        {value !== undefined && <span className="ml-1 text-lg font-semibold text-ink-soft">{unit}</span>}
      </p>
      {children}
    </section>
  );
}

/** 상단 숫자 세 개(예전 앱과 같음). 기준일은 오늘 또는 바로 앞 영업일. */
export function StatCards() {
  const ov = useOverview();
  const [month, setMonth] = useState<string | null>(null);
  const d = ov.data;

  if (ov.isError) {
    return (
      <div role="alert" className="mb-8 rounded-panel border border-line bg-paper px-6 py-6 text-center">
        <p className="font-semibold">통계 숫자를 불러오지 못했어요.</p>
        <Button className="mt-3" onClick={() => void ov.refetch()}>
          다시 불러오기
        </Button>
      </div>
    );
  }

  const rate = d && d.supportCustomers > 0 ? (Math.round((d.month.visitors / d.supportCustomers) * 1000) / 10).toFixed(1).replace(/\.0$/, "") : "0";
  return (
    <div className="mb-8">
      <div className="grid gap-3 md:grid-cols-3">
        <Card label="일일 방문 인원" value={d?.daily.visitors} unit="명">
          {d && <Change now={d.daily.visitors} prev={d.daily.prevVisitors} unit="명" />}
        </Card>
        <Card label="일일 제공 수량" value={d?.daily.items} unit="개">
          {d && <Change now={d.daily.items} prev={d.daily.prevItems} unit="개" />}
        </Card>
        <Card label={d ? `월간 방문 인원 (${Number(d.month.month.slice(5))}월)` : "월간 방문 인원"} value={d?.month.visitors} unit="명">
          {d && (
            <div className="mt-1 flex items-center justify-between gap-2">
              <p className="num text-sm text-ink-soft">방문률 {rate}%</p>
              <Button size="sm" variant="ghost" onClick={() => setMonth(d.month.month)}>
                날짜별 보기
              </Button>
            </div>
          )}
        </Card>
      </div>
      {d && (
        <p className="mt-2 text-sm text-ink-faint">
          기준일 {dayWithWeekday(d.refDay)}, 견준 날 {dayWithWeekday(d.prevDay)}. 주말·공휴일은 건너뛰어요.
          {d.holidaysUnknown && " 공휴일 목록을 받아오지 못해 이번에는 주말과 근로자의 날만 건너뛰었어요."}
        </p>
      )}
      <MonthModal month={month} onMonthChange={setMonth} />
    </div>
  );
}

/** 월별 일일 방문(예전 앱의 '월별 일일 방문' 창). */
function MonthModal({ month, onMonthChange }: { month: string | null; onMonthChange: (m: string | null) => void }) {
  const q = useMonthDays(month);
  const thisMonth = todayKst().slice(0, 7);
  const shown = q.data;
  return (
    <Modal
      open={month !== null}
      onOpenChange={(o) => !o && onMonthChange(null)}
      title="월별 일일 방문"
      className="w-[min(92vw,26rem)]"
      footer={<Button onClick={() => onMonthChange(null)}>닫기</Button>}
    >
      {month && (
        <div className="mb-3 flex items-center justify-between">
          <Button size="sm" variant="ghost" onClick={() => onMonthChange(addMonths(month, -1))}>
            ‹ 이전 달
          </Button>
          <p className="num font-bold" aria-live="polite">
            {month.slice(0, 4)}년 {Number(month.slice(5))}월
          </p>
          <Button size="sm" variant="ghost" disabled={month >= thisMonth} onClick={() => onMonthChange(addMonths(month, 1))}>
            다음 달 ›
          </Button>
        </div>
      )}
      {q.isError ? (
        <div role="alert" className="py-6 text-center">
          <p className="text-ink-soft">날짜별 방문을 불러오지 못했어요.</p>
          <Button className="mt-3" size="sm" onClick={() => void q.refetch()}>
            다시 불러오기
          </Button>
        </div>
      ) : q.isPending ? (
        <p className="py-6 text-center text-ink-soft" aria-live="polite">
          불러오는 중…
        </p>
      ) : (
        <table className={cn("w-full text-[15px]", q.isFetching && "opacity-60")}>
          <thead>
            <tr className="border-b border-line text-left text-sm text-ink-soft">
              <th scope="col" className="py-2 font-semibold">
                일자
              </th>
              <th scope="col" className="py-2 text-right font-semibold">
                방문 인원
              </th>
            </tr>
          </thead>
          <tbody>
            {(shown?.days ?? []).map((r) => (
              <tr key={r.day} className="border-b border-line/60">
                <td className="num py-1.5">{dayWithWeekday(r.day)}</td>
                <td className={cn("num py-1.5 text-right", r.visitors === 0 && "text-ink-faint")}>{formatCount(r.visitors)}명</td>
              </tr>
            ))}
          </tbody>
          {shown && (
            <tfoot>
              <tr className="font-bold">
                <td className="py-2">합계</td>
                <td className="num py-2 text-right">{formatCount(shown.total)}명</td>
              </tr>
            </tfoot>
          )}
        </table>
      )}
    </Modal>
  );
}

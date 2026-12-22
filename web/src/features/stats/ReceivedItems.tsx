import type { ProvisionRow } from "../../api/stats";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import { points } from "./messages";

const cell = "h-[34px] border-t border-line2 px-4";

/** 받은 것(보기만): 품목 · 수량 · 점수 · 합계 · 소계와 이번 제공 비고. 제공 내역 판과 방문한 날 판이 같이 쓴다. */
export function ReceivedItems({ provision: p }: { provision: ProvisionRow }) {
  return (
    <>
      <div className="overflow-hidden rounded-note ring-1 ring-line">
        <table className="w-full text-[14.5px]">
          <thead>
            <tr className="text-[13px] text-mut [&>th]:h-[34px] [&>th]:bg-surface2 [&>th]:px-4 [&>th]:font-bold">
              <th scope="col" className="text-left">
                받은 것
              </th>
              <th scope="col" className="text-right">
                수량
              </th>
              <th scope="col" className="text-right">
                점수
              </th>
              <th scope="col" className="text-right">
                합계
              </th>
            </tr>
          </thead>
          <tbody>
            {p.items.map((it, i) => (
              <tr key={i}>
                <td className={cn(cell, "break-words")}>{it.name}</td>
                <td className={cn(cell, "num text-right")}>{formatCount(it.quantity)}</td>
                <td className={cn(cell, "num text-right")}>{points(it.price)}</td>
                <td className={cn(cell, "num text-right")}>{points(it.price * it.quantity)}</td>
              </tr>
            ))}
            <tr className="font-bold [&>*]:bg-surface2">
              <th scope="row" className={cn(cell, "text-left font-bold")}>
                소계
              </th>
              <td className={cn(cell, "num text-right")}>{formatCount(p.items.reduce((a, it) => a + it.quantity, 0))}</td>
              <td className={cell} />
              <td className={cn(cell, "num text-right")}>{points(p.total)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      {p.note && (
        <p className="flex items-baseline gap-2.5 rounded-ctl bg-surface2 px-3.5 py-[9px] text-[14px] text-ink2">
          <span className="shrink-0 text-[12.5px] font-bold text-mut">비고</span>
          <span className="min-w-0 break-words">{p.note}</span>
        </p>
      )}
    </>
  );
}

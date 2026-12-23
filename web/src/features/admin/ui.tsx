import type { ReactNode, Ref } from "react";
import { ApiError } from "../../api/client";
import { Button } from "../../components/Button";
import { ErrorBox } from "../../components/ErrorBox";
import { Icon } from "../../components/Icon";
import { toastError } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import { josa } from "../../lib/josa";

/** 관리 화면에서 같이 쓰는 작은 조각(4판). */

/** 흰 카드(알림·버전·백업·정리). 제목 줄 오른쪽에 작은 단추나 고르기. */
export function Card({ title, aside, description, children, className }: { title: string; aside?: ReactNode; description?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={cn("flex min-w-0 flex-col gap-3 rounded-panel bg-surface px-[22px] pt-4 pb-[18px] shadow-card", className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 className="text-[17px] font-extrabold text-forest">{title}</h2>
        {aside}
      </div>
      {description && <p className="keep-lines -mt-1.5 text-[13.5px] leading-normal text-mut">{description}</p>}
      {children}
    </section>
  );
}

/** 판 안의 한 묶음: 작은 이름표와 내용. */
export function Block({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col gap-2">
      <h3 className="text-[13px] font-bold text-mut">{label}</h3>
      {children}
    </section>
  );
}

/** 옅은 바탕의 대상 줄: 이름과 덧붙이는 말, 오른쪽 단추. */
export function Who({ name, meta, action, translate = true }: { name: string; meta?: ReactNode; action?: ReactNode; translate?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-ctl bg-surface2 px-3.5 py-2.5 text-[14.5px]">
      <b translate={translate ? undefined : "no"} className="min-w-0 text-[16px] break-words text-forest">
        {name}
      </b>
      {meta && <span className="num min-w-0 text-mut">{meta}</span>}
      {action && <span className="ml-auto">{action}</span>}
    </div>
  );
}

/** 옅은 바탕의 짧은 글: 앞에 작은 꼬리말(지우기, 이미 저장, 방식). */
export function Memo({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-2.5 rounded-ctl bg-surface2 px-3.5 py-[9px] text-[14px] text-ink2">
      <span className="shrink-0 text-[12.5px] font-bold text-mut">{label}</span>
      <div className="keep-lines min-w-0 break-words">{children}</div>
    </div>
  );
}

export function Hint({ children }: { children: ReactNode }) {
  return <p className="keep-lines text-[12.5px] leading-normal text-mut">{children}</p>;
}

/** 노란 상자: 누르기 전에 꼭 볼 결과(중단될 고객 수, 되돌릴 수 없음). */
export function WarnBox({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 rounded-ctl bg-warnbg2 px-3.5 py-[11px] text-[14.5px] leading-normal text-warn2">
      <Icon name="alert" size={18} className="mt-0.5 text-warn" />
      <div className="keep-lines min-w-0">{children}</div>
    </div>
  );
}

/** 옅은 바탕의 안내 한 덩이(등록된 기기가 없음, 정리할 것이 없음). */
export function Quiet({ icon = "info", children, id }: { icon?: "info" | "check"; children: ReactNode; id?: string }) {
  return (
    <div id={id} tabIndex={id ? -1 : undefined} className="flex items-start gap-2.5 rounded-ctl bg-surface2 px-4 py-3.5 text-[14.5px] leading-[1.55] text-ink2 outline-none">
      <Icon name={icon} size={20} className="mt-0.5 text-pine" />
      <div className="keep-lines min-w-0">{children}</div>
    </div>
  );
}

const cell = "border-t border-line2 px-4 py-[9px] align-top";

/** 판·창 안의 작은 표(칸 · 지금 값 · 요청한 값). 첫 칸은 칸 이름, 맨 뒤 칸은 굵게 할 수 있다. */
export function SmallTable({ label, heads, rows, boldLast = false }: { label: string; heads: readonly string[]; rows: readonly { key: string; cells: readonly ReactNode[] }[]; boldLast?: boolean }) {
  return (
    <div className="overflow-hidden rounded-note ring-1 ring-line">
      <table aria-label={label} className="w-full text-[14.5px] text-ink">
        <thead>
          <tr className="text-left text-[13px] text-mut [&>th]:h-[34px] [&>th]:bg-surface2 [&>th]:px-4 [&>th]:font-bold">
            {heads.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              {r.cells.map((c, i) =>
                i === 0 ? (
                  <th key={i} scope="row" className={cn(cell, "text-left text-[13.5px] font-medium whitespace-nowrap text-mut")}>
                    {c}
                  </th>
                ) : (
                  <td key={i} className={cn(cell, "num break-words", boldLast && i === r.cells.length - 1 && "font-bold")}>
                    {c}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 여러 건 고른 띠. 단추는 부르는 쪽이 준다. message는 가다가 멈춘 까닭. */
export function PickBar({ label, count, unit, message, hint, onClear, disabled, children, ref }: {
  label: string;
  count: number;
  unit: string;
  message?: string | null;
  hint?: string;
  onClear: () => void;
  disabled?: boolean;
  children: ReactNode;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div ref={ref} role="region" aria-label={label} className="bar-in flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-ctl-lg bg-mint py-2.5 pr-3.5 pl-[18px] text-[15px]">
      <b className="whitespace-nowrap text-forest">
        <span className="num">{formatCount(count)}</span>
        {unit} 고름
      </b>
      <span role="status" className={cn("min-w-0 flex-1 basis-48 text-[14px]", message ? "font-semibold text-red" : "text-mut")}>
        {message ?? hint}
      </span>
      <span className="flex flex-wrap items-center gap-2">
        <Button size="sm" keys={["Esc"]} disabled={disabled} onClick={onClear}>
          고르기 풀기
        </Button>
        {children}
      </span>
    </div>
  );
}

/** 고른 줄(또는 마우스가 올라간 줄)에만 보이는 줄 끝 단추 묶음. */
export function RowActions({ children }: { children: ReactNode }) {
  return <span className="invisible inline-flex justify-end gap-2 whitespace-nowrap group-hover/row:visible group-data-active/row:visible">{children}</span>;
}

/** 판 안에서 불러오는 중일 때의 회색 막대. */
export function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div role="status" className="flex flex-col gap-3 pt-1">
      <span className="sr-only">불러오는 중…</span>
      {["w-1/2", "w-full", "w-5/6", "w-2/3", "w-3/4"].slice(0, rows).map((w) => (
        <span key={w} className={cn("h-7 animate-pulse rounded-key bg-fillh", w)} />
      ))}
    </div>
  );
}

/**
 * 여러 건을 하나씩 처리하고 처음 실패한 곳에서 멈춘다(예전 앱과 같음).
 * done은 처리한 것, stopped는 멈춘 것과 까닭. 처리한 것은 고르기에서 빼고 남은 것만 고른 채로 두면, 다시 눌러 이어 할 수 있다.
 */
export async function runEach<T>(items: readonly T[], fn: (item: T) => Promise<unknown>): Promise<{ done: T[]; stopped: { item: T; why: string } | null }> {
  const done: T[] = [];
  for (const item of items) {
    try {
      await fn(item);
      done.push(item);
    } catch (err) {
      return { done, stopped: { item, why: err instanceof ApiError ? err.message : "처리하지 못했어요." } };
    }
  }
  return { done, stopped: null };
}

/** 멈춘 까닭 한 줄(고른 띠에 보인다). */
export function stoppedText(done: number, unit: string, name: string, why: string): string {
  const where = done === 0 ? "처리하지 못하고 멈췄어요." : `${formatCount(done)}${unit} 처리한 뒤 멈췄어요.`;
  return `${where} ${name}: ${why} 다시 누르면 남은 것부터 이어 해요.`;
}

/** 서버가 준 까닭 앞에 무엇을 못 했는지 붙여 위쪽 빨간 알림으로. whole이면 서버 문구가 이미 한 문장이라 그대로. */
export function toastFailed(err: unknown, what: string, whole = false) {
  const why = err instanceof ApiError ? err.message : "잠시 뒤 다시 시도하세요.";
  toastError(null, whole && err instanceof ApiError ? why : `${what} ${why}`);
}

/** 목록을 처음부터 못 불러왔을 때. 빈 목록처럼 보이지 않게 빨간 상자로 따로 알린다(4판 공통 조각). */
export function LoadError({ what, onRetry, retrying }: { what: string; onRetry: () => void; retrying: boolean }) {
  return <ErrorBox title={`${josa(what, "을/를")} 불러오지 못했어요`} onRetry={onRetry} retrying={retrying} />;
}

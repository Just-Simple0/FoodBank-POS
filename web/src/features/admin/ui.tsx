import type { ReactNode } from "react";
import { ApiError } from "../../api/client";
import { Button } from "../../components/Button";
import { cn } from "../../lib/cn";

/** 관리 화면에서 같이 쓰는 작은 조각. */

export const selectClass = (extra?: string) =>
  cn("h-10 rounded-ctl border border-line bg-paper px-2 text-[15px] text-ink hover:border-ink-faint", extra);

export const smallSelectClass = "h-8 rounded-ctl border border-line bg-paper px-1.5 text-sm text-ink hover:border-ink-faint";

export function Panel({ title, description, children, tone }: { title: string; description?: ReactNode; children: ReactNode; tone?: "danger" }) {
  return (
    <section className={cn("rounded-panel border bg-paper p-5", tone === "danger" ? "border-danger/40" : "border-line")}>
      <h2 className="text-[17px] font-bold">{title}</h2>
      {description && <p className="mt-1 text-sm text-ink-soft">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/**
 * 여러 건을 하나씩 처리하고 처음 실패한 곳에서 멈춘다(예전 앱과 같음).
 * 멈추면 몇 건 뒤 무엇 때문에 멈췄는지 담은 ApiError를 던진다(확인 창이면 창 안에 뜬다).
 * done에 처리한 것을 모아 두므로, 같은 창에서 다시 누르면 남은 것부터 이어 한다. 처리한 수를 돌려준다.
 */
export async function runEach<T>(
  items: readonly T[],
  fn: (item: T) => Promise<unknown>,
  name: (item: T) => string,
  unit = "건",
  done: Set<T> = new Set(),
): Promise<number> {
  for (const item of items) {
    if (done.has(item)) continue;
    try {
      await fn(item);
      done.add(item);
    } catch (err) {
      const why = err instanceof ApiError ? err.message : "처리하지 못했어요.";
      const where = done.size === 0 ? "처리하지 못하고 멈췄어요." : `${done.size}${unit} 처리한 뒤 멈췄어요.`;
      throw new ApiError(err instanceof ApiError ? err.status : 0, "STOPPED", `${where} ${name(item)}: ${why}${items.length > 1 ? " 다시 누르면 남은 것부터 이어 해요." : ""}`);
    }
  }
  return done.size;
}

/** 목록을 처음부터 못 불러왔을 때. 빈 목록처럼 보이지 않게 따로 알린다. */
export function LoadError({ what, onRetry, retrying }: { what: string; onRetry: () => void; retrying: boolean }) {
  return (
    <div role="alert" className="rounded-panel border border-danger/40 bg-paper px-5 py-8 text-center">
      <p className="font-medium text-danger">{what}을(를) 불러오지 못했어요.</p>
      <Button size="sm" className="mt-3" pending={retrying} onClick={onRetry}>
        다시 불러오기
      </Button>
    </div>
  );
}

/** 확인 창 하나로 여러 일을 묻기 위한 상태. */
export interface Ask {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  run: () => Promise<unknown>;
  /** 닫힌 뒤 초점을 둘 곳(연 버튼이 사라질 때). */
  restoreFocus?: () => void;
  /** 설명 아래에 거부 사유 칸을 넣는다. */
  fields?: boolean;
}

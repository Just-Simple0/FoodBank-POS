import type { ReactNode } from "react";
import { useDocumentTitle } from "../lib/useDocumentTitle";

/**
 * 화면 제목 줄(4판): 왼쪽에 제목, 오른쪽에 밑줄 탭(tabs)이나 단추(actions). 아래에 나눔 줄.
 * 단추나 탭이 있든 없든 높이가 같다(가장 높은 보통 단추 줄 기준). 탭을 옮길 때 아래 내용이 오르내리지 않게.
 * 브라우저 탭 제목도 같이 바꾼다.
 */
export function PageHeader({
  title,
  description,
  actions,
  tabs,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  /** PageTabList. 밑줄이 제목 줄의 나눔 줄 위에 놓인다. */
  tabs?: ReactNode;
}) {
  useDocumentTitle(title);
  return (
    <header className="mb-5 flex min-h-[53px] flex-wrap items-end justify-between gap-x-8 gap-y-2 border-b border-line">
      <div className="min-w-0 pb-2.5">
        <h1 className="text-[24px] leading-tight font-extrabold tracking-[-0.03em] text-balance text-forest">{title}</h1>
        {description && <p className="keep-lines mt-1 text-[14px] text-mut">{description}</p>}
      </div>
      {(actions || tabs) && (
        <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
          {actions && <div className="flex flex-wrap items-center gap-2 pb-2.5">{actions}</div>}
          {tabs}
        </div>
      )}
    </header>
  );
}

/** 화면 안의 묶음 제목. */
export function Section({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-9 first-of-type:mt-0">
      <h2 className="text-[19px] font-extrabold tracking-[-0.02em] text-forest">{title}</h2>
      {description && <p className="keep-lines mt-1 text-[13.5px] text-mut">{description}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

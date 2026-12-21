import { useId, type ReactNode } from "react";
import { cn } from "../../lib/cn";

/** 계정·기기 화면의 카드 하나(제목 · 설명 · 내용). */
export function Card({ title, description, children, className }: { title: string; description?: ReactNode; children: ReactNode; className?: string }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn("flex flex-col gap-2.5 rounded-panel bg-surface px-[22px] pt-4 pb-[18px] shadow-card", className)}>
      <h2 id={id} className="text-[17px] font-extrabold text-forest">
        {title}
      </h2>
      {description && <p className="keep-lines -mt-1 mb-0.5 text-[13.5px] text-mut">{description}</p>}
      {children}
    </section>
  );
}

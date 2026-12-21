import type { ReactNode } from "react";
import { Button } from "../../components/Button";

/** 상품 탭 안의 따로 뗀 화면(엑셀 올리기, 바코드 인쇄) 머리: 목록으로 돌아가는 단추, 제목, 오른쪽 끝 글. */
export function SubPageHead({ title, onBack, children }: { title: string; onBack: () => void; children: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3.5 gap-y-2">
      <Button size="sm" variant="quiet" icon="left" onClick={onBack}>
        상품 목록
      </Button>
      <h2 className="text-[19px] font-extrabold tracking-[-0.02em] text-forest">{title}</h2>
      <div className="ml-auto">{children}</div>
    </div>
  );
}

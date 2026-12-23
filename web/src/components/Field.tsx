import type { ReactNode } from "react";
import { cn } from "../lib/cn";
import { Icon } from "./Icon";

/**
 * 입력 칸 모양(4판): 옅은 초록 채움만 두고 선은 긋지 않는다. 커서가 들어가면 흰 바탕에 솔색 띠(styles.css의 field).
 * invalid면 옅은 빨간 바탕과 빨간 테두리. 칸에 aria-invalid를 함께 달면 화면 읽기 프로그램도 알 수 있다.
 */
export function inputClass(invalid: boolean, extra?: string) {
  return cn("field w-full", defaults(extra, "h-11.5", "px-3.5", /(^|\s)px-/), invalid && "is-invalid", extra);
}

/**
 * 고르는 칸. 입력 칸과 같은 식구(화살표는 브라우저 것).
 * 브라우저는 화살표를 안쪽 여백과 상관없이 테두리 바로 안에 그리므로, 투명한 오른쪽 테두리로 끝에서 띄운다.
 */
export function selectClass(extra?: string) {
  return cn("field border-r-[10px] border-transparent", defaults(extra, "h-11.5", "pr-0 pl-3", /(^|\s)(px|pl|pr)-/), extra);
}

/** 직접 칠 수도 있는 고르는 칸(datalist)에 붙이는 클래스. ComboArrow와 함께 relative 상자 안에 둔다. */
export const comboClass = "combo pr-10";

/** comboClass 칸의 화살표. 누르면 그 아래 있는 브라우저 화살표(투명)가 눌려 목록이 열린다. */
export function ComboArrow() {
  return <Icon name="down" className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-mut" />;
}

/**
 * 기본 높이·옆 여백·글자 크기. extra가 같은 것을 정하면(예: h-12, px-2, text-base) 기본값은 넣지 않는다(pr·pl 하나만은 덮어써진다).
 * 같은 속성의 클래스 둘이 붙으면 CSS 순서로 정해져 extra가 지는 일이 있어서다.
 */
function defaults(extra: string | undefined, height: string, padding: string, paddingRe: RegExp) {
  const has = (re: RegExp) => !!extra && re.test(extra);
  return cn(
    !has(/(^|\s)(h|size)-/) && height,
    !has(paddingRe) && padding,
    !has(/(^|\s)text-(xs|sm|base|lg|xl|\[\d)/) && "text-[15px]",
  );
}

/** 표 줄 안처럼 좁은 곳의 고르는 칸. */
export const smallSelectClass = "field h-8.5 touch:h-11 rounded-ctl-sm border-r-[6px] border-transparent pr-0 pl-2 text-[13.5px]";

/** 이름표 + 입력 칸 + 오류. 오류는 칸 바로 아래에 빨간 글로, 고칠 방법을 적는다. extra는 이름표 옆 꼬리표(예: "승인 요청"). */
export function Field({
  id,
  label,
  hint,
  extra,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  extra?: ReactNode;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-baseline gap-1.5 text-[13.5px] font-bold">
        <label htmlFor={id} className="flex items-baseline gap-1.5">
          {label}
          {hint && " "}
          {/* 작은 글이 이 줄을 1px 키워, 나란히 둔 칸보다 아래로 내려가지 않게 한다. */}
          {hint && <span className="-my-1 text-[12.5px] font-medium text-mut">{hint}</span>}
        </label>
        {/* 꼬리표는 글자보다 조금 높다. 위아래를 당겨, 붙고 떨어질 때 이 줄의 높이가 바뀌어 아래 칸이 밀리지 않게 한다. */}
        {extra && <span className="-my-1 flex items-baseline">{extra}</span>}
      </div>
      {children}
      {error && (
        <p id={`${id}-error`} className="flex items-center gap-[5px] text-[12.5px] font-semibold text-red">
          <Icon name="alert" size={14} />
          {error}
        </p>
      )}
    </div>
  );
}

import type { InputHTMLAttributes, Ref } from "react";
import { cn } from "../lib/cn";

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "size"> {
  id: string;
  length: number;
  value: string;
  onChange: (v: string) => void;
  invalid: boolean;
  /** 숫자 대신 ●로(PIN). */
  masked?: boolean;
  /** 이 자리 앞을 띄운다(등록 번호 4 + 4). */
  gapAt?: number;
  ref: Ref<HTMLInputElement>;
}

/**
 * 한 칸을 여러 자리로 나눠 보여 준다(PIN, 등록 번호). 진짜 입력은 위에 덮인 투명한 칸 하나라 붙여 넣기·지우기가 보통 칸처럼 되고,
 * 화면 읽기 프로그램에도 한 칸으로 읽힌다. 커서는 늘 끝에 둔다(보이는 자리와 어긋나지 않게).
 */
export function DigitBoxes({ id, length, value, onChange, invalid, masked = false, gapAt, disabled, ref, ...input }: Props) {
  const at = Math.min(value.length, length - 1);
  return (
    <div className="group relative w-fit max-w-full">
      <div aria-hidden className="flex gap-3 max-[1099px]:gap-2">
        {Array.from({ length }, (_, i) => (
          <span
            key={i}
            className={cn(
              "flex h-19 w-16 items-center justify-center rounded-ctl-lg max-[1099px]:h-16 max-[1099px]:w-12",
              masked ? "text-[22px]" : "num text-[30px] font-extrabold",
              disabled ? "bg-off text-dis" : invalid ? "bg-redbg2 text-forest shadow-[inset_0_0_0_1.5px_var(--red)]" : "bg-fillh text-forest",
              i === gapAt && "ml-4 max-[1099px]:ml-2",
              i === at && !disabled && "group-focus-within:bg-surface group-focus-within:shadow-[0_0_0_2.5px_var(--forest),0_0_0_6px_var(--glow)]",
            )}
          >
            {i < value.length && (masked ? "●" : value[i])}
          </span>
        ))}
      </div>
      <input
        type={masked ? "password" : "text"}
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        {...input}
        ref={ref}
        id={id}
        name={id}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          const typed = e.target.value.replace(/\D/g, "");
          // 틀린 번호는 남겨 두어 견줘 볼 수 있다. 다 찬 칸에 새 숫자를 치거나 통째로 붙여 넣으면 처음부터 들어간다.
          const more = value.length === length && typed.startsWith(value) ? typed.slice(length) : "";
          onChange((more && (invalid || more.length >= length) ? more : typed).slice(0, length));
        }}
        onSelect={(e) => {
          const el = e.currentTarget;
          if (el.selectionStart === el.selectionEnd && el.selectionEnd !== el.value.length) el.setSelectionRange(el.value.length, el.value.length);
        }}
        aria-invalid={invalid || undefined}
        // 글자와 커서는 감추고 아래 자리들로만 보인다. 투명한 테두리는 Windows 고대비에서 시스템 색으로 보인다.
        className="absolute inset-0 size-full cursor-text bg-transparent text-transparent caret-transparent outline-2 outline-offset-4 outline-transparent selection:bg-transparent"
      />
    </div>
  );
}

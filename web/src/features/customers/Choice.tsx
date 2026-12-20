import { useId } from "react";
import { cn } from "../../lib/cn";

/** 몇 개 중 하나 고르기(라디오 묶음). 이름표와 칸이 한 덩어리라 어디를 눌러도 된다. */
export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
  name,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
  name?: string;
}) {
  const auto = useId();
  const group = name ?? auto;
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-sm font-semibold">{label}</legend>
      <div className="inline-flex rounded-ctl border border-line bg-surface p-0.5">
        {options.map((o) => (
          <label
            key={o.value}
            className={cn(
              "relative flex h-8 cursor-pointer items-center rounded-[4px] px-3 text-[15px] font-semibold select-none",
              "transition-[background-color,color] duration-150 ease-out has-focus-visible:outline-[2.5px] has-focus-visible:outline-offset-2 has-focus-visible:outline-pine",
              value === o.value ? "bg-forest text-on" : "text-mut hover:bg-chip hover:text-ink",
            )}
          >
            <input
              type="radio"
              name={group}
              value={o.value}
              checked={value === o.value}
              onChange={() => onChange(o.value)}
              className="sr-only"
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

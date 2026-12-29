import { useEffect, useRef, useState, type Ref } from "react";
import { copyText } from "../lib/copy";
import { Button } from "./Button";
import { toastError } from "./toast";

/** 누르면 복사하고 2초 동안 「복사했어요」로 바뀌는 단추. 글이 바뀌어도 옆이 밀리지 않게 최소 폭을 준다. */
export function CopyButton({ text, label, size, className, autoFocus, ref }: { text: string; label: string; size?: "lg"; className: string; autoFocus?: boolean; ref?: Ref<HTMLButtonElement> }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <>
      <Button
        ref={ref}
        autoFocus={autoFocus}
        variant="primary"
        size={size}
        className={className}
        onClick={async () => {
          if (!(await copyText(text))) return toastError(null, "복사하지 못했어요. 주소를 직접 골라 복사해 주세요.", "copy");
          setCopied(true);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 2000);
        }}
      >
        {copied ? "복사했어요" : label}
      </Button>
      <span role="status" className="sr-only">
        {copied && "복사했어요"}
      </span>
    </>
  );
}

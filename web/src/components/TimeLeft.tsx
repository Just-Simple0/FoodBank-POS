import { useEffect, useRef, useState } from "react";

/** "9분 32초", 1분이 안 되면 "32초". */
export function leftText(until: number, now = Date.now()): string {
  const s = Math.max(0, Math.ceil((until - now) / 1000));
  const m = Math.floor(s / 60);
  return [m > 0 && `${m}분`, (s % 60 > 0 || m === 0) && `${m > 0 ? String(s % 60).padStart(2, "0") : s}초`].filter(Boolean).join(" ");
}

/** 남은 시간. 1초마다 이 글자만 다시 그린다. 다 되면 onEnd를 한 번 부른다. */
export function TimeLeft({ until, onEnd }: { until: number; onEnd?: () => void }) {
  const [text, setText] = useState(() => leftText(until));
  const end = useRef(onEnd);
  useEffect(() => {
    end.current = onEnd;
  });
  useEffect(() => {
    let done = false;
    const tick = () => {
      setText(leftText(until));
      if (done || Date.now() < until) return;
      done = true;
      clearInterval(timer);
      end.current?.();
    };
    const timer = setInterval(tick, 1000);
    tick();
    return () => clearInterval(timer);
  }, [until]);
  return <span className="num">{text}</span>;
}

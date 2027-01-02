import { useEffect, useState } from "react";
import { todayKst } from "./format";

const CHECK_MS = 30_000;

/** 오늘(한국 날짜)과 지금 다시 보는 함수. 화면을 연 채 자정을 넘기면 30초 안에 따라 바뀌고, look은 그 사이에 누른 것도 새 날짜로 센다. */
export function useToday(): [string, look: () => string] {
  const [today, setToday] = useState(() => todayKst());
  useEffect(() => {
    const t = setInterval(() => setToday(todayKst()), CHECK_MS);
    return () => clearInterval(t);
  }, []);
  const look = () => {
    const now = todayKst();
    setToday(now);
    return now;
  };
  return [today, look];
}

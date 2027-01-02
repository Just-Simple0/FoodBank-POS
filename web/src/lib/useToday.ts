import { useEffect, useState } from "react";
import { todayKst } from "./format";

const CHECK_MS = 30_000;

/** 오늘(한국 날짜). 화면을 연 채 자정을 넘기면 따라 바뀐다. */
export function useToday(): string {
  const [today, setToday] = useState(() => todayKst());
  useEffect(() => {
    const t = setInterval(() => setToday(todayKst()), CHECK_MS);
    return () => clearInterval(t);
  }, []);
  return today;
}

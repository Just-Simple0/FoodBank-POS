import { useEffect, useState } from "react";

/**
 * 초성 찾기(#104): 「ㅎㄱㄷ」, 「홍ㄱㄷ」으로 「홍길동」을 찾는다. 이름에서만 쓴다.
 * 서버에서 거르는 목록은 server/src/chosung.ts가 같은 규칙으로 찾는다.
 */
const INITIALS = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
/** 한글 입력기는 이어 친 자음 둘을 하나로 합친다(ㄱㅅ → ㄳ). 첫소리로는 쓰지 않는 글자라 도로 나눈다. */
const PAIRS: Record<string, string> = { ㄳ: "ㄱㅅ", ㄵ: "ㄴㅈ", ㄶ: "ㄴㅎ", ㄺ: "ㄹㄱ", ㄻ: "ㄹㅁ", ㄼ: "ㄹㅂ", ㄽ: "ㄹㅅ", ㄾ: "ㄹㅌ", ㄿ: "ㄹㅍ", ㅀ: "ㄹㅎ", ㅄ: "ㅂㅅ" };
/** 첫소리 하나에 딸린 글자 수(가운뎃소리 21 × 받침 28). */
const PER_INITIAL = 588;

/** 견줄 이름: 띄어쓰기·하이픈 없이 소문자로. */
export const plainName = (name: string) => name.replace(/[\s-]+/g, "").toLowerCase();

/** 이름(plainName)에 견줄 정규식. 초성 찾기가 아니면(자음이 없거나 한 글자뿐이면) null. */
export function chosungRegex(q: string, start: "^" | "" = ""): RegExp | null {
  const letters = [...plainName(q)].flatMap((c) => [...(PAIRS[c] ?? c)]);
  if (letters.length < 2 || !letters.some((c) => INITIALS.includes(c))) return null;
  const parts = letters.map((c) => {
    const i = INITIALS.indexOf(c);
    if (i < 0) return c.replace(/[.*+?^${}()|[\]\\]/, "\\$&");
    const from = 0xac00 + i * PER_INITIAL;
    return `[${c}${String.fromCharCode(from)}-${String.fromCharCode(from + PER_INITIAL - 1)}]`;
  });
  return new RegExp(start + parts.join(""));
}

/** 전체 찾기와 함께 쓰는 서버 주소에, 이 칸은 초성으로도 찾는다고 적는다. 자음이 없는 말이면 적지 않는다. */
export function askChosung(s: URLSearchParams, q: string) {
  if (chosungRegex(q)) s.set("chosung", "1");
}

/** 홀로 친 자음 하나로 끝난다: 대개 「홍」을 치려고 막 「ㅎ」을 누른 것이다. */
const midLetter = (q: string) => /(^|\s)[ㄱ-ㅎ]$/.test(q.trim()) && !(q.trim().at(-1)! in PAIRS);
/** 그때 다음 글자를 기다리는 시간. 그동안 앞 목록을 그대로 둬 「없어요」가 깜빡이지 않게 한다. */
const MID_LETTER_MS = 1500;
/** 치다가 이만큼 멈추면 찾는다. */
export const searchDelay = (q: string) => (midLetter(q) ? MID_LETTER_MS : 250);

/** 치는 대로 거르는 목록에 쓸 말. 글자를 막 치기 시작한 동안만 앞 말을 그대로 쓴다. */
export function useSettledQuery(q: string): string {
  const [settled, setSettled] = useState(q);
  const mid = midLetter(q);
  useEffect(() => {
    if (!mid) return setSettled(q);
    const t = setTimeout(() => setSettled(q), MID_LETTER_MS);
    return () => clearTimeout(t);
  }, [q, mid]);
  return mid ? settled : q;
}

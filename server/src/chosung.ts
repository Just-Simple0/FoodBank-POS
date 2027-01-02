import { nameNormSql, normalizeName } from "./customer-data.js";

/**
 * 초성 찾기(#104): 「ㅎㄱㄷ」, 「홍ㄱㄷ」을 이름에 견줄 정규식으로 바꾼다. 홀로 쓴 자음은 그 자음으로 시작하는 글자 하나다(ㅎ → [ㅎ하-힣]).
 * 화면에서 바로 거르는 목록(창구의 상품, 바코드 인쇄, 직원)은 web/src/lib/chosung.ts가 같은 규칙으로 찾는다.
 */
const INITIALS = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
/** 한글 입력기는 이어 친 자음 둘을 하나로 합친다(ㄱㅅ → ㄳ). 첫소리로는 쓰지 않는 글자라 도로 나눈다. */
const PAIRS: Record<string, string> = { ㄳ: "ㄱㅅ", ㄵ: "ㄴㅈ", ㄶ: "ㄴㅎ", ㄺ: "ㄹㄱ", ㄻ: "ㄹㅁ", ㄼ: "ㄹㅂ", ㄽ: "ㄹㅅ", ㄾ: "ㄹㅌ", ㄿ: "ㄹㅍ", ㅀ: "ㄹㅎ", ㅄ: "ㅂㅅ" };
/** 첫소리 하나에 딸린 글자 수(가운뎃소리 21 × 받침 28). */
const PER_INITIAL = 588;

/** 초성 찾기가 아니면(자음이 없거나 한 글자뿐이면) null. 한 글자로 찾으면 「홍」을 치려고 「ㅎ」을 누른 순간 엉뚱한 목록이 뜬다. */
export function chosungPattern(q: string): string | null {
  const letters = [...normalizeName(q)].flatMap((c) => [...(PAIRS[c] ?? c)]);
  if (letters.length < 2 || !letters.some((c) => INITIALS.includes(c))) return null;
  return letters
    .map((c) => {
      const i = INITIALS.indexOf(c);
      if (i < 0) return c.replace(/[.*+?^${}()|[\]\\]/, "\\$&");
      const from = 0xac00 + i * PER_INITIAL;
      return `[${c}${String.fromCharCode(from)}-${String.fromCharCode(from + PER_INITIAL - 1)}]`;
    })
    .join("");
}

/** 이름 칸이 정규식($n)에 맞는지. 이름의 띄어쓰기·하이픈은 무시한다. */
export const chosungSql = (col: string, param: string) => `${nameNormSql(col)} ~ ${param}`;

/**
 * 이름 뒤 조사를 받침에 맞춘다(#46). 사람·상품·기기 이름처럼 미리 알 수 없는 낱말에 쓴다.
 *   josa("박구름", "을/를") → "박구름을",  josa("두유", "을/를") → "두유를"
 *   josa("책임자", "(으)로") → "책임자로", josa("서울", "(으)로") → "서울로"(ㄹ 받침은 '로')
 * "PC"는 받침 없이 읽는다. 끝 글자가 그 밖의 영문 등이면 받침을 알 수 없어 "을(를)"처럼 둘 다 적는다.
 */
export type Josa = "을/를" | "이/가" | "은/는" | "와/과" | "(으)로" | "이에요/예요";

/** [받침 있을 때, 없을 때, 둘 다 적을 때] */
const FORMS: Record<Josa, [string, string, string]> = {
  "을/를": ["을", "를", "을(를)"],
  "이/가": ["이", "가", "이(가)"],
  "은/는": ["은", "는", "은(는)"],
  "와/과": ["과", "와", "와(과)"],
  "(으)로": ["으로", "로", "(으)로"],
  "이에요/예요": ["이에요", "예요", "이에요(예요)"],
};

/** 숫자를 한국어로 읽을 때의 받침: 영(ㅇ) 일(ㄹ) 이 삼(ㅁ) 사 오 육(ㄱ) 칠(ㄹ) 팔(ㄹ) 구 */
const DIGIT: Record<string, "none" | "rieul" | "other"> = {
  "0": "other",
  "1": "rieul",
  "2": "none",
  "3": "other",
  "4": "none",
  "5": "none",
  "6": "other",
  "7": "rieul",
  "8": "rieul",
  "9": "none",
};

/** 끝 글자의 받침: none(없음), rieul(ㄹ), other(그 밖의 받침), unknown(알 수 없음). 닫는 괄호·따옴표·마침표는 건너뛴다. */
export function finalSound(word: string): "none" | "rieul" | "other" | "unknown" {
  const chars = [...word.trimEnd()];
  for (let i = chars.length - 1; i >= 0; i--) {
    const ch = chars[i]!;
    if (/[\s)\]}'"’”」』.,·…]/.test(ch)) continue;
    const code = ch.codePointAt(0)!;
    if (code >= 0xac00 && code <= 0xd7a3) {
      const jong = (code - 0xac00) % 28;
      return jong === 0 ? "none" : jong === 8 ? "rieul" : "other";
    }
    // 초성 찾기의 자음은 이름(기역, 니은, 리을…)으로 읽는다.
    if (/[ㄱ-ㅎ]/.test(ch)) return ch === "ㄹ" ? "rieul" : "other";
    // 이 앱에서 이름 끝에 오는 영문은 거의 "창구 1번 PC"다(피시).
    if (/pc$/i.test(chars.slice(0, i + 1).join(""))) return "none";
    return DIGIT[ch] ?? "unknown";
  }
  return "unknown";
}

/** 조사만(이름을 굵게 쓰는 등 따로 그릴 때). */
export function particle(word: string, pair: Josa): string {
  const [withFinal, without, both] = FORMS[pair];
  const s = finalSound(word);
  if (s === "unknown") return both;
  if (pair === "(으)로") return s === "other" ? withFinal : without;
  return s === "none" ? without : withFinal;
}

/** 이름 + 맞는 조사. */
export function josa(word: string, pair: Josa): string {
  return word + particle(word, pair);
}

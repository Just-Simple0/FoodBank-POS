/**
 * 주민등록번호 모양(서버 customer-data.ts의 RRN_SOURCE와 같다): 13자리(가운데 하이픈 가능),
 * 뒤를 *로 가린 모양, 엑셀이 숫자로 바꿔 앞의 0을 잃은 12자리.
 */
const RRN_SOURCE = "(?<!\\d)(?:\\d{6}[ \\t]*-?[ \\t]*\\d{7}(?!\\d)|\\d{6}[ \\t]*-[ \\t]*\\d[*xX]{6}(?![\\d*xX])|(?!05)\\d{12}(?!\\d))";

export function hasRrn(s: string): boolean {
  return new RegExp(RRN_SOURCE).test(s);
}

/**
 * 주민번호 모양을 지운다(이 PC에 남기지 않으려고 임시 저장 전에 쓴다).
 * 지운 자리의 빈칸만 한 칸으로 줄이고 다른 빈칸은 그대로 둔다. 지운 앞뒤가 이어져 다시 주민번호 모양이 되면 그것도 지운다.
 */
export function stripRrn(s: string): string {
  const re = new RegExp(`\\s*${RRN_SOURCE}\\s*`, "g");
  let out = s;
  while (hasRrn(out)) {
    out = out.replace(re, (m: string, at: number, all: string) => (at === 0 || at + m.length === all.length ? "" : " "));
  }
  return out;
}

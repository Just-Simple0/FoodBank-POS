/** 엑셀 머리줄 읽기(고객·상품 엑셀 올리기가 같이 씀). */

/** 머리줄 이름을 맞춰 보기 좋게: 소문자로, 공백·괄호·구분 기호와 양식의 꼭 적는 칸 표시(*)를 뺀다. */
export const normHeader = (s: string) => s.toLowerCase().replace(/[\s()[\]{}\-_:.·/*＊]/g, "");

/**
 * 칸마다 별칭을 앞에서부터 맞춰 보고, 아직 다른 칸이 쓰지 않은 첫 머리를 그 칸으로 정한다.
 * 정한 머리 번호는 used에 넣는다(이어서 다른 칸을 찾을 때 겹치지 않게).
 */
export function matchAliases<F extends string>(heads: string[], aliases: Record<F, string[]>, used: Set<number>): Partial<Record<F, number>> {
  const fields: Partial<Record<F, number>> = {};
  for (const f of Object.keys(aliases) as F[]) {
    for (const alias of aliases[f]) {
      const i = heads.findIndex((h, idx) => h === alias && !used.has(idx));
      if (i >= 0) {
        fields[f] = i;
        used.add(i);
        break;
      }
    }
  }
  return fields;
}

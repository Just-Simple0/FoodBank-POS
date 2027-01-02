import { describe, expect, it } from "vitest";
import { matchTabFinds, mixedScreen, tabName } from "./screens";

const finds = (q: string, manager = true) => matchTabFinds(q, manager).map((f) => `${tabName(f.screen)}:${f.q}`);

describe("찾을 말 + 탭 이름(#103)", () => {
  it("순서와 띄어쓰기가 달라도, 바깥 탭까지 적어도 알아듣는다", () => {
    for (const q of ["홍길동 방문일자", "홍길동 방문 일자", "방문일자 홍길동", "방문 일자  홍길동 ", "홍길동방문일자", "홍길동 기록 방문 일자", "기록 › 방문 일자 홍길동"])
      expect(finds(q), q).toEqual(["방문 일자:홍길동"]);
    expect(finds("김 철수 생명사랑")).toEqual(["생명사랑:김 철수"]);
    expect(finds("1234 고객")).toEqual(["고객:1234"]);
    expect(finds("감사기록 이사무")).toEqual(["감사 기록:이사무"]);
  });

  it("찾기 칸이 있는 탭 모두에서 되고, 담당자에게 없는 탭은 나오지 않는다", () => {
    for (const tab of ["고객", "상품", "제공 내역", "방문 일자", "생명사랑", "직원", "감사 기록"]) expect(finds(`가나 ${tab}`), tab).toEqual([`${tab}:가나`]);
    for (const tab of ["직원", "감사 기록"]) expect(finds(`가나 ${tab}`, false), tab).toEqual([]);
    for (const tab of ["오늘", "창구", "분류 정책", "PC", "알림", "승인 요청", "계정"]) expect(finds(`가나 ${tab}`), tab).toEqual([]);
  });

  it("탭 이름만, 이름만 적은 것은 아니다", () => {
    for (const q of ["", "방문 일자", "기록 방문일자", "상품 상품", "감사 기록", "관리 직원", "홍길동", "방문"]) expect(finds(q), q).toEqual([]);
  });

  it("찾을 말에 탭 이름이 들어 있으면 떼어 내지 않는다", () => {
    expect(finds("상품 상품권")).toEqual(["상품:상품권"]);
    expect(finds("상품권 상품")).toEqual(["상품:상품권"]);
    expect(finds("상품권 방문 일자")).toEqual(["방문 일자:상품권"]);
  });

  it("없는 탭, 찾기 칸이 없는 탭이 섞인 말도 고객 이름이 아니다. 띄어 적지 않은 이름 끝은 이름이다", () => {
    for (const q of ["홍길동 감사기록", "홍길동 창구", "기록 홍길동", "홍길동 물품 교환", "홍길동 내 요청"]) expect(mixedScreen(q), q).toBeDefined();
    for (const q of ["홍길동", "김오늘", "박계정", "방문"]) expect(mixedScreen(q), q).toBeUndefined();
  });
});

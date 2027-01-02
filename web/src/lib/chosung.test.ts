import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chosungRegex, plainName, searchDelay, useSettledQuery } from "./chosung";
import { josa } from "./josa";

afterEach(() => vi.useRealTimers());

// 지어낸 가짜 이름.
const NAMES = ["홍길동", "홍가다", "한기대", "황 가-도", "김감사", "까치내", "가치내", "이홍구다"];
const hits = (q: string, start: "^" | "" = "") => NAMES.filter((n) => chosungRegex(q, start)?.test(plainName(n)));

describe("초성 찾기(#104)", () => {
  it("자음만 적어도, 글자와 섞어도 찾는다", () => {
    expect(hits("ㅎㄱㄷ")).toEqual(["홍길동", "홍가다", "한기대", "황 가-도", "이홍구다"]);
    expect(hits("ㅎㄱㄷ", "^")).toEqual(["홍길동", "홍가다", "한기대", "황 가-도"]);
    expect(hits("홍ㄱㄷ", "^")).toEqual(["홍길동", "홍가다"]);
    expect(hits("ㅎ 길ㄷ")).toEqual(["홍길동"]);
  });

  it("쌍자음은 따로, 합쳐져 들어온 자음 둘은 나눠 읽는다", () => {
    expect(hits("ㄲㅊ")).toEqual(["까치내"]);
    expect(hits("ㄱㅊ")).toEqual(["가치내"]);
    expect(hits("김ㄳ")).toEqual(["김감사"]);
    for (const [pair, two] of Object.entries({ ㄳ: "ㄱㅅ", ㄵ: "ㄴㅈ", ㄶ: "ㄴㅎ", ㄺ: "ㄹㄱ", ㄻ: "ㄹㅁ", ㄼ: "ㄹㅂ", ㄽ: "ㄹㅅ", ㄾ: "ㄹㅌ", ㄿ: "ㄹㅍ", ㅀ: "ㄹㅎ", ㅄ: "ㅂㅅ" }))
      expect(chosungRegex(pair)?.source).toBe(chosungRegex(two)?.source);
  });

  it("한 글자뿐이거나 자음이 없으면 초성 찾기가 아니고, 정규식 글자는 글자 그대로다", () => {
    for (const q of ["", "ㅎ", " ㅎ-", "ㅏㅏ", "홍길동", "1234"]) expect(chosungRegex(q)).toBeNull();
    expect(chosungRegex("ㄱ.*")!.test("가나다")).toBe(false);
    expect(chosungRegex("(ㄱ)[")!.test("(가)[")).toBe(true);
  });

  it("막 친 자음 하나만 다음 글자를 기다린다", () => {
    const wait = searchDelay("ㅎ");
    expect(wait).toBeGreaterThan(1000);
    expect(searchDelay("홍길동 ㄱ")).toBe(wait);
    for (const q of ["홍", "홍ㄱ", "ㅎㄱ", "ㄳ", "", "1"]) expect(searchDelay(q)).toBe(250);
  });

  it("바로 거르는 목록은 「ㅎ」을 친 동안 앞 말을 그대로 쓰고, 멈춰 있으면 그 글자로 찾는다", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ q }) => useSettledQuery(q), { initialProps: { q: "" } });
    rerender({ q: "ㅎ" });
    expect(result.current).toBe("");
    rerender({ q: "호" });
    expect(result.current).toBe("호");
    rerender({ q: "홍" });
    rerender({ q: "ㅎ" });
    expect(result.current).toBe("홍");
    act(() => vi.advanceTimersByTime(2000));
    expect(result.current).toBe("ㅎ");
  });

  it("자음 뒤의 조사는 자음의 이름대로", () => {
    expect(josa("‘ㅎㄱㄷ’", "(으)로")).toBe("‘ㅎㄱㄷ’으로");
    expect(josa("‘ㄹ’", "(으)로")).toBe("‘ㄹ’로");
    expect(josa("‘ㅎ’", "와/과")).toBe("‘ㅎ’과");
  });
});

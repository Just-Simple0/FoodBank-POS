import { describe, expect, it } from "vitest";
import { finalSound, josa, particle } from "./josa";

describe("josa", () => {
  it("받침이 있으면 을·이·은·과, 없으면 를·가·는·와", () => {
    expect(josa("박구름", "을/를")).toBe("박구름을");
    expect(josa("두유", "을/를")).toBe("두유를");
    expect(josa("박구름", "이/가")).toBe("박구름이");
    expect(josa("책임자", "이/가")).toBe("책임자가");
    expect(josa("담당자", "은/는")).toBe("담당자는");
    expect(josa("참치캔", "은/는")).toBe("참치캔은");
    expect(josa("쌀", "와/과")).toBe("쌀과");
    expect(josa("두부", "와/과")).toBe("두부와");
    expect(josa("책임자", "이에요/예요")).toBe("책임자예요");
    expect(josa("담당", "이에요/예요")).toBe("담당이에요");
  });

  it("(으)로: 받침 없음·ㄹ 받침은 '로', 그 밖의 받침은 '으로'", () => {
    expect(josa("책임자", "(으)로")).toBe("책임자로");
    expect(josa("서울", "(으)로")).toBe("서울로");
    expect(josa("공용 계정", "(으)로")).toBe("공용 계정으로");
  });

  it("숫자는 읽는 소리로 본다", () => {
    expect(josa("1.2.3", "(으)로")).toBe("1.2.3으로"); // 삼
    expect(josa("1.2.0", "이/가")).toBe("1.2.0이"); // 영
    expect(josa("2.0.1", "(으)로")).toBe("2.0.1로"); // 일(ㄹ)
    expect(josa("1.0.2", "이/가")).toBe("1.0.2가"); // 이
    expect(josa("10개", "을/를")).toBe("10개를");
  });

  it("닫는 괄호·따옴표는 건너뛰고 그 앞 글자로 본다", () => {
    expect(josa("백미(4kg)", "을/를")).toBe("백미(4kg)을(를)");
    expect(josa("‘두유’", "(으)로")).toBe("‘두유’로");
    expect(josa("박구름(010-0000-2817)", "을/를")).toBe("박구름(010-0000-2817)을");
  });

  it("영문처럼 받침을 알 수 없으면 둘 다 적는다", () => {
    expect(josa("office-main", "을/를")).toBe("office-main을(를)");
    expect(particle("USB", "이/가")).toBe("이(가)");
    expect(particle("", "은/는")).toBe("은(는)");
    expect(finalSound("office-main")).toBe("unknown");
  });

  it("PC는 받침 없이 읽는다", () => {
    expect(josa("창구 1번 PC", "을/를")).toBe("창구 1번 PC를");
    expect(josa("입구 PC", "(으)로")).toBe("입구 PC로");
  });
});

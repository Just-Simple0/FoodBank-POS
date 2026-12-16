import { describe, expect, it } from "vitest";
import { readFirstSheet, writeSheet } from "../../lib/xlsx";
import { birthGenderFromRrn, rowsFromSheet, templateFile } from "./importFile";

// 모두 지어낸 값. 주민번호 모양도 앞 6자리와 뒤 첫 자리만 의미 있게 지어냈다.
const sheet = (header: string[], rows: string[][], title?: string) => {
  const all = title ? [[title], [], header, ...rows] : [header, ...rows];
  const bytes = writeSheet({ sheetName: "s", header: all[0]!, rows: all.slice(1) });
  return readFirstSheet(bytes);
};

describe("주민번호에서 생년월일·성별", () => {
  it("세기와 성별", () => {
    expect(birthGenderFromRrn("480312-2000000")).toEqual({ birth: "1948-03-12", gender: "여" });
    expect(birthGenderFromRrn("050101-3")).toEqual({ birth: "2005-01-01", gender: "남" });
    expect(birthGenderFromRrn("4803121000000")).toEqual({ birth: "1948-03-12", gender: "남" });
    expect(birthGenderFromRrn("480230-1")).toBeNull();
    expect(birthGenderFromRrn("4803")).toBeNull();
  });
});

describe("칸 맞추기", () => {
  it("제목 줄 아래 머리줄을 찾고, 여러 전화 칸을 모으고, 주민번호는 보내지 않는다", () => {
    const s = sheet(
      ["번호", "성 명", "주민등록번호", "행정동", "주소", "휴대폰", "연락처2", "자택전화", "세대유형", "특이사항"],
      [
        ["1", "김하늘", "480312-2000000", "가나동", "가나로 1", "010-0000-0001", "", "010-0000-0003", "독거", "휠체어"],
        ["2", "이바다", "", "다라동", "", "1000000002", "", "", "", ""],
        ["", "", "", "", "", "", "", "", "", ""],
        ["합계", "", "", "", "", "", "", "", "", ""],
      ],
      "2026년 지원 명단",
    );
    const p = rowsFromSheet(s);
    expect(p.columns.headerRow).toBe(3);
    expect(p.fromRrn).toBe(1);
    expect(p.rows).toEqual([
      {
        row: 4,
        name: "김하늘",
        birth: "1948-03-12",
        gender: "여",
        status: "",
        region1: "가나동",
        address: "가나로 1",
        mobile: "010-0000-0001",
        tel: "010-0000-0003",
        userType: "",
        category: "독거",
        note: "휠체어",
      },
      { row: 5, name: "이바다", birth: "", gender: "", status: "", region1: "다라동", address: "", mobile: "01000000002", tel: "", userType: "", category: "", note: "" },
    ]);
    expect(JSON.stringify(p.rows)).not.toContain("2000000");
  });

  it("생년월일 칸이나 다른 칸에 있는 주민번호도 보내지 않는다", () => {
    const s = sheet(
      ["이름", "생년월일", "비고"],
      [
        ["김하늘", "480312-2000000", "참고 4803122000000"],
        ["이바다", "101013000000", ""],
        ["최별", "520101-1", ""],
        ["박구름", "1950.07.01", ""],
      ],
    );
    const p = rowsFromSheet(s);
    expect(p.rows.map((r) => [r.birth, r.gender, r.note])).toEqual([
      ["1948-03-12", "여", "참고"],
      // 숫자 칸이 앞의 0을 잃은 2000년대생(0101013…)
      ["2001-01-01", "남", ""],
      ["1952-01-01", "남", ""],
      ["1950.07.01", "", ""],
    ]);
    expect(JSON.stringify(p.rows)).not.toMatch(/2000000|3000000/);
  });

  it("이름 칸이 없으면 알려 준다", () => {
    expect(() => rowsFromSheet(sheet(["가", "나"], [["1", "2"]]))).toThrow(/이름 칸/);
  });

  it("양식을 그대로 읽을 수 있다", () => {
    const p = rowsFromSheet(readFirstSheet(templateFile(true)));
    expect(p.rows).toEqual([]);
    expect(p.columns.recognized).toEqual(["이름", "생년월일", "성별", "상태", "행정구역", "주소", "휴대전화", "전화번호", "이용자구분", "이용자분류", "비고"]);
  });
});

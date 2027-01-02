import { describe, expect, it } from "vitest";
import { readFirstSheet, writeSheet } from "../../lib/xlsx";
import { fillTemplate, guideFirst, guideRows } from "../../test/template";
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
        phone1: "",
        phone2: "",
        userType: "",
        category: "독거",
        note: "휠체어",
        broken: [],
      },
      {
        row: 5,
        name: "이바다",
        birth: "",
        gender: "",
        status: "",
        region1: "다라동",
        address: "",
        mobile: "01000000002",
        tel: "",
        phone1: "",
        phone2: "",
        userType: "",
        category: "",
        note: "",
        broken: [],
      },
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
        ["박구름", "1950.07.01", "번호 103124000000"],
        ["최하늘", "530202-2******", "가린 번호 530202-2******"],
        ["정바람", "1955-05-05", "붙은 글자 5505051000000x 끝"],
      ],
    );
    const p = rowsFromSheet(s);
    expect(p.rows.map((r) => [r.birth, r.gender, r.note])).toEqual([
      ["1948-03-12", "여", "참고"],
      // 숫자 칸이 앞의 0을 잃은 2000년대생(0101013…)
      ["2001-01-01", "남", ""],
      ["1952-01-01", "남", ""],
      // 비고에 숫자로 바뀐 12자리 번호도 지운다
      ["1950.07.01", "", "번호"],
      // 뒤를 가린 번호도 생년월일·성별만 읽고 보내지 않는다
      ["1953-02-02", "여", "가린 번호"],
      // 온전한 번호 뒤에 글자가 붙어도 지운다
      ["1955-05-05", "", "붙은 글자 x 끝"],
    ]);
    expect(JSON.stringify(p.rows)).not.toMatch(/\*/);
    expect(JSON.stringify(p.rows)).not.toMatch(/2000000|3000000|103124000000|1000000/);
  });

  it("엑셀 오류 값이 든 줄은 빼지 않고 어느 칸인지 알려 보낸다", () => {
    const p = rowsFromSheet([
      { row: 1, cells: ["번호", "이름", "생년월일", "행정동", "휴대폰"] },
      { row: 2, cells: ["1", "김하늘", "1948-03-12", "가나동", ""] },
      { row: 3, cells: ["2", "", "", "가나동", ""], errors: [1, 2] },
      { row: 4, cells: ["3", "이바다", "1951-01-01", "", ""], errors: [4] },
      { row: 5, cells: ["합계", "", "", "", ""] },
      { row: 6, cells: ["", "", "", "다라동", ""] },
    ]);
    expect(p.rows.map((r) => [r.row, r.broken])).toEqual([
      [2, []],
      [3, ["이름", "생년월일"]],
      [4, ["전화번호"]],
      // 고객 칸에 값이 남은 줄은 서버가 오류로 알려 주도록 보낸다
      [6, []],
    ]);
  });

  it("내보낸 파일처럼 대표·보조 전화가 나뉘면 순서를 그대로 보낸다", () => {
    const s = sheet(
      ["이름", "생년월일", "전화번호", "보조 전화번호"],
      [["김하늘", "1948-03-12", "031-000-0001", "010-0000-0004"]],
    );
    const p = rowsFromSheet(s);
    expect(p.rows[0]).toMatchObject({ phone1: "031-000-0001", phone2: "010-0000-0004", mobile: "", tel: "" });
  });

  it("보조 전화 칸만 이름이 맞으면 앞의 전화 칸을 대표로 본다", () => {
    const s = sheet(["이름", "생년월일", "휴대폰", "보조 전화번호"], [["김하늘", "1948-03-12", "010-0000-0001", "031-000-0001"]]);
    const p = rowsFromSheet(s);
    expect(p.rows[0]).toMatchObject({ phone1: "010-0000-0001", phone2: "031-000-0001", mobile: "", tel: "" });
  });

  it("이름 칸이 없으면 알려 준다", () => {
    expect(() => rowsFromSheet(sheet(["가", "나"], [["1", "2"]]))).toThrow(/이름 칸/);
  });

  it("손대지 않은 양식은 칸은 모두 알아보고 줄은 없다", () => {
    const p = rowsFromSheet(readFirstSheet(templateFile()));
    expect(p.rows).toEqual([]);
    expect(p.columns.recognized).toEqual(["이름 *", "생년월일 *", "성별", "상태", "행정구역", "주소", "전화번호", "보조 전화번호", "이용자구분", "이용자분류", "비고"]);
  });

  // 작성 방법의 예시를 첫 시트에 그대로 적어 올린다.
  const example = { row: 2, name: "홍길동", birth: "1950-03-12", gender: "남", status: "지원", region1: "가나동", address: "가상로 12, 101호", mobile: "", tel: "", phone1: "010-0000-0000", phone2: "02-000-0000", userType: "기초생활", category: "독거", note: "오전 방문", broken: [] };

  it("첫 시트에 적은 줄만 읽고 작성 방법의 예시는 읽지 않는다", () => {
    const filled = fillTemplate(templateFile(), [guideRows(templateFile()).map((r) => r[3]!), ["", "", ""]]);
    expect(rowsFromSheet(readFirstSheet(filled)).rows).toEqual([example]);
  });

  it("작성 방법 시트를 맨 앞으로 옮겨도 고객 시트를 읽는다", () => {
    expect(rowsFromSheet(readFirstSheet(guideFirst(templateFile()))).rows).toEqual([]);
    const filled = fillTemplate(templateFile(), [["김하늘", "19480312"]]);
    expect(rowsFromSheet(readFirstSheet(guideFirst(filled))).rows).toMatchObject([{ row: 2, name: "김하늘", birth: "19480312" }]);
  });
});

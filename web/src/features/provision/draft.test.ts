import { describe, expect, it } from "vitest";
import { hasRrn, stripRrn } from "../../lib/rrn";
import { draftKey, loadDraft, saveDraft } from "./draft";

const day = "2026-12-22";
const key = draftKey(1, 1, day);
const roundTrip = (note: string) => {
  saveDraft(key, { v: 1, active: 1, visitors: [{ customerId: 1, lifelove: false, note, lines: [] }] });
  return { raw: window.localStorage.getItem(key)!, note: loadDraft(key, day)!.visitors[0]!.note };
};

describe("임시 저장의 이번 제공 비고", () => {
  it("주민번호가 없으면 빈칸까지 적은 그대로 되살린다", () => {
    expect(roundTrip("쌀  2포대는 다음에 ").note).toBe("쌀  2포대는 다음에 ");
  });

  it("제공할 때 한 줄로 합쳐져 주민번호 모양이 되는 비고도 남기지 않는다", () => {
    for (const gap of ["\n", "\u2028", "\u2029", "\u0085", "\u0007"]) {
      const { raw, note } = roundTrip(`보호자  연락 900101${gap}1234567 끝`);
      expect(raw).not.toContain("1234567");
      expect(note).toBe("보호자  연락 끝");
    }
  });

  it("예전에 남은 임시 저장을 읽을 때도 같은 규칙으로 뺀다", () => {
    window.localStorage.setItem(
      key,
      JSON.stringify({ v: 1, active: 1, visitors: [{ customerId: 1, lifelove: false, note: "900101\u20281234567", lines: [] }] }),
    );
    expect(loadDraft(key, day)!.visitors[0]!.note).toBe("");
  });
});

describe("stripRrn", () => {
  it("지운 자리의 빈칸만 줄이고, 앞뒤가 이어져 생긴 모양도 지운다", () => {
    expect(stripRrn("가  나 900101-1234567 다  라")).toBe("가  나 다  라");
    expect(stripRrn("900101-1234567 뒤")).toBe("뒤");
    expect(hasRrn(stripRrn("900101 900101-1234567 1234567"))).toBe(false);
  });
});

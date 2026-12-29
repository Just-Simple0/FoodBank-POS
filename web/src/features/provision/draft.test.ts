import { describe, expect, it } from "vitest";
import { hasRrn, stripRrn } from "../../lib/rrn";
import { forgetDraft, oldDrafts } from "./draft";

const day = "2026-12-22";
const key = (user: number, device: number, d = day) => `pos.provision.draft:${user}:${device}:${d}`;
const put = (k: string, visitors: object[], active: number | null = null) => window.localStorage.setItem(k, JSON.stringify({ v: 1, active, visitors }));
const rice = { key: "p1", productId: 1, name: "쌀", category: "곡류", price: 7, quantity: 2 };

describe("예전 임시 저장 읽기", () => {
  it("오늘 이 직원이 남긴 것만(기기 번호는 보지 않고) 돌려주고, 지난 날의 것은 지운다. 다른 직원 것은 그대로 둔다", () => {
    put(key(1, 5), [{ customerId: 7, lifelove: true, note: " 메모 ", lines: [rice] }], 7);
    put(key(2, 5), [{ customerId: 8, lifelove: false, note: "", lines: [] }]);
    put(key(1, 5, "2026-12-21"), [{ customerId: 9, lifelove: false, note: "", lines: [] }]);
    const [d, ...rest] = oldDrafts(1, day);
    expect(rest).toEqual([]);
    expect(d).toMatchObject({ key: key(1, 5), active: 7, visitors: [{ customerId: 7, lifelove: true, note: "메모", lines: [{ product: { id: 1, name: "쌀", category: "곡류", price: 7 }, quantity: 2 }] }] });
    expect(window.localStorage.getItem(key(1, 5, "2026-12-21"))).toBeNull();
    expect(window.localStorage.getItem(key(2, 5))).not.toBeNull();
    forgetDraft(d!.key);
    expect(oldDrafts(1, day)).toEqual([]);
  });

  it("옮기다 닫고 다시 열어도 같은 변경 번호를 준다", () => {
    put(key(1, 1), [{ customerId: 7, lifelove: false, note: "", lines: [rice] }]);
    const ids = oldDrafts(1, day)[0]!.visitors[0]!.ids;
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    const again = oldDrafts(1, day)[0]!.visitors[0]!;
    expect(again.ids).toEqual(ids);
    expect(again.lines).toEqual([{ product: { id: 1, name: "쌀", category: "곡류", price: 7 }, quantity: 2 }]);
  });

  it("비어 있거나 깨진 것은 지운다. 지워진 상품 줄과 비고의 주민번호 모양은 뺀다", () => {
    window.localStorage.setItem(key(1, 1), "{깨짐");
    put(key(1, 2), []);
    put(key(1, 3), [{ customerId: 7, note: "보호자 900101\u20281234567 끝", lines: [{ ...rice, productId: null }, rice] }]);
    const all = oldDrafts(1, day);
    expect(all.map((d) => d.key)).toEqual([key(1, 3)]);
    expect(all[0]!.visitors[0]).toMatchObject({ note: "보호자 끝", lifelove: false, lines: [{ quantity: 2 }] });
    expect(window.localStorage.getItem(key(1, 3))).not.toContain("1234567");
    expect(window.localStorage.getItem(key(1, 1))).toBeNull();
    expect(window.localStorage.getItem(key(1, 2))).toBeNull();
  });
});

describe("stripRrn", () => {
  it("지운 자리의 빈칸만 줄이고, 앞뒤가 이어져 생긴 모양도 지운다", () => {
    expect(stripRrn("가  나 900101-1234567 다  라")).toBe("가  나 다  라");
    expect(stripRrn("900101-1234567 뒤")).toBe("뒤");
    expect(hasRrn(stripRrn("900101 900101-1234567 1234567"))).toBe(false);
  });
});

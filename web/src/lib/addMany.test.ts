import { describe, expect, it } from "vitest";
import type { ProductCheck } from "../api/products";
import { askKey as customerKey, askOf as customerAsk, checkCustomers } from "../features/customers/check";
import { emptyForm, validate, type CustomerForm } from "../features/customers/form";
import { askKey, askOf, checkProducts } from "../features/products/check";
import type { ProductForm } from "../features/products/validate";
import { countResults, twinOf } from "./addMany";

// 모두 지어낸 값.
const A = "2000000000015";
const B = "2000000000022";
const TODAY = "2026-12-22";

describe("저장 전 점검 규칙(#38)", () => {
  it("같은 값을 쓰는 다른 줄 가운데 가장 앞의 것을 찾고, 빈 값은 견주지 않는다", () => {
    const keys = ["a", null, "b", "a", null, "a"];
    expect(keys.map((_, i) => twinOf(keys, i))).toEqual([3, -1, -1, 0, -1, 0]);
  });

  it("상품: 빈 칸·형식·등록된 바코드·서로 같은 바코드는 오류, 이름이 같은 상품은 살펴볼 것", () => {
    const p = (name: string, barcode: string, price = "1"): ProductForm => ({ name, category: "", price, barcode });
    const tuna = { id: 1, name: "참치캔", category: "", price: 1.5, barcode: "8800000001012" };
    const none: ProductCheck = { barcodeOwner: null, sameName: null };
    const forms = [p("콩나물", A), p("깍두기", "2000 0000 0001-5"), p("밀가루", "8800000001012"), p("참치캔", B), p("", "", "1.3"), p("현미", "2000000000039")];
    const found = new Map<string, ProductCheck>([
      [askKey(askOf(forms[0]!)), none],
      [askKey(askOf(forms[1]!)), none],
      [askKey(askOf(forms[2]!)), { barcodeOwner: tuna, sameName: null }],
      [askKey(askOf(forms[3]!)), { barcodeOwner: null, sameName: tuna }],
    ]);
    const r = checkProducts(forms, found, new Map());
    expect(r.map((x) => x.state)).toEqual(["error", "error", "error", "warn", "error", "wait"]);
    expect(r[0]!.messages[0]).toMatch(/적어 둔 2번째 상품과 바코드가 같아요/);
    expect(r[1]!.messages[0]).toMatch(/적어 둔 1번째 상품과 바코드가 같아요/);
    expect(r[2]!.messages).toEqual(["‘참치캔’이 쓰는 바코드예요. 다시 찍거나 바코드 만들기를 눌러 주세요."]);
    expect(r[3]!.messages).toEqual(["이름이 같은 상품이 이미 있어요(바코드 끝 1012). \n다른 상품이면 그대로 둬요."]);
    expect(r[4]!.messages).toHaveLength(3);
    expect(countResults(r)).toEqual({ ok: 0, warn: 1, error: 4, wait: 1 });
    // 서버가 막은 줄은 고칠 때까지(새 값이 될 때까지) 오류로 남는다
    const only = [forms[3]!];
    expect(checkProducts(only, found, new Map([[only[0]!, "막힘"]]))[0]).toEqual({ state: "error", messages: ["막힘"] });
    expect(checkProducts([{ ...only[0]! }], found, new Map([[only[0]!, "막힘"]]))[0]!.state).toBe("warn");
  });

  it("고객: 빈 칸·형식은 오류, 이미 있거나 서로 같은 분은 살펴볼 것(막지 않음)", () => {
    const c = (name: string, birth: string): CustomerForm => ({ ...emptyForm(), name, birth });
    const forms = [c("박구름", "1948-03-12"), c("박 구름", "19480312"), c("서다온", "1955-13-02"), c("한가람", "1952.4.3")];
    const found = new Map([
      [customerKey(customerAsk(forms[0]!, TODAY)), [{ id: 1, region1: "가나동", lastVisit: "2026-12-18" }, { id: 2, region1: "", lastVisit: null }]],
      [customerKey(customerAsk(forms[3]!, TODAY)), []],
    ]);
    const r = checkCustomers(forms, TODAY, found, new Map());
    expect(r.map((x) => x.state)).toEqual(["warn", "warn", "error", "ok"]);
    expect(r[0]!.messages).toEqual([
      "이름·생년월일이 같은 고객이 이미 있어요(가나동 · 최근 방문 2026. 12. 18. 외 1명). 다른 분이면 그대로 둬요.",
      "적어 둔 2번째 분과 이름·생년월일이 같아요. 다른 분이면 그대로 둬요.",
    ]);
    expect(r[2]!.messages).toEqual(["생년월일이 달력에 없는 날짜예요. 월과 일을 다시 봐 주세요."]);
  });
});

describe("고객 칸의 오류 글", () => {
  const errorsOf = (f: Partial<CustomerForm>) => validate({ ...emptyForm(), name: "서다온", birth: "1955-03-02", ...f }, TODAY).errors;

  it.each([
    ["480905", /네 자리 연도로 적어 주세요/],
    ["가나다", /네 자리 연도로 적어 주세요/],
    ["1948-13-01", /달력에 없는 날짜/],
    ["1948-02-30", /달력에 없는 날짜/],
    ["1899-12-31", /1900년보다 앞선 날짜/],
    ["2026-12-31", /오늘보다 뒤인 날짜/],
  ])("생년월일 %s는 틀린 까닭을 그대로 말한다", (birth, why) => {
    expect(errorsOf({ birth }).birth).toMatch(why);
    const [row] = checkCustomers([{ ...emptyForm(), name: "서다온", birth }], TODAY, new Map(), new Map());
    expect(row!.messages[0]).toMatch(/^생년월일이 /);
  });

  it.each([
    ["12345", /0으로 시작하는/],
    ["가나다", /0으로 시작하는/],
    ["1234567890", /0으로 시작하는/],
    ["010-12", /짧아요/],
    ["010-0000-000012", /길어요/],
    ["010-가나-0001", /숫자로 적어/],
  ])("전화번호 %s는 틀린 까닭을 그대로 말한다", (phone, why) => {
    expect(errorsOf({ phonePrimary: phone }).phonePrimary).toMatch(why);
    expect(errorsOf({ phoneSecondary: phone }).phoneSecondary).toMatch(why);
  });
});

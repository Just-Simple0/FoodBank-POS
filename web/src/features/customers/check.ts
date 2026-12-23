import type { SameCustomer } from "../../api/customers";
import { twinOf, type CheckResult } from "../../lib/addMany";
import { formatDay } from "../../lib/format";
import { BIRTH_FORMAT, FIELDS, parseBirth, validate, type CustomerForm } from "./form";

/** 이름 견주기: 공백·하이픈·대소문자 무시(서버 normalizeName과 같음). */
const nameKey = (s: string) => s.toLowerCase().replace(/[\s-]/g, "");

/** 서버에 견줘 달라고 보내는 값. 같은 값이면 같은 답이다. */
export const askOf = (f: CustomerForm, today: string) => ({ name: nameKey(f.name).slice(0, 200), birth: parseBirth(f.birth, today) ?? "" });
export const askKey = (a: { name: string; birth: string }) => `${a.name}|${a.birth}`;

/** 점검 줄에 보일 오류들. 생년월일은 무엇이 틀렸는지 줄만 보고 알 수 있게 적는다. */
function formErrors(f: CustomerForm, today: string): string[] {
  const { errors } = validate(f, today);
  return FIELDS.flatMap((k) => (!errors[k] ? [] : k === "birth" && f.birth.trim() ? [errors.birth === BIRTH_FORMAT ? "생년월일이 맞지 않아요. 1955-03-02처럼 적어 주세요." : `생년월일이 ${errors.birth}`] : [errors[k]]));
}

/**
 * 저장 전 점검(CUS-10): 오류(막음)는 빈 칸·형식. 살펴볼 것(막지 않음)은 이름·생년월일이 같은 고객이 이미 있거나 적어 둔 분끼리 같은 것.
 * found는 서버가 견준 결과(askKey로 찾는다), blocked는 저장하려다 서버가 막은 까닭.
 */
export function checkCustomers(forms: readonly CustomerForm[], today: string, found: ReadonlyMap<string, SameCustomer[]>, blocked: ReadonlyMap<CustomerForm, string>): CheckResult[] {
  const asks = forms.map((f) => askOf(f, today));
  const keys = asks.map((a) => (a.name && a.birth ? askKey(a) : null));
  return forms.map((f, i) => {
    const errors = formErrors(f, today);
    const why = blocked.get(f);
    if (errors.length === 0 && why) errors.push(why);
    if (errors.length) return { state: "error", messages: errors };
    const same = found.get(askKey(asks[i]!));
    if (!same) return { state: "wait", messages: [] };
    const messages: string[] = [];
    const first = same[0];
    if (first) {
      const who = [first.region1, `최근 방문 ${first.lastVisit ? formatDay(first.lastVisit) : "기록 없음"}`].filter(Boolean).join(" · ");
      messages.push(`이름·생년월일이 같은 고객이 이미 있어요(${who}${same.length > 1 ? ` 외 ${same.length - 1}명` : ""}). 다른 분이면 그대로 둬요.`);
    }
    const twin = twinOf(keys, i);
    if (twin >= 0) messages.push(`적어 둔 ${twin + 1}번째 분과 이름·생년월일이 같아요. 다른 분이면 그대로 둬요.`);
    return { state: messages.length ? "warn" : "ok", messages };
  });
}

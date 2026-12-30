import { holdsUnsaved } from "../lib/useUnloadAsk";

/** 이 창의 번호. 새로 고치면 바뀐다. 업데이트하기 전에 어느 화면에 적다 만 것이 있는지 가르는 데만 쓴다. */
export const SCREEN_ID = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");

let told: boolean | null = null;
/** 내 상태를 물을 때 적다 만 것이 있는지만 함께 알린다. 무엇을 적었는지는 보내지 않는다. */
export function screenHeader(): Record<string, string> {
  told = holdsUnsaved();
  return { "X-Pos-Screen": `${SCREEN_ID};${told ? 1 : 0}` };
}
/** 마지막으로 알린 뒤 달라졌는지. */
export const screenChanged = () => told !== holdsUnsaved();

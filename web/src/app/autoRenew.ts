import { useEffect, useRef, useState } from "react";
import { requestsGoing } from "../api/http";
import { hasLastingToast } from "../components/toast";
import { reloadPage } from "../lib/reloadPage";
import { holdsUnsaved } from "../lib/useUnloadAsk";
import { renewHeld } from "../lib/useHoldRenew";

/**
 * 업데이트가 끝난 뒤 옛 화면이 스스로 새로 고치기(설계 1장).
 * - 「끝나면 모든 PC 자동 새로고침」을 켰으면 모든 화면이, 껐으면 업데이트를 누른 화면만.
 * - 적다 만 것(치워 둔 화면까지), 열린 판이나 창, 보내는 중인 것이 있으면 없어질 때까지 기다린다. 그동안 옆 줄의 단추는 그대로 있다.
 * - 새로 고쳐도 옛 화면이 또 열리면(새 파일을 받지 못함) 되풀이하지 않는다.
 */

/** 이 창에서 업데이트를 누른 버전. 새로 고치면 사라진다. */
let started: string | null = null;
export const markUpdateStarted = (to: string | null) => void (started = to);
export const startedHere = (to: string) => started === to;

const TRIED = "pos.renewed";

/** 이 빌드로 새로 고치기를 한 번만 한다. 이미 해 봤거나 적어 둘 수 없으면(되풀이를 막을 길이 없음) 하지 않는다. */
export function renewOnce(web: readonly string[]) {
  const build = web.join(" ");
  try {
    if (sessionStorage.getItem(TRIED) === build) return;
    sessionStorage.setItem(TRIED, build);
  } catch {
    return;
  }
  reloadPage();
}
/** 새 화면이 열렸다. 되돌렸다가 같은 버전으로 다시 올릴 때도 새로 고치게 잊는다. */
export function forgetRenewed() {
  try {
    sessionStorage.removeItem(TRIED);
  } catch {
    // 적어 둔 것도 없다.
  }
}

/** 손을 댄 뒤 이만큼은 기다린다. 바코드를 찍거나 막 저장한 손 밑에서 화면이 바뀌지 않게. */
const QUIET_MS = 2_000;
const CHECK_MS = 500;
const INPUTS = ["keydown", "pointerdown", "wheel"] as const;

const isText = (el: Element | null): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit", "file"].includes(el.type));

/** 화면에 새로 고치면 잃는 것이 보이는지: 열린 창·달력·목록, 적는 중인 칸, 넣다 만 PIN·암호, 읽지 않은 오류. */
function inUse(): boolean {
  const at = document.activeElement;
  return (
    renewHeld() ||
    document.querySelector('[role="dialog"], [role="alertdialog"], [role="listbox"]') !== null ||
    (isText(at) && at.value !== "") ||
    [...document.querySelectorAll<HTMLInputElement>('input[type="password"]')].some((el) => el.value !== "") ||
    hasLastingToast()
  );
}

/**
 * web이 있으면(스스로 새로 고칠 옛 화면) 잃을 것이 없을 때 새로 고친다.
 * picking이면 직원 고르기 화면이라 직접 하지 않고, 치워 둔 화면에 잃을 것이 없는지만 돌려준다(적던 PIN은 그 화면이 안다).
 * away: 치워 둔 화면에 보내지 못했거나 읽지 않은 것이 있는지.
 */
export function useAutoRenew(web: readonly string[] | null, picking: boolean, away: () => boolean): boolean {
  const [free, setFree] = useState(false);
  const latest = useRef(away);
  useEffect(() => {
    latest.current = away;
  });
  useEffect(() => {
    if (!web) return;
    let last = performance.now();
    const onInput = () => void (last = performance.now());
    for (const type of INPUTS) window.addEventListener(type, onInput, { capture: true, passive: true });
    const check = () => {
      const { reads, writes } = requestsGoing();
      const clear = !holdsUnsaved() && writes === 0 && !latest.current();
      setFree(clear);
      if (!picking && clear && reads === 0 && performance.now() - last >= QUIET_MS && !inUse()) renewOnce(web);
    };
    const timer = window.setInterval(check, CHECK_MS);
    return () => {
      window.clearInterval(timer);
      for (const type of INPUTS) window.removeEventListener(type, onInput, { capture: true });
      setFree(false);
    };
  }, [web, picking]);
  return web !== null && free;
}

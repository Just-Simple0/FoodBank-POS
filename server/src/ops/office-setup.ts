import type { AccountKind, ManagerPin } from "../manager.js";
import { normalizeLogin } from "../identity.js";
import { weakPinReason } from "../pin.js";
import { HOW_TO_SWITCH, isYes, LEFT_SWITCH, SAME_AS_MANAGER } from "./main-pc.js";

/**
 * 창에서 하는 `pos prepare`와 `pos setup --service`의 마무리(설치 마법사는 installer-steps.ts가 한다).
 * 이 PC의 Tailscale 계정을 공용 계정으로 등록하고 책임자의 PIN을 정해, 직원 고르기 + PIN이 바로 나오게 한다.
 * 물어볼 수 있는 창에서만 부른다. 묻고 나서만 바꾼다.
 */

export interface OfficeDeps {
  log: (m: string) => void;
  ask: (q: string) => Promise<string>;
  /** 화면에 보이지 않게 묻는다(PIN). */
  askHidden: (q: string) => Promise<string>;
  accountKind: (login: string) => Promise<AccountKind>;
  registerShared: (login: string) => Promise<Exclude<AccountKind, "new">>;
  managers: () => Promise<ManagerPin[]>;
  setPin: (login: string, pin: string) => Promise<"set" | "exists" | "missing">;
}

export const LEFT_SHARED = "이 PC의 계정을 공용 계정으로 정하기(pos prepare 또는 관리 → 사용자 관리)";
export const LEFT_PIN = "책임자의 PIN 정하기(pos prepare)";

const PIN_TRIES = 3;

/** 못 끝낸 것을 한 줄씩 돌려준다. login은 이 PC의 Tailscale 계정(로그인 전이면 빈 글자). */
export async function finishOffice(d: OfficeDeps, login: string): Promise<string[]> {
  const left: string[] = [];
  d.log("");
  d.log("── 직원 고르기와 PIN");
  if (login) left.push(...(await sharedAccount(d, normalizeLogin(login))));
  left.push(...(await managerPin(d)));
  return left;
}

async function sharedAccount(d: OfficeDeps, login: string): Promise<string[]> {
  let kind = await d.accountKind(login);
  if (kind === "new") {
    d.log(`   이 PC의 Tailscale 계정(${login})을 공용 계정으로 등록하면, 이 계정으로 로그인한 사무실 PC에서는 직원을 고르고 PIN을 넣어 써요.`);
    if (!isYes(await d.ask("   사무실 공용 계정으로 등록할까요? (y를 누르고 Enter): "))) return [LEFT_SHARED];
    kind = await d.registerShared(login);
    if (kind === "shared") {
      d.log("   등록했어요.");
      return [];
    }
  }
  if (kind === "shared") {
    d.log(`   이 PC의 계정(${login})은 공용 계정이에요.`);
    return [];
  }
  if (kind === "manager") {
    d.log(`   주의: ${SAME_AS_MANAGER}`);
    d.log(`   ${HOW_TO_SWITCH} 바꾼 뒤 pos prepare를 다시 하세요.`);
    return [LEFT_SWITCH];
  }
  if (kind === "disabled") {
    d.log(`   이 PC의 계정(${login})은 책임자가 사용 중지했어요. 관리 → 사용자 관리에서 다시 사용하게 한 뒤 공용 계정으로 정하세요.`);
    return [LEFT_SHARED];
  }
  d.log(`   이 PC의 계정(${login})은 공용 계정으로 쓸 수 없어요. 사무실 공용 계정으로 로그인하세요.`);
  return [LEFT_SWITCH];
}

async function managerPin(d: OfficeDeps): Promise<string[]> {
  const managers = await d.managers();
  // 한 명이라도 PIN이 있으면 그 책임자가 화면에서 나머지에게 임시 PIN을 준다.
  if (!managers.length || managers.some((m) => m.hasPin)) return [];
  d.log("   PIN이 있는 책임자가 아직 없어요. 사무실 PC에서 책임자를 고르려면 PIN이 필요해요.");
  if (!isYes(await d.ask("   지금 책임자의 PIN을 정할까요? 책임자 본인이 넣어야 해요. (y를 누르고 Enter): "))) return [LEFT_PIN];

  const nameOf = (m: ManagerPin) => (m.name && m.name !== m.login ? `${m.name}(${m.login})` : m.login);
  let who = managers[0]!;
  if (managers.length > 1) {
    managers.forEach((m, i) => d.log(`     ${i + 1}. ${nameOf(m)}`));
    const n = Number((await d.ask("   누구의 PIN인가요? 번호를 적고 Enter: ")).trim());
    const pick = Number.isInteger(n) ? managers[n - 1] : undefined;
    if (!pick) {
      d.log("   없는 번호라 정하지 않았어요.");
      return [LEFT_PIN];
    }
    who = pick;
  }
  d.log(`   ${nameOf(who)}의 PIN을 정해요. 숫자 6자리예요. 넣는 숫자는 화면에 보이지 않아요.`);
  for (let i = 0; i < PIN_TRIES; i++) {
    const pin = (await d.askHidden("   PIN: ")).trim();
    const weak = weakPinReason(pin);
    if (weak) {
      d.log(`   ${weak} 다시 정해 주세요.`);
      continue;
    }
    if ((await d.askHidden("   한 번 더: ")).trim() !== pin) {
      d.log("   두 번 넣은 숫자가 달라요. 다시 정해 주세요.");
      continue;
    }
    const r = await d.setPin(who.login, pin);
    if (r === "missing") break;
    d.log(r === "set" ? "   PIN을 정했어요. 다른 사람에게 알려 주지 마세요." : "   그사이 PIN이 정해져 있어 바꾸지 않았어요.");
    return [];
  }
  d.log("   PIN을 정하지 못했어요.");
  return [LEFT_PIN];
}

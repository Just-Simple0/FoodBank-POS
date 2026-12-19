import crypto from "node:crypto";
import { promisify } from "node:util";

/**
 * 메인 PC(공용 계정의 기기)에서 직원을 고른 뒤 넣는 6자리 PIN.
 * 숫자 6자리는 경우의 수가 적어 해시만으로는 지킬 수 없다. 5번 틀리면 잠그는 것이 주된 방어이고,
 * 해시는 DB가 새어도 바로 읽히지 않게 느린 scrypt로 둔다(새 의존성 없이 Node 기본).
 */

export const PIN_LENGTH = 6;
export const PIN_MAX_FAILS = 5;

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, opts: crypto.ScryptOptions) => Promise<Buffer>;
// 16MiB 메모리, 한 번에 수십 ms. 잠금이 시도 수를 막으므로 이 정도면 된다.
const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 32;
const MAXMEM = 64 * 1024 * 1024;

export function isPinShape(pin: string): boolean {
  return /^\d{6}$/.test(pin);
}

/**
 * 직원이 정하는 PIN으로 쓰기에 너무 쉬운지. 모양이 틀리면 그 이유, 괜찮으면 null.
 * 같은 숫자 반복(000000)과 1씩 오르거나 내리는 줄(123456, 987654)만 막는다.
 */
export function weakPinReason(pin: string): string | null {
  if (!isPinShape(pin)) return "PIN은 숫자 6자리예요.";
  const d = [...pin].map(Number);
  if (d.every((x) => x === d[0])) return "같은 숫자만 쓴 PIN은 쓸 수 없어요.";
  const steps = d.slice(1).map((x, i) => x - d[i]!);
  if (steps.every((s) => s === 1) || steps.every((s) => s === -1)) return "123456처럼 이어지는 숫자는 쓸 수 없어요.";
  return null;
}

export async function hashPin(pin: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pin, salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return ["scrypt", N, R, P, salt.toString("base64"), key.toString("base64")].join("$");
}

/** 저장된 해시와 맞는지. 모양이 이상한 해시는 맞지 않는 것으로 본다. */
export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [n, r, p] = parts.slice(1, 4).map(Number);
  const salt = Buffer.from(parts[4]!, "base64");
  const want = Buffer.from(parts[5]!, "base64");
  // 저장된 값이 터무니없는 비용을 요구해 서버를 멈추게 하지 않게 우리가 쓰는 값만 받는다.
  if (n !== N || r !== R || p !== P || salt.length !== 16 || want.length !== KEYLEN) return false;
  const got = await scrypt(pin, salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return crypto.timingSafeEqual(got, want);
}

/** 맞는 해시가 없을 때도 같은 시간이 걸리게 비교할 가짜 해시(직원이 있는지 시간으로 알 수 없게). */
let dummy: Promise<string> | null = null;
export function dummyPinHash(): Promise<string> {
  dummy ??= hashPin("000000");
  return dummy;
}

/** 세션 쿠키 값. 32바이트 무작위, DB에는 sha256만 둔다. */
export function newSessionToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function tokenHash(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

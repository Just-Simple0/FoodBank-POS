import crypto from "node:crypto";

/**
 * 등록된 PC를 알아보는 데 쓰는 것들: 브라우저가 만든 공개 키, 한 번짜리 문제, 한 시간짜리 기기 세션 쿠키 값.
 * 바깥 포트는 누구나 두드릴 수 있으므로, 등록 안 된 요청은 되도록 DB나 쌓이는 메모리를 쓰지 않고 돌려보낸다.
 * 문제와 쿠키는 서버 비밀값으로 만든 표시(HMAC)를 붙여 보내고 따로 적어 두지 않는다.
 * 비밀값은 프로세스마다 새로 만든다: 다시 시작하면 등록된 PC가 저절로 한 번 더 서명해 새 세션을 받는다.
 */

/** 문제에 답할 시간. */
export const CHALLENGE_TTL_MS = 2 * 60_000;
/** 기기 세션(쿠키)의 길이. */
export const DEVICE_SESSION_MS = 60 * 60_000;

/** 무엇을 하려고 서명했는지. 세션을 받으려던 서명을 등록에 쓰거나 그 반대로 쓸 수 없게 서명하는 글에 넣는다. */
export type ProofPurpose = "session" | "register";

/** 브라우저가 서명하는 글. 화면의 코드와 글자까지 같아야 한다. */
export const proofText = (purpose: ProofPurpose, challenge: string) => `foodbank-pos:${purpose}:${challenge}`;

/** P-256 공개 키의 SPKI는 늘 91바이트다. */
const SPKI_BYTES = 91;

const b64 = (s: string): Buffer | null => {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  const buf = Buffer.from(s, "base64url");
  // 같은 바이트를 여러 글자로 적을 수 없게(끝의 남는 비트) 되돌려 견준다.
  return buf.toString("base64url") === s ? buf : null;
};

/** 브라우저가 보낸 공개 키(SPKI, base64url). ECDSA P-256이 아니면 null. */
export function readPublicKey(spki: string): { spki: string; keyId: string } | null {
  const der = b64(spki);
  if (!der || der.length !== SPKI_BYTES) return null;
  try {
    const key = crypto.createPublicKey({ key: der, format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return null;
    // 같은 키를 다른 모양으로 보내 두 번 등록하지 못하게, 표준 모양과 같을 때만 받는다.
    if (!key.export({ format: "der", type: "spki" }).equals(der)) return null;
  } catch {
    return null;
  }
  return { spki, keyId: keyIdOf(der) };
}

const keyIdOf = (der: Buffer) => crypto.createHash("sha256").update(der).digest("base64url");

/** 서명이 맞는지. WebCrypto의 ECDSA 서명은 r과 s를 이은 64바이트다. */
export function verifyProof(spki: string, purpose: ProofPurpose, challenge: string, signature: string): boolean {
  const sig = b64(signature);
  const der = b64(spki);
  if (!sig || sig.length !== 64 || !der) return false;
  try {
    const key = crypto.createPublicKey({ key: der, format: "der", type: "spki" });
    return crypto.verify("sha256", Buffer.from(proofText(purpose, challenge)), { key, dsaEncoding: "ieee-p1363" }, sig);
  } catch {
    return false;
  }
}

/** 문제와 기기 세션 쿠키 값을 만들고 확인한다. */
export class DeviceTokens {
  private readonly secret = crypto.randomBytes(32);
  /** 이미 쓴 문제와 그 문제가 끝나는 때. 서명까지 맞은 것만 적으므로 등록 안 된 사람이 채울 수 없다. */
  private readonly used = new Map<string, number>();

  constructor(private readonly now: () => Date) {}

  private mac(label: string, body: string): string {
    return crypto.createHmac("sha256", this.secret).update(`${label}|${body}`).digest("base64url");
  }

  private open(label: string, value: string): string | null {
    const dot = value.lastIndexOf(".");
    if (dot < 0) return null;
    const body = value.slice(0, dot);
    const want = Buffer.from(this.mac(label, body));
    const got = Buffer.from(value.slice(dot + 1));
    return got.length === want.length && crypto.timingSafeEqual(got, want) ? body : null;
  }

  newChallenge(): string {
    const body = `${crypto.randomBytes(16).toString("base64url")}.${this.now().getTime() + CHALLENGE_TTL_MS}`;
    return `${body}.${this.mac("challenge", body)}`;
  }

  /** 우리가 냈고 아직 쓸 수 있는 문제인지(쓴 것으로 적지는 않는다). */
  challengeOk(challenge: string): boolean {
    const body = this.open("challenge", challenge);
    if (!body) return false;
    return Number(body.slice(body.indexOf(".") + 1)) > this.now().getTime() && !this.used.has(challenge);
  }

  /** 문제를 쓴 것으로 적는다. 이미 썼거나 끝났으면 false. 확인과 적기 사이에 다른 요청이 끼지 못한다(기다리는 곳이 없음). */
  spendChallenge(challenge: string): boolean {
    if (!this.challengeOk(challenge)) return false;
    const now = this.now().getTime();
    for (const [c, until] of this.used) if (until <= now) this.used.delete(c);
    this.used.set(challenge, now + CHALLENGE_TTL_MS);
    return true;
  }

  deviceCookie(deviceId: number, epoch: number): string {
    const body = `${deviceId}.${epoch}.${this.now().getTime() + DEVICE_SESSION_MS}`;
    return `${body}.${this.mac("device", body)}`;
  }

  /** 우리가 준, 아직 끝나지 않은 쿠키면 기기 번호와 그때의 판. 기기가 지금도 쓸 수 있는지는 DB에서 따로 본다. */
  readDeviceCookie(value: string): { deviceId: number; epoch: number } | null {
    const body = this.open("device", value);
    if (!body) return null;
    const [deviceId, epoch, until] = body.split(".").map(Number);
    if (deviceId === undefined || epoch === undefined || until === undefined || until <= this.now().getTime()) return null;
    return { deviceId, epoch };
  }
}

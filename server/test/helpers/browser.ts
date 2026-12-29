import { createHash, webcrypto } from "node:crypto";
import request from "supertest";
import type { createApp } from "../../src/app.js";
import { proofText, type ProofPurpose } from "../../src/device-key.js";

/** 시험에서 다른 PC가 여는 앱 주소. 예시용이다. */
export const PUBLIC_ORIGIN = "https://main-pc.example.ts.net";
export const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

type App = ReturnType<typeof createApp>;

/** 쿠키를 들고 다니는 브라우저 하나. */
export class Browser {
  readonly cookies = new Map<string, string>();
  constructor(
    public app: App,
    private readonly headers: Record<string, string> = {},
  ) {}

  private send(r: request.Test) {
    for (const [k, v] of Object.entries(this.headers)) r.set(k, v);
    const jar = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (jar) r.set("Cookie", jar);
    return r.then((res) => {
      for (const c of (res.headers["set-cookie"] as unknown as string[] | undefined) ?? []) {
        const [pair] = c.split(";");
        const eq = pair!.indexOf("=");
        this.cookies.set(pair!.slice(0, eq), pair!.slice(eq + 1));
      }
      return res;
    });
  }
  get = (p: string) => this.send(request(this.app).get(p));
  post = (p: string, body: object = {}) => this.send(request(this.app).post(p).send(body));
  patch = (p: string, body: object = {}) => this.send(request(this.app).patch(p).send(body));
  put = (p: string, body: object = {}) => this.send(request(this.app).put(p).send(body));
}

const subtle = webcrypto.subtle;
const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64url");

/** 다른 PC의 브라우저. 실제 브라우저처럼 WebCrypto로 꺼낼 수 없는 키를 만들고 서명한다. */
export class PublicBrowser extends Browser {
  private keys!: webcrypto.CryptoKeyPair;
  publicKey = "";
  keyId = "";

  static async open(app: App, ua = CHROME): Promise<PublicBrowser> {
    const b = new PublicBrowser(app, { Host: new URL(PUBLIC_ORIGIN).host, "User-Agent": ua });
    await b.newKey();
    return b;
  }

  async newKey(): Promise<void> {
    this.keys = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const spki = await subtle.exportKey("spki", this.keys.publicKey);
    this.publicKey = b64(spki);
    this.keyId = createHash("sha256").update(Buffer.from(spki)).digest("base64url");
  }

  async challenge(): Promise<string> {
    const r = await this.post("/api/device/challenge");
    if (r.status !== 200) throw new Error(`challenge ${r.status}`);
    return r.body.challenge as string;
  }

  async sign(purpose: ProofPurpose, challenge: string): Promise<string> {
    return b64(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.keys.privateKey, Buffer.from(proofText(purpose, challenge))));
  }

  async register(by: { token: string } | { code: string }) {
    const challenge = await this.challenge();
    return this.post("/api/register", { ...by, publicKey: this.publicKey, challenge, signature: await this.sign("register", challenge) });
  }

  /** 새 기기 세션 받기(화면의 api 클라이언트가 401 DEVICE_SESSION을 받으면 하는 일). */
  async renew(given?: string) {
    const challenge = given ?? (await this.challenge());
    return this.post("/api/device/session", { keyId: this.keyId, challenge, signature: await this.sign("session", challenge) });
  }
}

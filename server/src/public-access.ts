import fs from "node:fs";
import path from "node:path";
import type { AccessHub } from "./access-hub.js";
import { funnelUse, exposesLocalPort, readFunnelConfig, readFunnelNode, turnFunnelOn, turnOurFunnelOff } from "./tailscale/funnel.js";
import type { TailscaleExec } from "./tailscale/self.js";

/**
 * 다른 PC가 여는 앱 주소를 지킨다. 켜지면 바깥 포트부터 잡고(그 번호를 쓰는 남의 프로그램이 인터넷에 이어지지 않게. 주소를 알기 전에는
 * 모든 요청을 거절한다), 앱(서비스)이 도는 동안 30초마다 Tailscale을 보고,
 * - 주소가 정해지면 Funnel을 켠다. 앱을 끌 때는 포트를 놓기 전에 Funnel부터 끈다. 다시 켜지면 저절로 다시 연다.
 * - Tailscale 계정이나 PC 이름이 바뀌면 새 주소로 다시 켜고, 앱도 그 주소만 받는다(다시 시작하지 않는다).
 * - 443을 다른 설정이 쓰고 있으면 덮어쓰지 않고 알리기만 한다.
 * PUBLIC_ACCESS=off면 열지 않는다. 그 전에 켜 둔 우리 Funnel이 남아 있으면 끈다.
 */

/**
 * off: 꺼 둠, checking: 아직 보는 중, on: 열려 있음, no_tailscale: Tailscale이 없거나 로그인 전이거나 이름이 없음,
 * not_allowed: 관리 콘솔에서 HTTPS 인증서와 Funnel을 허용해야 함(열린 채로 허용만 없어졌으면 주소는 그대로 받는다), conflict: 443을 다른 설정이 씀, failed: 그 밖의 실패.
 */
export type PublicState = "off" | "checking" | "on" | "no_tailscale" | "not_allowed" | "conflict" | "failed";

/** 책임자 화면에 보낼 것(GET /api/admin/public-address). */
export interface PublicAddress {
  state: PublicState;
  /** 다른 PC가 여는 주소. on이 아니면 마지막으로 열려 있던 주소(없으면 null). */
  url: string | null;
  /** 주소가 바뀐 때. 바뀐 적이 없으면 null. */
  changedAt: string | null;
  /** 바뀌기 전 주소. 거기에 등록한 PC는 새 주소에서 다시 등록해야 한다. */
  previousUrl?: string;
  /** on이 아닌 까닭이나 할 일. 그대로 보여 줘도 된다. */
  message?: string;
  /** Tailscale 설정이 메인 PC 전용 포트를 밖으로 잇고 있음. 바로 꺼야 한다. */
  localPortExposed?: true;
}

interface SavedAddress {
  url: string | null;
  changedAt: string | null;
  previousUrl?: string;
  /** 우리 Funnel이 넘기던 바깥 포트. PUBLIC_PORT를 바꿔도 예전 것을 알아보고 끄려고 적는다. 끄면 지운다. */
  port?: number;
}

/** 마지막 주소를 적어 두는 파일. 앱이 꺼진 사이에 바뀐 것도 알아채려고 둔다. 비밀값이 아니다. */
export interface AddressStore {
  read(): SavedAddress;
  write(a: SavedAddress): void;
}

/** 설정 파일(pos.env) 옆에 둔다. */
export const addressFile = (envFile: string) => path.join(path.dirname(path.resolve(envFile)), "public-address.json");

export function fileAddressStore(file: string): AddressStore {
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    read() {
      try {
        const r = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
        const previousUrl = str(r.previousUrl);
        const port = Number.isInteger(r.port) && (r.port as number) > 0 && (r.port as number) < 65536 ? { port: r.port as number } : {};
        return { url: str(r.url), changedAt: str(r.changedAt), ...(previousUrl ? { previousUrl } : {}), ...port };
      } catch {
        return { url: null, changedAt: null };
      }
    },
    write(a) {
      fs.writeFileSync(file, `${JSON.stringify(a)}\n`, { mode: 0o600 });
    },
  };
}

/** 앱 밖에서(pos public-access off, 등록 지우기) 우리 Funnel을 끈다. 예전 포트로 켜 둔 것도 우리 것이다. */
export function closeOurFunnel(exec: TailscaleExec, publicPort: number, store: AddressStore): ReturnType<typeof turnOurFunnelOff> {
  return turnOurFunnelOff(exec, ourPorts(publicPort, store.read()));
}

const ourPorts = (publicPort: number, saved: SavedAddress) => [...new Set([publicPort, saved.port ?? publicPort])];

export interface PublicAccessDeps {
  enabled: boolean;
  publicPort: number;
  localPort: number;
  hub: AccessHub;
  /** 볼 때마다 tailscale.exe를 다시 찾는다(앱이 도는 중에 깔 수 있다). signal은 앱을 끌 때 띄운 명령을 그만두게 한다. */
  exec: (signal: AbortSignal) => TailscaleExec;
  /** 바깥 포트를 연다. 열지 못하면(다른 프로그램이 씀) null. */
  listen: () => Promise<{ close: () => Promise<void> } | null>;
  store: AddressStore;
  log: (msg: string) => void;
  now?: () => Date;
  everyMs?: number;
  /** 앱을 끌 때 Funnel이 꺼지기를 기다리는 시간. */
  offMs?: number;
}

const EVERY_MS = 30_000;
/** 꺼 두었을 때는 남이 메인 PC 전용 포트를 밖에 잇지 않았는지만 가끔 본다. */
const EVERY_OFF_MS = 10 * 60_000;
/** 서비스 관리자는 30초 뒤 앱을 강제로 끊는다. 그보다 넉넉히 짧게. */
const OFF_MS = 8_000;

export class PublicAccess {
  private state: PublicState;
  private message = "";
  private exposed = false;
  private saved: SavedAddress;
  private outside: { close: () => Promise<void> } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private readonly quit = new AbortController();
  private lastLog = "";

  constructor(private readonly d: PublicAccessDeps) {
    if (d.publicPort === d.localPort) throw new Error("바깥 포트는 메인 PC 전용 포트와 달라야 해요.");
    this.state = d.enabled ? "checking" : "off";
    this.saved = d.store.read();
    d.hub.noAddress = this.whatToDo();
  }

  /** 바로 한 번 보고, 그 뒤로 주기마다 본다. */
  start(): void {
    const next = () => {
      if (this.quit.signal.aborted) return;
      this.timer = setTimeout(() => void this.check().then(next), this.d.everyMs ?? (this.d.enabled ? EVERY_MS : EVERY_OFF_MS));
    };
    void this.check().then(next);
  }

  /** 앱을 끌 때. 우리 Funnel을 끄고 나서 바깥 포트를 놓는다. 끄지 못하거나 오래 걸려도 앱은 끈다. */
  async stop(): Promise<void> {
    this.quit.abort();
    if (this.timer) clearTimeout(this.timer);
    await this.running;
    if (this.d.enabled) {
      const limit = new AbortController();
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<{ problem: string }>((done) => {
        timer = setTimeout(() => done({ problem: "Tailscale이 제때 답하지 않아요." }), this.d.offMs ?? OFF_MS);
      });
      const r = await Promise.race([this.turnOff(this.d.exec(limit.signal)), late]).catch((e: Error) => ({ problem: e.message }));
      clearTimeout(timer);
      limit.abort();
      if (typeof r === "object") this.d.log(`앱을 끄면서 앱 주소(Funnel)를 닫지 못했어요. ${r.problem}`);
    }
    await this.outside?.close();
    this.outside = null;
  }

  /** 우리 Funnel을 끄고, 정말 껐으면 적어 둔 포트를 잊는다(로그인 전 등이라 못 본 것이면 남긴다). */
  private async turnOff(exec: TailscaleExec): ReturnType<typeof turnOurFunnelOff> {
    const r = await turnOurFunnelOff(exec, ourPorts(this.d.publicPort, this.saved));
    if (r === "off" && this.saved.port !== undefined) {
      const { port: _off, ...rest } = this.saved;
      this.save(rest);
    }
    return r;
  }

  view(): PublicAddress {
    return {
      state: this.state,
      url: this.saved.url,
      changedAt: this.saved.changedAt,
      ...(this.saved.previousUrl ? { previousUrl: this.saved.previousUrl } : {}),
      ...(this.message ? { message: this.message } : {}),
      ...(this.exposed ? { localPortExposed: true as const } : {}),
    };
  }

  /** 한 번 보고 맞춘다. 겹쳐 부르면 앞의 것을 함께 기다린다. 던지지 않는다. */
  check(): Promise<void> {
    this.running ??= (this.d.enabled ? this.keepOpen() : this.keepClosed())
      .catch((e: Error) => this.set("failed", `앱 주소를 보다가 오류가 났어요: ${e.message}`))
      .finally(() => (this.running = null));
    return this.running;
  }

  private set(state: PublicState, message = ""): void {
    this.state = this.d.enabled ? state : "off";
    this.message = message;
    this.d.hub.noAddress = this.whatToDo();
    // 같은 말을 30초마다 되풀이해 적지 않는다.
    const line = state === "on" ? `다른 PC에서 여는 주소: ${this.saved.url}` : message;
    if (line && line !== this.lastLog && !this.quit.signal.aborted) this.d.log(line);
    this.lastLog = line;
  }

  /** 주소가 없어 등록 링크를 만들지 못할 때 무엇을 하면 되는지. */
  private whatToDo(): string {
    if (this.state === "off") return "지금은 메인 PC에서만 쓰게 되어 있어요. 다른 PC에서도 쓰려면 메인 PC의 관리자 권한 PowerShell에서 pos public-access on을 하세요.";
    return this.message || "앱 주소를 확인하는 중이에요. 잠시 뒤 다시 누르세요.";
  }

  private look(config: unknown): void {
    const exposed = exposesLocalPort(config, this.d.localPort);
    if (exposed && !this.exposed) {
      this.d.log(`주의: Tailscale의 serve나 Funnel 설정이 메인 PC 전용 포트(${this.d.localPort})를 밖으로 잇고 있어요. tailscale serve status로 확인하고 바로 끄세요.`);
    }
    this.exposed = exposed;
  }

  private async keepClosed(): Promise<void> {
    const exec = this.d.exec(this.quit.signal);
    const config = await readFunnelConfig(exec);
    // Tailscale이 없거나 꺼져 있으면 밖에서 들어올 길도 없다.
    if ("problem" in config) return;
    this.look(config.value);
    const r = await this.turnOff(exec);
    if (r === "off") this.set("off", "꺼 두기로 한 앱 주소가 열려 있어 닫았어요.");
    else this.set("off", typeof r === "object" ? r.problem : "");
  }

  private async keepOpen(): Promise<void> {
    const { d } = this;
    const exec = d.exec(this.quit.signal);
    // Tailscale이 준비되기를 기다리지 않고 바깥 포트부터 잡는다. 지난번에 켠 Funnel이 이미 그 포트로 넘기고 있을 수 있다.
    if (this.quit.signal.aborted) return;
    this.outside ??= await d.listen();
    if (!this.outside) {
      d.hub.publicOrigin = null;
      // 우리가 열지 못한 포트로 인터넷이 이어져 있으면 남의 프로그램이 열린다.
      const r = await this.turnOff(exec);
      const c = await readFunnelConfig(exec);
      if (!("problem" in c)) this.look(c.value);
      return this.set(
        "failed",
        `메인 PC에서 ${d.publicPort}번 포트를 다른 프로그램이 쓰고 있어 앱 주소를 열지 못해요.${typeof r === "object" ? " 열려 있던 앱 주소도 닫지 못했어요. 메인 PC의 관리자 권한 PowerShell에서 pos public-access off를 하세요." : ""}`,
      );
    }

    const n = await readFunnelNode(exec);
    // Tailscale이 잠깐 답하지 않는 것이면 쓰던 PC를 끊지 않게 주소는 그대로 둔다.
    if ("problem" in n) return this.set("no_tailscale", `Tailscale을 읽지 못했어요. ${n.problem}`);
    const { host, signedIn, allowed } = n.node;
    if (!host) return this.set("no_tailscale", signedIn ? "Tailscale 관리 콘솔 → DNS에서 MagicDNS를 켜세요." : "메인 PC의 Tailscale이 꺼져 있거나 로그인돼 있지 않아요.");
    const origin = `https://${host}`;
    // 이름이 바뀌었으면 예전 이름으로는 더 받지 않는다.
    if (d.hub.publicOrigin && d.hub.publicOrigin !== origin) d.hub.publicOrigin = null;

    let config = await readFunnelConfig(exec);
    if ("problem" in config) return this.set("failed", config.problem);
    this.look(config.value);
    // PUBLIC_PORT를 바꾸기 전 포트로 넘기는 우리 것이 남아 있으면 먼저 끈다.
    if (this.saved.port !== undefined && this.saved.port !== d.publicPort) {
      await this.turnOff(exec);
      config = await readFunnelConfig(exec);
      if ("problem" in config) return this.set("failed", config.problem);
    }
    const target = { host, publicPort: d.publicPort };
    let use = funnelUse(config.value, target);
    if (use === "conflict") {
      d.hub.publicOrigin = null;
      return this.set("conflict", "Tailscale의 443번 자리를 다른 설정이 쓰고 있어 앱 주소를 열지 못해요. 메인 PC에서 tailscale serve status로 확인하세요.");
    }

    if (use === "off") {
      if (!allowed) {
        d.hub.publicOrigin = null;
        return this.set("not_allowed", "Tailscale 관리 콘솔에서 HTTPS 인증서와 Funnel을 허용해야 해요. 메인 PC의 관리자 권한 PowerShell에서 pos prepare를 하세요.");
      }
      if (this.quit.signal.aborted) return;
      this.save({ ...this.saved, port: d.publicPort });
      const problem = await turnFunnelOn(exec, d.publicPort);
      config = await readFunnelConfig(exec);
      use = "problem" in config ? "off" : funnelUse(config.value, target);
      if (use !== "on") {
        d.hub.publicOrigin = null;
        return this.set("failed", `Tailscale Funnel을 켜지 못했어요${problem ? `(${problem})` : ""}.`);
      }
    }
    this.remember(origin);
    d.hub.publicOrigin = origin;
    // 켜 둔 뒤에 관리 콘솔에서 허용이 없어지면 설정은 그대로인데 밖에서 못 들어올 수 있다. 주소는 끊지 않고 알리기만 한다.
    if (!allowed) return this.set("not_allowed", "Tailscale 관리 콘솔에서 HTTPS 인증서나 Funnel 허용이 꺼졌어요. 다른 PC가 못 들어올 수 있어요. 메인 PC의 관리자 권한 PowerShell에서 pos prepare를 하세요.");
    this.set("on");
  }

  private remember(url: string): void {
    const port = this.d.publicPort;
    if (this.saved.url === url && this.saved.port === port) return;
    const previousUrl = this.saved.url;
    if (previousUrl === url) this.save({ ...this.saved, port });
    else this.save(previousUrl ? { url, changedAt: (this.d.now?.() ?? new Date()).toISOString(), previousUrl, port } : { url, changedAt: null, port });
  }

  private save(a: SavedAddress): void {
    this.saved = a;
    try {
      this.d.store.write(this.saved);
    } catch (e) {
      this.d.log(`앱 주소를 적어 두지 못했어요: ${(e as Error).message}`);
    }
  }
}

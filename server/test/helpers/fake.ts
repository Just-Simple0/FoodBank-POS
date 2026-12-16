import type { WhoIs, WhoIsResult } from "../../src/tailscale/whois.js";

/** 가짜 tailnet. IP → 기기·계정. 모든 값은 예시용이다. */
export class FakeTailnet implements WhoIs {
  private nodes = new Map<string, WhoIsResult>();
  private n = 0;

  /** 새 기기를 붙이고 그 tailnet IP를 돌려준다. */
  addDevice(login: string, opts: Partial<WhoIsResult> = {}): string {
    this.n++;
    const ip = `100.64.0.${this.n}`;
    this.nodes.set(ip, {
      nodeId: `nFAKE${this.n}CNTRL`,
      nodeName: `pc-${this.n}`,
      os: "windows",
      tags: [],
      login,
      displayName: login.split("@")[0] ?? login,
      ...opts,
    });
    return ip;
  }

  async lookup(ip: string): Promise<WhoIsResult | null> {
    return this.nodes.get(ip) ?? null;
  }
}

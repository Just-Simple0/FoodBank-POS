import type { Request } from "express";
import type { WhoIs, WhoIsResult } from "../../src/tailscale/whois.js";

/**
 * 시험에서 접속한 기기의 tailnet 주소를 넘기는 헤더. 실제 앱은 소켓 상대 주소를 쓰므로(direct 방식),
 * 시험 앱은 createApp({ remoteAddressOf: peerFromHeader })로 이 헤더 값을 소켓 주소 대신 쓴다. 실제 앱은 이 헤더를 보지 않는다.
 */
export const PEER_HEADER = "x-test-peer";
export const peerFromHeader = (req: Request) => req.get(PEER_HEADER);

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

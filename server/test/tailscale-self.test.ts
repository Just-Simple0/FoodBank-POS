import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseSelf } from "../src/tailscale/self.js";

// 메인 PC 준비와 앱 주소가 함께 쓰는 tailscale 읽기.
const RUNNING = {
  BackendState: "Running",
  Self: { TailscaleIPs: ["fd7a:115c:a1e0::7", "100.64.0.7"], DNSName: "Main-PC.example.ts.net." },
};

describe("메인 PC의 tailnet 주소·이름", () => {
  it("status에서 IPv4 tailnet 주소와 ts.net 이름을 꺼낸다(끝 점·대문자 정리)", () => {
    assert.deepEqual(parseSelf(RUNNING), { ip: "100.64.0.7", dnsName: "main-pc.example.ts.net" });
  });

  it("로그인 전, MagicDNS 꺼짐, tailnet 밖 주소면 모른다", () => {
    assert.equal(parseSelf({ ...RUNNING, BackendState: "NeedsLogin" }), null);
    assert.equal(parseSelf({ ...RUNNING, Self: { ...RUNNING.Self, DNSName: "" } }), null);
    assert.equal(parseSelf({ ...RUNNING, Self: { ...RUNNING.Self, DNSName: "main-pc.example.com." } }), null);
    assert.equal(parseSelf({ ...RUNNING, Self: { ...RUNNING.Self, TailscaleIPs: ["192.0.2.7"] } }), null);
    assert.equal(parseSelf(null), null);
  });
});

import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConfigError, isLocalDatabaseUrl, loadConfig } from "../src/config.js";
import { clientTailnetIp } from "../src/identity.js";
import { isAllowedHost, isLoopback, isTailnetIp, lastForwardedFor, normalizeIp } from "../src/net.js";
import { isNoMatch, parseWhoIs } from "../src/tailscale/whois.js";

describe("net", () => {
  it("tailnet 주소 대역을 가린다", () => {
    assert.equal(isTailnetIp("100.64.0.1"), true);
    assert.equal(isTailnetIp("100.127.255.254"), true);
    assert.equal(isTailnetIp("192.0.2.10"), false);
    assert.equal(isTailnetIp("2001:db8::1"), false);
    assert.equal(isTailnetIp("::ffff:100.100.1.2"), true);
    assert.equal(isTailnetIp("fd7a:115c:a1e0::1"), true);
    assert.equal(isTailnetIp("fd7a:115c:a1e1::1"), false);
    assert.equal(isTailnetIp("not-an-ip"), false);
  });

  it("loopback을 가린다", () => {
    assert.equal(isLoopback("127.0.0.1"), true);
    assert.equal(isLoopback("::ffff:127.0.0.1"), true);
    assert.equal(isLoopback("::1"), true);
    assert.equal(isLoopback("100.64.0.1"), false);
  });

  it("X-Forwarded-For는 마지막 항목만 쓴다", () => {
    assert.equal(lastForwardedFor("100.64.0.9, 100.64.0.2"), "100.64.0.2");
    assert.equal(lastForwardedFor(["100.64.0.9", "100.64.0.3"]), "100.64.0.3");
    assert.equal(lastForwardedFor(" "), null);
    assert.equal(lastForwardedFor(undefined), null);
    assert.equal(normalizeIp("[fd7a:115c:a1e0::5]"), "fd7a:115c:a1e0::5");
  });

  it("Host는 IP, localhost, MagicDNS 이름, *.ts.net, 정한 이름만 받는다", () => {
    for (const h of ["127.0.0.1:3000", "[::1]:3000", "100.64.0.1", "localhost:3000", "pos-server", "pos-server.example-tailnet.ts.net", "pos-server.example-tailnet.ts.net."]) {
      assert.equal(isAllowedHost(h), true, h);
    }
    for (const h of [undefined, "", "attacker.example", "attacker.example:3000", "ts.net.attacker.example"]) {
      assert.equal(isAllowedHost(h), false, String(h));
    }
    assert.equal(isAllowedHost("pos.example.com", ["pos.example.com"]), true);
  });
});

describe("clientTailnetIp", () => {
  it("serve: Serve(127.0.0.1)를 거친 요청의 X-Forwarded-For를 쓴다", () => {
    assert.equal(clientTailnetIp("serve", "::ffff:127.0.0.1", "100.64.0.7"), "100.64.0.7");
  });
  it("serve: 직접 들어온 요청은 거절", () => {
    assert.throws(() => clientTailnetIp("serve", "100.64.0.7", "100.64.0.7"), { code: "NOT_VIA_SERVE" });
  });
  it("serve: 주소가 안 오면 NO_CLIENT_IP", () => {
    assert.throws(() => clientTailnetIp("serve", "127.0.0.1", undefined), { code: "NO_CLIENT_IP" });
  });
  it("direct: 소켓 주소가 tailnet이어야 한다", () => {
    assert.equal(clientTailnetIp("direct", "100.64.0.8", "100.64.0.99"), "100.64.0.8");
    assert.throws(() => clientTailnetIp("direct", "192.0.2.1", undefined), { code: "NOT_TAILNET" });
  });
});

describe("parseWhoIs", () => {
  it("whois JSON에서 기기·계정을 꺼낸다", () => {
    const r = parseWhoIs({
      Node: {
        ID: 123,
        StableID: "nEXAMPLE1CNTRL",
        Name: "office-pc.example-tailnet.ts.net.",
        ComputedName: "office-pc",
        Hostinfo: { OS: "windows", Hostname: "OFFICE-PC" },
      },
      UserProfile: { ID: 5, LoginName: "staff1@example.com", DisplayName: "Staff One" },
    });
    assert.deepEqual(r, {
      nodeId: "nEXAMPLE1CNTRL",
      nodeName: "office-pc",
      os: "windows",
      tags: [],
      login: "staff1@example.com",
      displayName: "Staff One",
    });
  });
  it("ComputedName이 없으면 Name의 첫 부분", () => {
    const r = parseWhoIs({
      Node: { StableID: "nX", Name: "laptop.example-tailnet.ts.net.", Tags: ["tag:server"] },
      UserProfile: { LoginName: "a@example.com" },
    });
    assert.equal(r?.nodeName, "laptop");
    assert.deepEqual(r?.tags, ["tag:server"]);
  });
  it("whois 실패 중 '주소 없음'만 모르는 기기로 본다", () => {
    assert.equal(isNoMatch("Error: 404 Not Found: no match for IP:port"), true);
    assert.equal(isNoMatch("failed to connect to local tailscaled; it doesn't appear to be running"), false);
    assert.equal(isNoMatch(""), false);
  });
  it("필수 값이 없으면 null", () => {
    assert.equal(parseWhoIs({ Node: {}, UserProfile: { LoginName: "a@example.com" } }), null);
    assert.equal(parseWhoIs(null), null);
  });
});

describe("loadConfig", () => {
  const base = { DATABASE_URL: "postgres://pos:secret@127.0.0.1:5432/pos" };
  it("기본값: serve, 127.0.0.1:3000, 기기 3대", () => {
    const c = loadConfig({ ...base });
    assert.equal(c.identityMode, "serve");
    assert.equal(c.host, "127.0.0.1");
    assert.equal(c.port, 3000);
    assert.equal(c.maxDevicesPerUser, 3);
    assert.deepEqual(c.publicHosts, []);
    assert.deepEqual(loadConfig({ ...base, PUBLIC_HOST: "pos.example.com, other.example.com" }).publicHosts, ["pos.example.com", "other.example.com"]);
    assert.equal(c.webDir, undefined);
    // 상대 경로는 시작할 때의 폴더 기준 절대 경로로 바꿔 둔다.
    assert.equal(loadConfig({ ...base, WEB_DIR: "web/dist" }).webDir, path.resolve("web/dist"));
  });
  it("로컬이 아닌 DB는 거절", () => {
    assert.throws(() => loadConfig({ DATABASE_URL: "postgres://pos:x@db.example.com/pos" }), ConfigError);
    assert.equal(isLocalDatabaseUrl("postgres://u@localhost/pos"), true);
    assert.equal(isLocalDatabaseUrl("postgres://u@[::1]:5432/pos"), true);
    // pg는 쿼리의 host를 주소의 호스트보다 앞세운다
    assert.equal(isLocalDatabaseUrl("postgres://u:x@127.0.0.1:5432/pos?host=db.example.com"), false);
    // 호스트가 비면 pg가 PGHOST를 따른다
    assert.equal(isLocalDatabaseUrl("postgres:///pos"), false);
    assert.equal(isLocalDatabaseUrl("postgres://u@127.0.0.1/pos?hostaddr=192.0.2.5"), false);
  });
  it("serve 방식은 밖으로 열 수 없다", () => {
    assert.throws(() => loadConfig({ ...base, HOST: "0.0.0.0" }), ConfigError);
  });
  it("direct 방식은 tailnet IP에서만 듣는다", () => {
    assert.throws(() => loadConfig({ ...base, IDENTITY_MODE: "direct" }), ConfigError);
    assert.equal(loadConfig({ ...base, IDENTITY_MODE: "direct", HOST: "100.64.0.1" }).host, "100.64.0.1");
  });
});

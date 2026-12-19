import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { describe, it } from "node:test";
import { backupFileName, createDecryptor, createEncryptor, pgDumpEnv } from "../src/backup.js";
import { ConfigError, isLocalDatabaseUrl, loadConfig } from "../src/config.js";
import { cutoffDay } from "../src/retention.js";
import { clientTailnetIp } from "../src/identity.js";
import { isAllowedHost, isLoopback, isTailnetIp, lastForwardedFor, normalizeIp } from "../src/net.js";
import { createPrivateDir, PrivateFileError, psEnv, publishNoOverwrite, sealPrivateFile } from "../src/private-file.js";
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
    assert.equal(c.pgDumpBin, "pg_dump");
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
  it("direct 방식도 HOST는 127.0.0.1이고, tailnet 쪽은 HTTPS_PORT(기본 443)로 따로 연다", () => {
    const c = loadConfig({ ...base, IDENTITY_MODE: "direct" });
    assert.equal(c.host, "127.0.0.1");
    assert.equal(c.httpsPort, 443);
    assert.equal(loadConfig({ ...base, IDENTITY_MODE: "direct", HTTPS_PORT: "8443" }).httpsPort, 8443);
    assert.equal(c.directHttp, false);
    assert.throws(() => loadConfig({ ...base, IDENTITY_MODE: "direct", HOST: "0.0.0.0" }), ConfigError);
    assert.throws(() => loadConfig({ ...base, IDENTITY_MODE: "direct", HOST: "192.0.2.7" }), ConfigError);
    assert.throws(() => loadConfig({ ...base, IDENTITY_MODE: "direct", HTTPS_PORT: "0" }), ConfigError);
    assert.throws(() => loadConfig({ ...base, IDENTITY_MODE: "proxy" }), ConfigError);
  });
  it("예전 direct 설정(HOST가 tailnet IP)은 업데이트 뒤에도 전처럼 그 주소의 HTTP로 돈다", () => {
    const c = loadConfig({ ...base, IDENTITY_MODE: "direct", HOST: "100.64.0.1" });
    assert.equal(c.host, "100.64.0.1");
    assert.equal(c.directHttp, true);
    // serve 방식에서는 여전히 밖으로 열 수 없다.
    assert.throws(() => loadConfig({ ...base, HOST: "100.64.0.1" }), ConfigError);
  });
});

describe("백업 파일 암호화", () => {
  async function run(input: Buffer[], t: import("node:stream").Transform): Promise<Buffer> {
    const out: Buffer[] = [];
    await pipeline(
      Readable.from(input),
      t,
      new Writable({
        write(c: Buffer, _e, cb) {
          out.push(c);
          cb();
        },
      }),
    );
    return Buffer.concat(out);
  }
  const plain = Buffer.from("PGDMP 가짜 덤프 ".repeat(3000));

  it("같은 암호로 풀리고, 조각을 어떻게 나눠 읽어도 같다", async () => {
    const file = await run([plain.subarray(0, 7), plain.subarray(7)], await createEncryptor("가짜 암호 abc"));
    assert.equal(file.subarray(0, 8).toString("ascii"), "FBPOSBK1");
    assert.equal(file.length, 40 + plain.length + 16);
    // 1바이트씩 읽어도 풀린다
    const bytes = [...file].map((b) => Buffer.from([b]));
    assert.deepEqual(await run(bytes, createDecryptor("가짜 암호 abc")), plain);
    // 같은 내용이라도 파일은 매번 다르다(salt·iv)
    const again = await run([plain], await createEncryptor("가짜 암호 abc"));
    assert.notDeepEqual(again.subarray(0, 40), file.subarray(0, 40));
  });

  it("틀린 암호, 잘린 파일, 바뀐 머리, 다른 파일은 풀지 않는다", async () => {
    const file = await run([plain], await createEncryptor("가짜 암호 abc"));
    await assert.rejects(run([file], createDecryptor("가짜 암호 abd")), /암호가 틀렸거나/);
    await assert.rejects(run([file.subarray(0, file.length - 1)], createDecryptor("가짜 암호 abc")), /암호가 틀렸거나/);
    await assert.rejects(run([file.subarray(0, 50)], createDecryptor("가짜 암호 abc")), /잘렸어요|틀렸거나/);
    const tampered = Buffer.from(file);
    tampered[20] = tampered[20]! ^ 1; // salt를 바꾸면 키가 달라진다
    await assert.rejects(run([tampered], createDecryptor("가짜 암호 abc")), /암호가 틀렸거나/);
    await assert.rejects(run([Buffer.from("PK\u0003\u0004 not a backup at all, just some other file....")], createDecryptor("x")), /이 앱의 백업 파일이 아니에요/);
    // 메모리 한도를 넘는 값을 적은 머리는 손상으로(오류 더미 없이)
    const huge = Buffer.from(file);
    huge[9] = 20;
    huge[10] = 16;
    await assert.rejects(run([huge], createDecryptor("가짜 암호 abc")), /머리가 손상됐어요/);
  });

  it("pg_dump가 실패로 끝나면 인증 태그를 붙이지 않는다", async () => {
    const enc = await createEncryptor("가짜 암호 abc", () => Promise.reject(new Error("pg_dump 실패")));
    await assert.rejects(run([plain], enc), /pg_dump 실패/);
  });

  it("파일 이름은 한국 시간", () => {
    assert.equal(backupFileName(new Date("2026-12-16T15:30:00Z")), "foodbank-pos-backup-20261217-0030.posbak");
  });
});

describe("pg_dump 접속 환경", () => {
  const pgKeys = (env: NodeJS.ProcessEnv) =>
    Object.fromEntries(Object.entries(env).filter(([k]) => k.toUpperCase().startsWith("PG")).sort(([a], [b]) => a.localeCompare(b)));

  it("물려받은 접속 변수는 지우고 DATABASE_URL의 로컬 대상만 쓴다", () => {
    const base = {
      PATH: "/usr/bin",
      PGHOSTADDR: "192.0.2.10",
      PGHOST: "db.example.com",
      pgport: "6543",
      PGSERVICE: "other",
      PGOPTIONS: "-c search_path=x",
      PGSSLROOTCERT: "/elsewhere/root.crt",
      PGTARGETSESSIONATTRS: "read-write",
    };
    const env = pgDumpEnv("postgres://pos:fake-pw@127.0.0.1:5432/pos", base);
    assert.equal(env.PATH, "/usr/bin");
    assert.deepEqual(pgKeys(env), {
      PGDATABASE: "pos",
      PGHOST: "127.0.0.1",
      PGPASSWORD: "fake-pw",
      PGPORT: "5432",
      PGSSLMODE: "disable",
      PGUSER: "pos",
    });
  });

  it("주소에 없는 값은 앱(pg)처럼 원래 환경을 따른다", () => {
    const base = { PGUSER: "pos", PGPASSWORD: "fake-pw", PGDATABASE: "pos", PGPORT: "5433", PGPASSFILE: "/fake/pgpass", PGSSLMODE: "no-verify" };
    assert.deepEqual(pgKeys(pgDumpEnv("postgres://127.0.0.1", base)), {
      PGDATABASE: "pos",
      PGHOST: "127.0.0.1",
      PGPASSFILE: "/fake/pgpass",
      PGPASSWORD: "fake-pw",
      PGPORT: "5433",
      PGSSLMODE: "require",
      PGUSER: "pos",
    });
  });

  it("TLS는 앱(pg)이 실제로 확인하는 수준 그대로, 더 약하게 넘기지 않는다", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-ssl-"));
    try {
      const f = (n: string) => {
        const p = path.join(dir, n);
        fs.writeFileSync(p, "fake");
        return p;
      };
      const [ca, cert, key] = [f("root.crt"), f("client.crt"), f("client.key")];
      const q = (v: string) => encodeURIComponent(v);
      const tls = (query: string, base: NodeJS.ProcessEnv = {}) => {
        const env = pgDumpEnv(`postgres://pos@127.0.0.1/pos${query}`, base);
        return [env.PGSSLMODE, env.PGSSLROOTCERT];
      };
      // pg 기본 해석: prefer·require·verify-ca도 서버 이름까지 확인한다.
      for (const m of ["prefer", "require", "verify-ca", "verify-full"]) {
        assert.deepEqual(tls(`?sslmode=${m}`), ["verify-full", "system"], m);
        assert.deepEqual(tls(`?sslmode=${m}&sslrootcert=${q(ca)}`), ["verify-full", ca], `${m}+ca`);
      }
      assert.deepEqual(tls("?ssl=true"), ["verify-full", "system"]);
      assert.deepEqual(tls("?ssl=1&sslrootcert=" + q(ca)), ["verify-full", ca]);
      assert.deepEqual(tls(`?sslcert=${q(cert)}&sslkey=${q(key)}`), ["verify-full", "system"]);
      assert.deepEqual(tls("?sslnegotiation=direct"), ["verify-full", "system"]);
      assert.deepEqual(tls("?sslmode=no-verify"), ["require", undefined]);
      assert.deepEqual(tls("?ssl=no-verify"), ["require", undefined]);
      assert.deepEqual(tls(`?ssl=no-verify&sslrootcert=${q(ca)}`), ["verify-full", ca]); // 인증서를 주면 pg도 확인한다
      assert.deepEqual(tls("?sslmode=disable"), ["disable", undefined]);
      assert.deepEqual(tls("?ssl=0", { PGSSLMODE: "verify-full" }), ["disable", undefined]);
      // uselibpqcompat=true: libpq 뜻을 따르되, prefer는 평문으로 물러나지 않게 require.
      assert.deepEqual(tls("?uselibpqcompat=true&sslmode=prefer"), ["require", undefined]);
      assert.deepEqual(tls("?uselibpqcompat=true&sslmode=require"), ["require", undefined]);
      assert.deepEqual(tls(`?uselibpqcompat=true&sslmode=require&sslrootcert=${q(ca)}`), ["verify-ca", ca]);
      assert.deepEqual(tls(`?uselibpqcompat=true&sslmode=verify-ca&sslrootcert=${q(ca)}`), ["verify-ca", ca]);
      assert.deepEqual(tls("?uselibpqcompat=true&sslmode=verify-full"), ["verify-full", "system"]);
      // 주소에 없으면 pg처럼 PGSSLMODE를 읽는다. 아무것도 없으면 pg처럼 TLS 없이.
      assert.deepEqual(tls("", { PGSSLMODE: "require" }), ["verify-full", "system"]);
      assert.deepEqual(tls("", { PGSSLMODE: "no-verify" }), ["require", undefined]);
      assert.deepEqual(tls("", {}), ["disable", undefined]);
      // 인증서 경로와 직접 연결 방식도 넘긴다.
      const env = pgDumpEnv(`postgres://pos@127.0.0.1/pos?sslmode=verify-full&sslrootcert=${q(ca)}&sslcert=${q(cert)}&sslkey=${q(key)}&sslnegotiation=direct`, {});
      assert.equal(env.PGSSLCERT, cert);
      assert.equal(env.PGSSLKEY, key);
      assert.equal(env.PGSSLNEGOTIATION, "direct");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("보관 기준일", () => {
  it("오늘(KST)에서 3년 전", () => {
    assert.equal(cutoffDay(new Date("2026-12-16T01:00:00Z")), "2023-12-16");
    assert.equal(cutoffDay(new Date("2026-12-31T15:00:00Z")), "2024-01-01");
    assert.equal(cutoffDay(new Date("2028-02-29T03:00:00Z")), "2025-02-28");
  });
});

describe("백업을 푼 파일", () => {
  const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "pos-private-"));

  it("본인만 쓰는 임시 폴더에서 만든 파일은 처음부터 남이 읽을 수 없다", () => {
    const d = dir();
    let priv: string;
    try {
      priv = createPrivateDir(d);
    } catch (err) {
      // 실패하면 Windows가 왜 거절했는지까지 보이게.
      throw new Error(`${(err as Error).message} / ${(err as PrivateFileError).detail}`);
    }
    assert.equal(path.dirname(priv), d);
    const file = path.join(priv, "a.part");
    fs.writeFileSync(file, "x", { flag: "wx", mode: 0o600 });
    if (process.platform === "win32") {
      // 규칙마다 "SID|물려받음"을 본다. 지금 사용자 하나뿐이어야 한다.
      const rulesOf = (f: string) =>
        execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$p = $env:F; $s = if ([System.IO.Directory]::Exists($p)) { [System.IO.Directory]::GetAccessControl($p) } else { [System.IO.File]::GetAccessControl($p) }; " +
              "$s.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object { $_.IdentityReference.Value + '|' + $_.IsInherited }",
          ],
          { encoding: "utf8", env: { ...psEnv(), F: f } },
        )
          .trim()
          .split(/\r?\n/);
      const me = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value"], {
        encoding: "utf8",
        env: psEnv(),
      }).trim();
      assert.deepEqual(rulesOf(priv), [`${me}|False`]);
      assert.deepEqual(rulesOf(file), [`${me}|True`]);
      sealPrivateFile(file);
      assert.deepEqual(rulesOf(file), [`${me}|False`]);
    } else {
      assert.equal(fs.statSync(priv).mode & 0o777, 0o700);
      sealPrivateFile(file);
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    }
    fs.rmSync(d, { recursive: true, force: true });
  });

  it("이름을 붙일 때 이미 있는 파일은 덮어쓰지 않는다", () => {
    const d = dir();
    const tmp = path.join(d, "a.part");
    const out = path.join(d, "a.dump");
    fs.writeFileSync(tmp, "새 내용");
    fs.writeFileSync(out, "원래 내용");
    assert.throws(() => publishNoOverwrite(tmp, out), { code: "EEXIST" });
    assert.equal(fs.readFileSync(out, "utf8"), "원래 내용");
    fs.rmSync(out);
    publishNoOverwrite(tmp, out);
    assert.equal(fs.readFileSync(out, "utf8"), "새 내용");
    assert.equal(fs.existsSync(tmp), false);
    fs.rmSync(d, { recursive: true, force: true });
  });
});

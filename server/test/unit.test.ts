import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { describe, it } from "node:test";
import { backupFileName, createDecryptor, createEncryptor, pgDumpEnv } from "../src/backup.js";
import { ConfigError, isLocalDatabaseUrl, listenProblem, loadConfig } from "../src/config.js";
import { cutoffDay } from "../src/retention.js";
import { isLocalHost, isLoopback, isPublicHost, isTailnetIp, normalizeIp } from "../src/net.js";
import { createPrivateDir, PrivateFileError, psEnv, publishNoOverwrite, sealPrivateFile } from "../src/private-file.js";
import { describeUserAgent, isInAppBrowser } from "../src/user-agent.js";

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

  it("대괄호·IPv4-mapped 주소를 고친다", () => {
    assert.equal(normalizeIp("[fd7a:115c:a1e0::5]"), "fd7a:115c:a1e0::5");
    assert.equal(normalizeIp("::ffff:100.64.0.5"), "100.64.0.5");
  });

  it("로컬 포트는 이 PC 안의 이름만 받는다", () => {
    for (const h of ["127.0.0.1:3000", "[::1]:3000", "localhost:3000", "localhost", "LOCALHOST:3000"]) assert.equal(isLocalHost(h), true, h);
    for (const h of [undefined, "", "attacker.example", "localhost.attacker.example", "localhost@attacker.example", "127.0.0.1.attacker.example:3000", "100.64.0.1", "main-pc.example.ts.net", "localhost:", "local host", "127.0.0.2"]) {
      assert.equal(isLocalHost(h), false, String(h));
    }
  });

  it("바깥 포트는 정한 앱 주소의 이름과 포트만 받는다", () => {
    const origin = "https://main-pc.example.ts.net";
    for (const h of ["main-pc.example.ts.net", "Main-PC.example.ts.net:443"]) assert.equal(isPublicHost(h, origin), true, h);
    for (const h of [undefined, "", "localhost:3001", "127.0.0.1:3001", "main-pc.example.ts.net:8443", "other.example.ts.net", "x.main-pc.example.ts.net", "main-pc.example.ts.net.", "main-pc.example.ts.net@evil.example"]) {
      assert.equal(isPublicHost(h, origin), false, String(h));
    }
    assert.equal(isPublicHost("main-pc.example.ts.net:8443", `${origin}:8443`), true);
    assert.equal(isPublicHost("main-pc.example.ts.net", `${origin}:8443`), false);
  });
});

describe("브라우저 이름", () => {
  const ua = (tail: string) => `Mozilla/5.0 ${tail}`;
  it("목록에 보일 브라우저와 OS", () => {
    assert.deepEqual(describeUserAgent(ua("(Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0")), { browser: "엣지", os: "Windows" });
    assert.deepEqual(describeUserAgent(ua("(Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36")), { browser: "크롬", os: "Windows" });
    assert.deepEqual(describeUserAgent(ua("(Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/19.0 Safari/605.1.15")), { browser: "사파리", os: "Mac 또는 iPad" });
    assert.deepEqual(describeUserAgent(undefined), { browser: "알 수 없는 브라우저", os: "알 수 없음" });
  });
  it("앱 안 브라우저를 알아본다", () => {
    for (const t of ["(iPhone) Mobile/15E148 KAKAOTALK 11.0", "(Linux; Android 15; x; wv) Chrome/140.0", "(iPhone) NAVER(inapp; search; 1)", "Instagram 300.0"]) assert.ok(isInAppBrowser(ua(t)), t);
    assert.equal(isInAppBrowser(ua("(Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36")), false);
    assert.equal(isInAppBrowser(undefined), false);
  });
});

describe("loadConfig", () => {
  const base = { DATABASE_URL: "postgres://pos:secret@127.0.0.1:5432/pos" };
  it("기본값: 127.0.0.1:3000만 열고, 다른 PC에서 쓰는 주소는 열지 않는다", () => {
    const c = loadConfig({ ...base });
    assert.equal(c.host, "127.0.0.1");
    assert.equal(c.port, 3000);
    // 보안 점검을 마치기 전에는 꺼 둔다(config.ts의 PUBLIC_ACCESS_DEFAULT).
    assert.equal(c.publicAccess, false);
    assert.equal(c.publicPort, 3001);
    assert.equal(c.pgDumpBin, "pg_dump");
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
  it("HOST는 127.0.0.1만", () => {
    assert.throws(() => loadConfig({ ...base, HOST: "0.0.0.0" }), ConfigError);
    assert.throws(() => loadConfig({ ...base, HOST: "192.0.2.7" }), ConfigError);
  });
  it("PUBLIC_ACCESS는 on이나 off만, PUBLIC_PORT는 PORT와 달라야 한다", () => {
    assert.equal(loadConfig({ ...base, PUBLIC_ACCESS: " On " }).publicAccess, true);
    assert.equal(loadConfig({ ...base, PUBLIC_ACCESS: "off" }).publicAccess, false);
    assert.equal(loadConfig({ ...base, PUBLIC_ACCESS: "" }).publicAccess, false);
    assert.throws(() => loadConfig({ ...base, PUBLIC_ACCESS: "yes" }), /PUBLIC_ACCESS/);
    // 메인 PC 전용 포트를 밖으로 잇는 설정은 꺼져 있어도 받지 않는다.
    assert.throws(() => loadConfig({ ...base, PUBLIC_PORT: "3000" }), /PUBLIC_PORT/);
    assert.throws(() => loadConfig({ ...base, PUBLIC_PORT: "0" }), /PUBLIC_PORT/);
    // 예전에 PORT=3001로 깐 PC도 업데이트한 뒤 그대로 켜진다.
    assert.equal(loadConfig({ ...base, PORT: "3001" }).publicPort, 3002);
    // 예전 PUBLIC_URL 줄은 보지 않는다. 그것만으로 열리지 않는다.
    assert.equal(loadConfig({ ...base, PUBLIC_URL: "https://main-pc.example.ts.net" }).publicAccess, false);
  });
  it("예전 설정 파일의 IDENTITY_MODE=direct와 HTTPS_PORT 등은 그대로 두고 켜지고, IDENTITY_MODE의 다른 값은 거절한다", () => {
    assert.equal(loadConfig({ ...base, IDENTITY_MODE: "direct", HTTPS_PORT: "443", MAX_DEVICES_PER_USER: "3" }).port, 3000);
    assert.throws(() => loadConfig({ ...base, IDENTITY_MODE: "proxy" }), /IDENTITY_MODE 값이 올바르지 않아요/);
  });
  it("예전 serve 설정이 남아 있으면 무엇을 고칠지 알리고 멈춘다", () => {
    assert.throws(() => loadConfig({ ...base, IDENTITY_MODE: "serve" }), (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.match(e.message, /IDENTITY_MODE 줄을 지우고/);
      assert.match(e.message, /tailscale serve --https=443 --set-path=\/ off/);
      assert.match(e.message, /pos service install/);
      assert.match(e.message, /예전 설정에서 옮기기/);
      return true;
    });
    assert.equal(listenProblem({ IDENTITY_MODE: " serve " }), listenProblem({ IDENTITY_MODE: "serve" }));
  });
  it("예전 direct 설정(HOST가 tailnet IP, HTTP)은 받지 않고 옮기는 방법을 알린다", () => {
    assert.throws(() => loadConfig({ ...base, IDENTITY_MODE: "direct", HOST: "100.64.0.1" }), /예전 설정에서 옮기기/);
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

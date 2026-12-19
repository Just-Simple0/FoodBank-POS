import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { afterEach, beforeEach, describe, it } from "node:test";
import { autoBackupFileName, countOldBackupFiles, lastSlot } from "../src/auto-backup.js";
import { ConfigError, loadConfig, parseBackupAt } from "../src/config.js";
import { APP_SERVICE, PG_SERVICE, serviceInstall, serviceUninstall, winswXml, type ServiceDeps } from "../src/ops/service.js";
import { APP_DB, APP_ROLE, EXIT_SERVICE_PENDING, runSetup, setupThenService, type SetupDeps } from "../src/ops/setup.js";
import net from "node:net";
import { appHosts, dataLayout, FIREWALL_RULE, generateSecret, globalPaths, listeningOnAny, portInUse, PS_UTF8, renderEnvFile, waitForHealth, type RunOptions, type Runner } from "../src/ops/system.js";
import { fetchLatestVersion, isNewer, parseVersion, restoreSteps, runUpdate, type UpdateDeps } from "../src/ops/update.js";

/**
 * 메인 PC 설치·운영 명령. Windows 명령은 가짜 Runner로 바꿔, 무엇을 어떤 순서로 부르는지와
 * 실패했을 때 멈추는지·되돌리는지만 본다(Windows CI의 단위 테스트에서도 돈다). 경로·계정은 모두 예시 값.
 */

type Call = { cmd: string; args: string[]; opts?: RunOptions };

/** 부른 명령을 적고, handler가 돌려준 결과(없으면 성공)를 준다. PowerShell은 스크립트 대신 넘긴 환경 변수로 구별한다. */
function fakeRunner(handler: (c: Call) => Partial<{ code: number; stdout: string; stderr: string }> | void) {
  const calls: Call[] = [];
  const run: Runner = async (cmd, args, opts) => {
    const c = { cmd, args, opts };
    calls.push(c);
    const r = handler(c) ?? {};
    return { code: r.code ?? 0, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  };
  return { run, calls };
}

/** PowerShell에 넘긴 스크립트(앞에 붙는 UTF-8 출력 설정은 뺀다). */
const script = (c: Call) => {
  if (c.cmd !== "powershell.exe") return "";
  const s = c.args[c.args.length - 1]!;
  assert.ok(s.startsWith(PS_UTF8), "PowerShell 출력은 UTF-8로");
  return s.slice(PS_UTF8.length);
};
const isPs = (c: Call, needle: string) => c.cmd === "powershell.exe" && script(c).includes(needle);
/** 실행 파일 이름(.exe 없이). Windows에서는 exe()가 .exe를 붙인다. */
const base = (cmd: string) => cmd.split(/[\\/]/).pop()!.replace(/\.exe$/i, "");
const label = (c: Call): string => {
  if (c.cmd !== "powershell.exe") return `${base(c.cmd)} ${c.args.join(" ")}`;
  const s = script(c);
  if (s.includes("IsInRole")) return "ps:elevated";
  if (s.includes("/setowner")) return "ps:lockscoop";
  if (s.includes("SetAccessRuleProtection")) return "ps:protect";
  if (s.includes("New-NetFirewallRule")) return `ps:firewall ${c.opts?.env?.POS_PORT}`;
  if (s.includes("Remove-NetFirewallRule")) return "ps:firewall-remove";
  if (s.startsWith("scoop ")) return `ps:${s}`;
  if (s.includes("Start-Service")) return `ps:start ${c.opts?.env?.POS_SERVICE}`;
  if (s.includes("Stop-Service")) return `ps:stop ${c.opts?.env?.POS_SERVICE}`;
  if (s.includes("Get-Service")) return `ps:state ${c.opts?.env?.POS_SERVICE}`;
  return "ps:?";
};

/** 가짜 Scoop 전체 설치(대표 파일만). */
function fakeGlobalScoop(root: string, apps: string[] = ["postgresql", "nodejs-lts", "pos", "winsw"]) {
  const env = { SCOOP_GLOBAL: root };
  const g = globalPaths(env);
  const files: Record<string, string> = {
    postgresql: path.join(g.pgBin, "pg_ctl.exe"),
    "nodejs-lts": g.node,
    pos: g.cli,
    winsw: path.join(g.winswDir, "WinSW.exe"),
  };
  for (const a of apps) {
    fs.mkdirSync(path.dirname(files[a]!), { recursive: true });
    fs.writeFileSync(files[a]!, a === "winsw" ? "fake exe" : "fake");
  }
  return g;
}

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-install-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("도구", () => {
  it("서비스가 쓰는 프로그램은 Scoop 전체 설치(ProgramData)에서", () => {
    const g = globalPaths({ ProgramData: "C:\\ProgramData" });
    assert.equal(g.root, path.join("C:\\ProgramData", "scoop"));
    assert.equal(g.node, path.join(g.root, "apps", "nodejs-lts", "current", "node.exe"));
    assert.equal(g.cli, path.join(g.root, "apps", "pos", "current", "server", "dist", "cli.js"));
    assert.equal(globalPaths({ SCOOP_GLOBAL: "D:\\scoop-g" }).root, "D:\\scoop-g");
  });

  it("직접 띄운 앱은 설정한 HOST(tailnet IP)와 루프백 IPv4·IPv6 모두에서 찾는다", async () => {
    assert.deepEqual(appHosts("100.64.0.7"), ["100.64.0.7", "127.0.0.1", "::1"]);
    assert.deepEqual(appHosts("[::1]"), ["::1", "127.0.0.1"]);
    const asked: string[] = [];
    assert.equal(await listeningOnAny(3000, appHosts("100.64.0.7"), async (_p, h) => (asked.push(h), h === "100.64.0.7")), true);
    assert.deepEqual(asked, ["100.64.0.7"]);
    assert.equal(await listeningOnAny(3000, appHosts("127.0.0.1"), async () => false), false);

    // 실제 소켓: IPv6 루프백에만 바인딩한 앱도 찾는다(이 PC에 IPv6가 없으면 건너뜀).
    const srv = net.createServer();
    const bound = await new Promise<boolean>((ok) => {
      srv.once("error", () => ok(false));
      srv.listen(0, "::1", () => ok(true));
    });
    if (bound) {
      try {
        const { port } = srv.address() as net.AddressInfo;
        assert.equal(await portInUse(port), false);
        assert.equal(await listeningOnAny(port, appHosts("127.0.0.1")), true);
      } finally {
        srv.close();
      }
    }
  });

  it("상태 확인은 앱이 바인딩한 주소로(IPv6는 대괄호)", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (u: string) => (urls.push(u), new Response("{}"))) as unknown as typeof fetch;
    assert.equal(await waitForHealth(3000, 1000, fetchImpl, "100.64.0.7"), true);
    assert.equal(await waitForHealth(3000, 1000, fetchImpl, "::1"), true);
    assert.equal(await waitForHealth(3000, 1000, fetchImpl), true);
    assert.deepEqual(urls, ["http://100.64.0.7:3000/api/health", "http://[::1]:3000/api/health", "http://127.0.0.1:3000/api/health"]);
  });

  it("비밀값은 영문·숫자만, 매번 다르게", () => {
    const a = generateSecret(32);
    assert.match(a, /^[A-Za-z0-9]{32}$/);
    assert.notEqual(a, generateSecret(32));
  });

  it("설정 파일은 Node가 읽는 그대로, 쓸 수 없는 값은 거절", () => {
    const text = renderEnvFile([
      { comment: "예시" },
      { key: "BACKUP_DIR", value: "E:\\FoodBankPOS backup" },
      { key: "PORT", value: "3000" },
    ]);
    assert.deepEqual({ ...parseEnv(text) }, { BACKUP_DIR: "E:\\FoodBankPOS backup", PORT: "3000" });
    assert.throws(() => renderEnvFile([{ key: "BACKUP_DIR", value: "E:\\a#b" }]));
    assert.throws(() => renderEnvFile([{ key: "X", value: "a\nY=b" }]));
    assert.throws(() => renderEnvFile([{ key: "lower", value: "1" }]));
  });

  it("설정·데이터 폴더는 ProgramData 아래", () => {
    const L = dataLayout({ ProgramData: "C:\\ProgramData" });
    assert.equal(L.envFile, "C:\\ProgramData\\FoodBankPOS\\pos.env");
    assert.equal(L.pgdata, "C:\\ProgramData\\FoodBankPOS\\pgdata");
  });

  it("버전 비교", () => {
    assert.deepEqual(parseVersion("v1.2.3"), [1, 2, 3]);
    assert.equal(parseVersion("1.2"), null);
    assert.equal(isNewer("0.10.0", "0.9.9"), true);
    assert.equal(isNewer("0.9.0", "0.9.0"), false);
    assert.equal(isNewer("garbage", "0.1.0"), false);
  });

  it("GitHub 최신 릴리스 읽기", async () => {
    const ok = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    assert.equal(await fetchLatestVersion(ok({ tag_name: "v0.2.0" }), "https://example.com/latest"), "0.2.0");
    await assert.rejects(fetchLatestVersion(ok({ message: "Not Found" }, 404), "https://example.com/latest"), /HTTP 404/);
    await assert.rejects(fetchLatestVersion(ok({ tag_name: "nightly" }), "https://example.com/latest"));
    await assert.rejects(fetchLatestVersion(ok({ tag_name: "v0.3.0", prerelease: true }), "https://example.com/latest"));
  });

  it("WinSW 설정: 경로는 XML로 감싸고, PostgreSQL에 기대며, Ctrl+C로 멈출 시간을 준다", () => {
    const xml = winswXml({ node: "C:\\a&b\\node.exe", cli: "C:\\x\\cli.js", envFile: "C:\\ProgramData\\FoodBankPOS\\pos.env", workDir: "C:\\ProgramData\\FoodBankPOS", logDir: "C:\\l" });
    assert.match(xml, /<executable>C:\\a&amp;b\\node.exe<\/executable>/);
    assert.match(xml, /<arguments>"C:\\x\\cli.js" start<\/arguments>/);
    assert.match(xml, new RegExp(`<depend>${PG_SERVICE}</depend>`));
    assert.match(xml, /<env name="POS_ENV_FILE" value="C:\\ProgramData\\FoodBankPOS\\pos.env"\/>/);
    assert.match(xml, /<stoptimeout>/);
  });
});

describe("자동 백업 예약", () => {
  it("한국 시간 HH:MM", () => {
    assert.equal(parseBackupAt("02:00"), 120);
    assert.equal(parseBackupAt("23:59"), 1439);
    assert.equal(parseBackupAt("24:00"), null);
    assert.equal(parseBackupAt("2:00"), null);
  });

  it("가장 가까운 지난 예정 시각", () => {
    // 2026-12-17 01:30 KST → 전날 02:00 KST
    assert.equal(lastSlot(new Date("2026-12-16T16:30:00Z"), 120).toISOString(), "2026-12-15T17:00:00.000Z");
    // 2026-12-17 02:00 KST 정각 → 그날
    assert.equal(lastSlot(new Date("2026-12-16T17:00:00Z"), 120).toISOString(), "2026-12-16T17:00:00.000Z");
    // 2026-12-17 15:00 KST → 그날 02:00
    assert.equal(lastSlot(new Date("2026-12-17T06:00:00Z"), 120).toISOString(), "2026-12-16T17:00:00.000Z");
  });

  it("파일 이름과 3년 지난 파일 세기(자동 백업 이름만)", () => {
    assert.equal(autoBackupFileName("nightly", new Date("2026-12-16T17:00:00Z")), "foodbank-pos-nightly-20261217-0200.posbak");
    assert.equal(autoBackupFileName("manual", new Date("2026-12-16T17:00:00Z"), 2), "foodbank-pos-manual-20261217-0200-2.posbak");
    const names = [
      "foodbank-pos-nightly-20231215-0200.posbak",
      "foodbank-pos-manual-20231215-0200-2.posbak",
      "foodbank-pos-manual-20231216-0900-2.posbak",
      "foodbank-pos-update-20231201-1010.posbak",
      "foodbank-pos-nightly-20231216-0200.posbak",
      "foodbank-pos-backup-20200101-0000.posbak",
      "foodbank-pos-nightly-20231214-0200.posbak.part",
      "notes.txt",
    ];
    assert.equal(countOldBackupFiles(names, "2023-12-16"), 3);
  });

  it("설정: 폴더가 있으면 암호와 시각을 확인", () => {
    const base = { DATABASE_URL: "postgres://pos:secret@127.0.0.1:5432/pos" };
    assert.equal(loadConfig(base).backup, null);
    const dir = path.resolve(tmp, "backup");
    const c = loadConfig({ ...base, BACKUP_DIR: dir, BACKUP_PASSWORD: "longenough" });
    assert.deepEqual(c.backup, { dir, password: "longenough", at: 120 });
    assert.throws(() => loadConfig({ ...base, BACKUP_DIR: dir, BACKUP_PASSWORD: "short" }), ConfigError);
    assert.throws(() => loadConfig({ ...base, BACKUP_DIR: "backup", BACKUP_PASSWORD: "longenough" }), ConfigError);
    assert.throws(() => loadConfig({ ...base, BACKUP_DIR: dir, BACKUP_PASSWORD: "longenough", BACKUP_AT: "2am" }), ConfigError);
  });
});

describe("pos setup", () => {
  function setupDeps(over: Partial<SetupDeps> = {}, handler?: (c: Call) => Partial<{ code: number; stdout: string }> | void) {
    fakeGlobalScoop(path.join(tmp, "scoop-global"));
    const provisioned: string[] = [];
    const prepared: { url: string; login: string; name: string }[] = [];
    const out: string[] = [];
    const errs: string[] = [];
    const fake = fakeRunner((c) => {
      const h = handler?.(c);
      if (h) return h;
      if (isPs(c, "IsInRole")) return { stdout: "True\r\n" };
      if (base(c.cmd) === "initdb") {
        const d = c.args[c.args.indexOf("-D") + 1]!;
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, "postgresql.conf"), "# fake\n");
        fs.writeFileSync(path.join(d, "PG_VERSION"), "16\n");
        // 관리자 암호는 파일로만 받는다.
        const pw = c.args.find((a) => a.startsWith("--pwfile="))!.slice("--pwfile=".length);
        assert.match(fs.readFileSync(pw, "utf8"), /^[A-Za-z0-9]{32}\n$/);
      }
    });
    const deps: SetupDeps = {
      run: fake.run,
      log: (m) => out.push(m),
      err: (m) => errs.push(m),
      platform: "win32",
      env: { POS_DATA_DIR: path.join(tmp, "FoodBankPOS"), SCOOP_GLOBAL: path.join(tmp, "scoop-global") },
      ask: null,
      portInUse: async () => false,
      provision: async (url, spec) => {
        assert.equal(spec.role, APP_ROLE);
        assert.equal(spec.database, APP_DB);
        assert.match(url, /^postgres:\/\/postgres:[A-Za-z0-9]{32}@127\.0\.0\.1:5432\/postgres$/);
        provisioned.push(spec.password);
      },
      prepareApp: async (url, m) => {
        prepared.push({ url, ...m });
      },
      now: () => new Date("2026-12-17T00:00:00Z"),
      ...over,
    };
    return { deps, calls: fake.calls, provisioned, prepared, out, errs };
  }

  it("--test-install이면 설정 파일에 시험 설치 표시를 남긴다", async () => {
    const t = setupDeps();
    assert.equal(await runSetup({ manager: "m@example.com", backupDir: path.join(tmp, "b"), testInstall: true }, t.deps), 0, t.errs.join("\n"));
    const env = parseEnv(fs.readFileSync(dataLayout(t.deps.env).envFile, "utf8"));
    assert.equal(env.POS_TEST_INSTALL, "1");
    assert.ok(t.out.some((l) => l.includes("시험 설치")));
  });

  it("폴더 권한 → initdb → 임시 시작 → DB·설정 파일 → 마이그레이션·관리직 → 멈춤 → PostgreSQL 업데이트 막기", async () => {
    const backupDir = path.join(tmp, "ext-backup");
    const t = setupDeps();
    const code = await runSetup({ manager: "Manager@Example.com", name: "관리 예시", backupDir }, t.deps);
    assert.equal(code, 0, t.errs.join("\n"));
    const L = dataLayout(t.deps.env);
    assert.deepEqual(
      t.calls.map((c) => label(c).split(" ").slice(0, 2).join(" ")),
      ["ps:elevated", "ps:lockscoop", "ps:protect", "initdb -D", "pg_ctl start", "pg_ctl stop", "ps:protect", "ps:scoop hold"],
    );
    assert.equal(t.calls[4]!.args[0], "start");
    assert.equal(t.calls[5]!.args[0], "stop");
    // initdb·pg_ctl 동안만 설치한 계정에 권한을 주고, 끝나면 뺀다.
    assert.equal(t.calls[2]!.opts?.env?.POS_TARGET, L.dir);
    assert.equal(t.calls[2]!.opts?.env?.POS_INCLUDE_ME, "1");
    assert.equal(t.calls[6]!.opts?.env?.POS_TARGET, L.dir);
    assert.equal(t.calls[6]!.opts?.env?.POS_INCLUDE_ME, undefined);
    // 서비스가 SYSTEM으로 돌릴 Scoop 전체 설치 폴더를 막고, PostgreSQL은 전체 설치에서 쓴다.
    assert.equal(t.calls[1]!.opts?.env?.POS_TARGET, path.join(tmp, "scoop-global"));
    assert.equal(t.calls[3]!.cmd, path.join(globalPaths(t.deps.env).pgBin, "initdb.exe"));
    assert.deepEqual(t.calls[7]!.args.at(-1)!.endsWith("scoop hold postgresql --global"), true);
    // 127.0.0.1에서만, 정한 포트로
    assert.match(fs.readFileSync(path.join(L.pgdata, "postgresql.conf"), "utf8"), /listen_addresses = '127\.0\.0\.1'\nport = 5432/);
    // 설정 파일: 앱 계정 주소, 백업 폴더·암호
    const env = parseEnv(fs.readFileSync(L.envFile, "utf8"));
    assert.equal(env.DATABASE_URL, `postgres://${APP_ROLE}:${t.provisioned[0]}@127.0.0.1:5432/${APP_DB}`);
    assert.equal(env.BACKUP_DIR, backupDir);
    assert.match(env.BACKUP_PASSWORD ?? "", /^[A-Za-z0-9]{24}$/);
    // 새 설치는 direct 방식: 메인 PC의 tailnet 주소에 HTTPS 443, 127.0.0.1은 상태 확인용.
    assert.equal(env.IDENTITY_MODE, "direct");
    assert.equal(env.HOST, "127.0.0.1");
    assert.equal(env.HTTPS_PORT, "443");
    assert.equal(loadConfig({ ...env }).identityMode, "direct");
    const out = t.out.join("\n");
    assert.match(out, /HTTPS 인증서를 켜세요/);
    assert.match(out, /사무실 공용 계정/);
    assert.doesNotMatch(out, /tailscale serve/);
    // 시험 설치 표시는 --test-install로만 남는다.
    assert.equal(env.POS_TEST_INSTALL, undefined);
    assert.ok(loadConfig({ ...env }).backup);
    assert.ok(fs.existsSync(backupDir));
    // 관리자 암호 파일은 남지 않는다.
    assert.deepEqual(fs.readdirSync(L.dir).filter((f) => f.startsWith(".setup-")), []);
    assert.deepEqual(t.prepared, [{ url: env.DATABASE_URL, login: "manager@example.com", name: "관리 예시" }]);
    // 백업 암호를 한 번 보여 준다.
    assert.ok(t.out.some((l) => l.includes(env.BACKUP_PASSWORD!)));
  });

  it("이미 설정돼 있거나 데이터 폴더가 있으면 아무것도 바꾸지 않는다", async () => {
    const t = setupDeps();
    const L = dataLayout(t.deps.env);
    fs.mkdirSync(L.dir, { recursive: true });
    fs.writeFileSync(L.envFile, "DATABASE_URL=postgres://pos:x@127.0.0.1/pos\n");
    assert.equal(await runSetup({ manager: "m@example.com", backupDir: path.join(tmp, "b") }, t.deps), 1);
    assert.equal(fs.readFileSync(L.envFile, "utf8"), "DATABASE_URL=postgres://pos:x@127.0.0.1/pos\n");

    fs.rmSync(L.envFile);
    fs.mkdirSync(L.pgdata);
    fs.writeFileSync(path.join(L.pgdata, "PG_VERSION"), "16\n");
    const t2 = setupDeps();
    assert.equal(await runSetup({ manager: "m@example.com", backupDir: path.join(tmp, "b") }, t2.deps), 1);
    assert.ok(!t2.calls.some((c) => base(c.cmd) === "initdb"));
  });

  it("관리자 권한이 아니거나, 포트를 쓰고 있거나, 관리직 계정이 없으면 시작하지 않는다", async () => {
    const notAdmin = setupDeps({}, (c) => (isPs(c, "IsInRole") ? { stdout: "False" } : undefined));
    assert.equal(await runSetup({ manager: "m@example.com" }, notAdmin.deps), 1);
    assert.equal(notAdmin.calls.length, 1);

    const busy = setupDeps({ portInUse: async () => true });
    assert.equal(await runSetup({ manager: "m@example.com" }, busy.deps), 1);
    assert.ok(!busy.calls.some((c) => isPs(c, "/setowner")));

    const appBusy = setupDeps({ portInUse: async (p) => p === 3000 });
    assert.equal(await runSetup({ manager: "m@example.com" }, appBusy.deps), 1);
    assert.match(appBusy.errs.join("\n"), /3000번 포트/);
    assert.ok(!appBusy.calls.some((c) => isPs(c, "/setowner")));

    // 설정 파일에 쓸 수 없는 백업 폴더 이름이면 폴더를 만들기 전에 멈춘다.
    const badDir = setupDeps();
    assert.equal(await runSetup({ manager: "m@example.com", backupDir: path.join(tmp, "a#b") }, badDir.deps), 2);
    assert.ok(!fs.existsSync(dataLayout(badDir.deps.env).dir));

    const noManager = setupDeps();
    assert.equal(await runSetup({ backupDir: path.join(tmp, "b") }, noManager.deps), 2);
    assert.ok(!fs.existsSync(dataLayout(noManager.deps.env).dir));
  });

  it("Scoop 전체 설치가 아니면(사용자 Scoop만 있음) 아무것도 바꾸지 않는다", async () => {
    const t = setupDeps();
    fs.rmSync(path.join(tmp, "scoop-global", "apps", "postgresql"), { recursive: true });
    assert.equal(await runSetup({ manager: "m@example.com", backupDir: path.join(tmp, "b") }, t.deps), 1);
    assert.match(t.errs.join("\n"), /scoop install -g/);
    assert.match(t.errs.join("\n"), /postgresql/);
    assert.ok(!t.calls.some((c) => isPs(c, "/setowner")));
    assert.ok(!fs.existsSync(dataLayout(t.deps.env).dir));
  });

  it("Scoop 전체 설치 폴더를 막지 못하면 데이터 폴더를 만들지 않는다", async () => {
    const t = setupDeps({}, (c) => (isPs(c, "/setowner") ? { code: 1 } : undefined));
    assert.equal(await runSetup({ manager: "m@example.com", backupDir: path.join(tmp, "b") }, t.deps), 1);
    assert.ok(!fs.existsSync(dataLayout(t.deps.env).dir));
  });

  it("설치가 끝난 뒤 설치한 계정 권한을 빼지 못하면 백업 암호는 보여 주되 실패로 끝낸다", async () => {
    let protects = 0;
    const t = setupDeps({}, (c) => {
      if (isPs(c, "SetAccessRuleProtection") && !isPs(c, "/setowner") && ++protects === 2) return { code: 1 };
    });
    // 설정은 끝났으니 다시 할 일은 pos service install뿐이라는 코드로 끝낸다(.exe 마법사가 이 값으로 안내를 고른다).
    assert.equal(await runSetup({ manager: "m@example.com", backupDir: path.join(tmp, "b") }, t.deps), EXIT_SERVICE_PENDING);
    assert.match(t.out.join("\n"), /자동 백업 암호: /);
    assert.match(t.errs.join("\n"), /권한을 빼지 못했어요/);
    assert.doesNotMatch(t.out.join("\n"), /다음 순서/);
  });

  it("Windows가 아니면 쓰지 않는다", async () => {
    const t = setupDeps({ platform: "linux" });
    assert.equal(await runSetup({ manager: "m@example.com" }, t.deps), 2);
    assert.equal(t.calls.length, 0);
  });

  it("설정 파일을 쓴 뒤 DB 준비가 실패해도 PostgreSQL을 멈추고 임시 권한을 뺀다", async () => {
    const t = setupDeps({
      prepareApp: async () => {
        throw new Error("마이그레이션 실패(예시)");
      },
    });
    assert.equal(await runSetup({ manager: "m@example.com", backupDir: path.join(tmp, "b") }, t.deps), 1);
    const L = dataLayout(t.deps.env);
    assert.ok(fs.existsSync(L.envFile));
    assert.deepEqual(t.calls.slice(-2).map((c) => label(c).split(" ").slice(0, 2).join(" ")), ["pg_ctl stop", "ps:protect"]);
    const last = t.calls.at(-1)!;
    assert.equal(last.opts?.env?.POS_TARGET, L.dir);
    assert.equal(last.opts?.env?.POS_INCLUDE_ME, undefined);
    assert.match(t.errs.join("\n"), /DB를 준비하지 못했어요/);
    assert.match(t.errs.join("\n"), /치운 뒤 pos setup을 다시/);
    assert.doesNotMatch(t.errs.join("\n"), /권한도 빼지 못했어요/);
    assert.ok(!t.calls.some((c) => label(c).startsWith("ps:scoop hold")));
  });

  it("시험 설치가 중간에 멈추면 다시 할 때도 --test-install을 붙이라고 안내한다", async () => {
    const t = setupDeps({
      prepareApp: async () => {
        throw new Error("마이그레이션 실패(예시)");
      },
    });
    // 설정 파일은 이미 썼지만 DB 준비가 안 됐으니 서비스 등록만 남은 경우(EXIT_SERVICE_PENDING)가 아니다.
    assert.equal(await runSetup({ manager: "m@example.com", backupDir: path.join(tmp, "b"), testInstall: true }, t.deps), 1);
    assert.ok(fs.existsSync(dataLayout(t.deps.env).envFile));
    assert.match(t.errs.join("\n"), /치운 뒤 pos setup --test-install을 다시/);
  });

  it("설정이 끝난 뒤 서비스 등록만 실패하거나 예외로 멈추면 서비스 등록만 다시 하라는 코드로 끝낸다", async () => {
    const errs: string[] = [];
    const e = (m: string) => errs.push(m);
    assert.equal(await setupThenService(0, async () => 0, e), 0);
    assert.equal(await setupThenService(0, async () => 1, e), EXIT_SERVICE_PENDING);
    assert.match(errs.join("\n"), /pos service install만 다시/);
    errs.length = 0;
    const thrown = async (): Promise<number> => {
      throw new Error("서비스 등록 예외(예시)");
    };
    assert.equal(await setupThenService(0, thrown, e), EXIT_SERVICE_PENDING);
    assert.match(errs.join("\n"), /서비스 등록 예외\(예시\)/);
    assert.match(errs.join("\n"), /pos service install만 다시/);
    let called = false;
    const install = async () => ((called = true), 0);
    assert.equal(await setupThenService(1, install, e), 1);
    assert.equal(await setupThenService(EXIT_SERVICE_PENDING, install, e), EXIT_SERVICE_PENDING);
    assert.equal(called, false);
  });

  it("initdb가 실패하거나 중간에 예외가 나도 임시 권한을 빼고, 그것마저 실패하면 알린다", async () => {
    const initFail = setupDeps({}, (c) => (base(c.cmd) === "initdb" ? { code: 1 } : undefined));
    assert.equal(await runSetup({ manager: "m@example.com", backupDir: path.join(tmp, "b") }, initFail.deps), 1);
    assert.equal(label(initFail.calls.at(-1)!).split(" ")[0], "ps:protect");
    assert.equal(initFail.calls.at(-1)!.opts?.env?.POS_INCLUDE_ME, undefined);

    let protects = 0;
    const both = setupDeps(
      {
        provision: async () => {
          throw new Error("접속 실패(예시)");
        },
      },
      (c) => {
        if (isPs(c, "SetAccessRuleProtection") && !isPs(c, "/setowner") && ++protects === 2) return { code: 1 };
      },
    );
    assert.equal(await runSetup({ manager: "m@example.com", backupDir: path.join(tmp, "b2") }, both.deps), 1);
    assert.match(both.errs.join("\n"), /권한도 빼지 못했어요/);
    assert.ok(!fs.existsSync(dataLayout(both.deps.env).envFile));
  });

  it("폴더 권한을 막지 못하면 데이터 폴더를 만들지 않는다", async () => {
    const t = setupDeps({}, (c) => (isPs(c, "SetAccessRuleProtection") ? { code: 1 } : undefined));
    assert.equal(await runSetup({ manager: "m@example.com", backupDir: path.join(tmp, "b") }, t.deps), 1);
    assert.ok(!t.calls.some((c) => base(c.cmd) === "initdb"));
  });
});

describe("pos service", () => {
  function serviceDeps(states: Record<string, string>, handler?: (c: Call) => Partial<{ code: number; stdout: string }> | void) {
    const L = dataLayout({ POS_DATA_DIR: path.join(tmp, "FoodBankPOS") });
    fs.mkdirSync(L.pgdata, { recursive: true });
    fs.writeFileSync(path.join(L.pgdata, "PG_VERSION"), "16\n");
    fs.writeFileSync(L.envFile, "DATABASE_URL=postgres://pos:x@127.0.0.1:5432/pos\nPORT=3100\n");
    const g = fakeGlobalScoop(path.join(tmp, "scoop-global"));
    const out: string[] = [];
    const errs: string[] = [];
    const health: string[] = [];
    const fake = fakeRunner((c) => {
      const h = handler?.(c);
      if (h) return h;
      if (isPs(c, "IsInRole")) return { stdout: "True" };
      if (isPs(c, "Get-Service")) return { stdout: states[c.opts!.env!.POS_SERVICE!] ?? "Missing" };
      if (isPs(c, "Start-Service")) states[c.opts!.env!.POS_SERVICE!] = "Running";
      if (base(c.cmd) === APP_SERVICE && c.args[0] === "install") states[APP_SERVICE] = "Stopped";
      if (base(c.cmd) === "pg_ctl" && c.args[0] === "register") states[PG_SERVICE] = "Stopped";
    });
    const deps: ServiceDeps = {
      run: fake.run,
      log: (m) => out.push(m),
      err: (m) => errs.push(m),
      platform: "win32",
      env: { POS_DATA_DIR: L.dir, SCOOP_GLOBAL: g.root },
      waitForHealth: async (port, _ms, host) => {
        health.push(`${host}:${port}`);
        return true;
      },
    };
    return { deps, calls: fake.calls, L, g, out, errs, health };
  }

  it("처음 등록: PostgreSQL 등록·시작 → WinSW 복사·설정·등록·시작 → 응답 확인", async () => {
    const t = serviceDeps({});
    assert.equal(await serviceInstall(t.deps), 0, t.errs.join("\n"));
    const seq = t.calls.map(label);
    assert.deepEqual(seq, [
      "ps:elevated",
      "ps:lockscoop",
      "ps:protect",
      `ps:state ${PG_SERVICE}`,
      `pg_ctl register -N ${PG_SERVICE} -D ${t.L.pgdata} -S auto -w`,
      `sc failure ${PG_SERVICE} reset= 86400 actions= restart/60000/restart/60000/restart/60000`,
      `ps:start ${PG_SERVICE}`,
      `ps:state ${APP_SERVICE}`,
      `${APP_SERVICE} install`,
      `ps:start ${APP_SERVICE}`,
    ]);
    const xml = fs.readFileSync(path.join(t.L.service, `${APP_SERVICE}.xml`), "utf8");
    // Scoop 전체 설치의 current 경로(scoop update 뒤에도 그대로, 관리자만 고칠 수 있음)
    assert.ok(xml.includes(`<executable>${t.g.node}</executable>`));
    assert.ok(xml.includes(`"${t.g.cli}" start`));
    assert.equal(t.calls[4]!.cmd, path.join(t.g.pgBin, "pg_ctl.exe"));
    assert.equal(t.calls[2]!.opts?.env?.POS_TARGET, t.L.dir);
    assert.equal(t.calls[2]!.opts?.env?.POS_INCLUDE_ME, undefined);
    assert.match(xml, /<stopparentprocessfirst>true<\/stopparentprocessfirst>/);
    assert.equal(fs.readFileSync(path.join(t.L.service, `${APP_SERVICE}.exe`), "utf8"), "fake exe");
    assert.deepEqual(t.health, ["127.0.0.1:3100"]);
  });

  it("direct 방식이면 응답은 127.0.0.1로 확인하고, Serve 대신 HTTPS 주소를 안내한다", async () => {
    const t = serviceDeps({});
    fs.appendFileSync(t.L.envFile, "IDENTITY_MODE=direct\nHTTPS_PORT=8443\n");
    assert.equal(await serviceInstall(t.deps), 0, t.errs.join("\n"));
    assert.deepEqual(t.health, ["127.0.0.1:3100"]);
    const out = t.out.join("\n");
    assert.match(out, /https:\/\/<이 PC 이름>\.<tailnet>\.ts\.net:8443\//);
    assert.doesNotMatch(out, /tailscale serve/);
    // 다른 직원 기기가 닿도록 앱을 시작하기 전에 방화벽을 Tailscale 주소에만 연다.
    const seq = t.calls.map(label);
    const fw = seq.indexOf("ps:firewall 8443");
    assert.ok(fw >= 0 && fw < seq.indexOf(`ps:start ${APP_SERVICE}`), seq.join(" | "));
    const ps = script(t.calls[fw]!);
    assert.match(ps, /-RemoteAddress '100\.64\.0\.0\/10'/);
    assert.match(ps, /-Direction Inbound/);
    assert.equal(t.calls[fw]!.opts?.env?.POS_RULE, FIREWALL_RULE);
  });

  it("serve 방식이면 방화벽을 건드리지 않고, 규칙을 못 만들어도 설치는 이어 간다", async () => {
    const serve = serviceDeps({});
    assert.equal(await serviceInstall(serve.deps), 0);
    assert.ok(!serve.calls.map(label).some((s) => s.startsWith("ps:firewall")));
    const t = serviceDeps({}, (c) => (isPs(c, "New-NetFirewallRule") ? { code: 1 } : undefined));
    fs.appendFileSync(t.L.envFile, "IDENTITY_MODE=direct\n");
    assert.equal(await serviceInstall(t.deps), 0, t.errs.join("\n"));
    assert.match(t.errs.join("\n"), /100\.64\.0\.0\/10/);
    assert.ok(t.calls.map(label).includes("ps:firewall 443"));
  });

  it("예전 direct 설정(HOST가 tailnet IP)은 그 주소로 확인하고, 방화벽 규칙 없이 HTTPS로 바꾸는 방법을 알린다", async () => {
    const t = serviceDeps({});
    fs.appendFileSync(t.L.envFile, "IDENTITY_MODE=direct\nHOST=100.64.0.7\n");
    assert.equal(await serviceInstall(t.deps), 0, t.errs.join("\n"));
    assert.deepEqual(t.health, ["100.64.0.7:3100"]);
    assert.ok(!t.calls.map(label).some((s) => s.startsWith("ps:firewall")));
    const out = t.out.join("\n");
    assert.match(out, /http:\/\/100\.64\.0\.7:3100\//);
    assert.match(out, /예전 direct 설정을 HTTPS로 바꾸기/);
    assert.doesNotMatch(out, /tailscale serve/);
  });

  it("이미 등록돼 있으면 다시 등록하지 않고 시작만", async () => {
    const t = serviceDeps({ [PG_SERVICE]: "Running", [APP_SERVICE]: "Running" });
    fs.mkdirSync(t.L.service, { recursive: true });
    fs.writeFileSync(path.join(t.L.service, `${APP_SERVICE}.exe`), "old exe");
    assert.equal(await serviceInstall(t.deps), 0);
    const seq = t.calls.map(label);
    assert.ok(!seq.some((s) => s.includes("register") || s.endsWith(" install")));
    // 돌고 있는 서비스 실행 파일은 바꾸지 않는다.
    assert.equal(fs.readFileSync(path.join(t.L.service, `${APP_SERVICE}.exe`), "utf8"), "old exe");
  });

  it("pos setup 전이거나, Scoop 전체 설치에 pos·WinSW가 없으면 등록하지 않는다", async () => {
    const t = serviceDeps({});
    fs.rmSync(t.L.envFile);
    assert.equal(await serviceInstall(t.deps), 1);
    assert.equal(t.calls.length, 1);
    for (const app of ["pos", "winsw"]) {
      const t2 = serviceDeps({});
      fs.rmSync(path.join(t2.g.root, "apps", app), { recursive: true });
      assert.equal(await serviceInstall(t2.deps), 1);
      assert.match(t2.errs.join("\n"), new RegExp(app));
      assert.ok(!t2.calls.some((c) => isPs(c, "/setowner") || base(c.cmd) === "pg_ctl"));
    }
    // 폴더를 막지 못하면 등록하지 않는다.
    const t3 = serviceDeps({}, (c) => (isPs(c, "/setowner") ? { code: 1 } : undefined));
    assert.equal(await serviceInstall(t3.deps), 1);
    assert.ok(!t3.calls.some((c) => base(c.cmd) === "pg_ctl"));
    // 설정 폴더를 다시 막지 못해도 등록하지 않는다.
    const t4 = serviceDeps({}, (c) => (isPs(c, "SetAccessRuleProtection") && !isPs(c, "/setowner") ? { code: 1 } : undefined));
    assert.equal(await serviceInstall(t4.deps), 1);
    assert.ok(t4.calls.some((c) => isPs(c, "/setowner")));
    assert.ok(!t4.calls.some((c) => base(c.cmd) === "pg_ctl"));
  });

  it("등록 지우기: 앱 → PostgreSQL 순으로 멈추고 지우며, 데이터는 둔다", async () => {
    const t = serviceDeps({ [PG_SERVICE]: "Running", [APP_SERVICE]: "Running" });
    fs.mkdirSync(t.L.service, { recursive: true });
    fs.writeFileSync(path.join(t.L.service, `${APP_SERVICE}.exe`), "exe");
    assert.equal(await serviceUninstall(t.deps), 0);
    const seq = t.calls.map(label).filter((s) => !s.startsWith("ps:state") && s !== "ps:elevated");
    // 앱 전용 방화벽 규칙은 방식과 상관없이 마지막에 정리한다(없으면 그냥 넘어감).
    assert.deepEqual(seq, [`ps:stop ${APP_SERVICE}`, `${APP_SERVICE} uninstall`, `ps:stop ${PG_SERVICE}`, `pg_ctl unregister -N ${PG_SERVICE}`, "ps:firewall-remove"]);
    assert.ok(fs.existsSync(t.L.envFile));
    assert.ok(fs.existsSync(t.L.pgdata));
  });

  it("direct 방식 등록을 지우면 방화벽 규칙도 지운다", async () => {
    const t = serviceDeps({ [PG_SERVICE]: "Running", [APP_SERVICE]: "Running" }, (c) => (isPs(c, "Remove-NetFirewallRule") ? { stdout: "removed\r\n" } : undefined));
    fs.appendFileSync(t.L.envFile, "IDENTITY_MODE=direct\n");
    fs.mkdirSync(t.L.service, { recursive: true });
    fs.writeFileSync(path.join(t.L.service, `${APP_SERVICE}.exe`), "exe");
    assert.equal(await serviceUninstall(t.deps), 0);
    assert.equal(t.calls.map(label).filter((s) => s.startsWith("ps:firewall")).join(), "ps:firewall-remove");
    assert.match(t.out.join("\n"), /지움: 방화벽 규칙 FoodBankPOS-HTTPS/);
  });

  it("HTTPS로 바꿨다가 예전 설정(serve나 tailnet IP의 HTTP)으로 되돌렸어도, 지울 때 남은 방화벽 규칙을 지운다", async () => {
    for (const extra of ["", "IDENTITY_MODE=direct\nHOST=100.64.0.7\n"]) {
      const t = serviceDeps({ [PG_SERVICE]: "Running", [APP_SERVICE]: "Running" }, (c) => (isPs(c, "Remove-NetFirewallRule") ? { stdout: "removed" } : undefined));
      fs.appendFileSync(t.L.envFile, extra);
      assert.equal(await serviceUninstall(t.deps), 0);
      const fw = t.calls.find((c) => isPs(c, "Remove-NetFirewallRule"))!;
      assert.equal(fw.opts?.env?.POS_RULE, FIREWALL_RULE);
      assert.match(t.out.join("\n"), /지움: 방화벽 규칙/);
    }
  });

  it("방화벽 규칙이 원래 없으면 지웠다고 적지 않고, 못 지우면 손으로 지우라고 알린다(등록 지우기는 성공)", async () => {
    const none = serviceDeps({ [PG_SERVICE]: "Running", [APP_SERVICE]: "Running" }, (c) => (isPs(c, "Remove-NetFirewallRule") ? { stdout: "none" } : undefined));
    assert.equal(await serviceUninstall(none.deps), 0);
    assert.doesNotMatch(none.out.join("\n"), /방화벽/);
    assert.equal(none.errs.length, 0);
    const fail = serviceDeps({ [PG_SERVICE]: "Running", [APP_SERVICE]: "Running" }, (c) => (isPs(c, "Remove-NetFirewallRule") ? { code: 1 } : undefined));
    assert.equal(await serviceUninstall(fail.deps), 0);
    assert.match(fail.errs.join("\n"), /FoodBankPOS-HTTPS/);
  });
});

describe("pos update", () => {
  function updateDeps(opts: { installedAfter?: string; migrateCode?: number; healthy?: boolean; backupOk?: boolean; backupThrows?: boolean; appState?: string; updateFails?: boolean; currentGone?: boolean; directApp?: boolean; rollbackStopFails?: boolean; admin?: boolean; host?: string } = {}) {
    const g = fakeGlobalScoop(path.join(tmp, "scoop-global"), ["pos", "nodejs-lts"]);
    const prefix = path.join(g.root, "apps", "pos", "current");
    const writeVersion = (v: string) => {
      fs.mkdirSync(path.join(prefix, "server"), { recursive: true });
      fs.writeFileSync(path.join(prefix, "server", "package.json"), JSON.stringify({ version: v }));
    };
    writeVersion("0.1.0");
    const states: Record<string, string> = opts.appState === "Missing" ? {} : { [APP_SERVICE]: opts.appState ?? "Running" };
    const out: string[] = [];
    const errs: string[] = [];
    let backups = 0;
    let appAtBackup = "";
    let healthChecks = 0;
    const healthHosts: string[] = [];
    let stops = 0;
    const fake = fakeRunner((c) => {
      if (isPs(c, "IsInRole")) return { stdout: opts.admin === false ? "False" : "True" };
      if (isPs(c, "scoop update pos")) {
        // Scoop은 기존 current를 끊은 뒤 새 버전을 깐다. 설치가 실패하면 current가 없을 수 있다.
        if (opts.currentGone) {
          fs.rmSync(prefix, { recursive: true, force: true });
          return { code: 1 };
        }
        writeVersion(opts.installedAfter ?? "0.2.0");
        if (opts.updateFails) return { code: 1 };
      }
      if (isPs(c, "scoop reset pos@0.1.0")) writeVersion("0.1.0");
      // 멈추기 스크립트도 Get-Service를 쓰니 먼저 본다.
      if (isPs(c, "Stop-Service")) {
        stops++;
        if (opts.rollbackStopFails && stops > 1) return { code: 1 };
        states[c.opts!.env!.POS_SERVICE!] = "Stopped";
        return;
      }
      if (isPs(c, "Get-Service")) return { stdout: states[c.opts!.env!.POS_SERVICE!] ?? "Missing" };
      if (isPs(c, "Start-Service")) states[c.opts!.env!.POS_SERVICE!] = "Running";
      if (c.args[1] === "migrate") {
        // 새 버전의 cli로 설치 설정 파일을 써서 돌린다.
        assert.equal(c.args[0], path.join(prefix, "server", "dist", "cli.js"));
        assert.equal(c.opts?.env?.POS_ENV_FILE, "C:\\ProgramData\\FoodBankPOS\\pos.env");
        return { code: opts.migrateCode ?? 0 };
      }
    });
    const deps: UpdateDeps = {
      run: fake.run,
      log: (m) => out.push(m),
      err: (m) => errs.push(m),
      platform: "win32",
      currentVersion: "0.1.0",
      latestVersion: async () => "0.2.0",
      ask: null,
      backup: async () => {
        backups++;
        appAtBackup = states[APP_SERVICE] ?? "";
        if (opts.backupThrows) throw new Error("DB에 연결하지 못했어요(예시)");
        return opts.backupOk === false
          ? { ok: false, reason: "folder_missing", message: "백업 폴더를 찾지 못했어요(예시)" }
          : { ok: true, file: "E:\\backup\\foodbank-pos-update-20261217-1000.posbak", size: 10 };
      },
      port: 3000,
      env: { SCOOP_GLOBAL: g.root },
      envFile: "C:\\ProgramData\\FoodBankPOS\\pos.env",
      restoreArgs: "-h 127.0.0.1 -p 5432 -U pos -d foodbank_pos",
      host: opts.host ?? "127.0.0.1",
      waitForHealth: async (_port, host) => {
        healthChecks++;
        healthHosts.push(host);
        // 첫 확인(새 버전)만 opts.healthy를 따르고, 되돌린 뒤에는 정상.
        return healthChecks > 1 ? true : (opts.healthy ?? true);
      },
      // 서비스가 돌면 포트를 듣는다. directApp은 pos start로 직접 띄운 앱(서비스와 무관하게 듣는다).
      appListening: async () => opts.directApp === true || states[APP_SERVICE] === "Running",
    };
    return { deps, calls: fake.calls, out, errs, states, prefix, backups: () => backups, appAtBackup: () => appAtBackup, healthHosts };
  }

  it("백업 → 멈춤 → scoop update → 새 버전 migrate → 시작·응답 확인", async () => {
    const t = updateDeps();
    assert.equal(await runUpdate({ yes: true }, t.deps), 0, t.errs.join("\n"));
    assert.equal(t.backups(), 1);
    // 앱을 멈춘 뒤에 백업한다(그 사이 기록이 백업에서 빠지지 않게).
    assert.equal(t.appAtBackup(), "Stopped");
    assert.deepEqual(
      t.calls.map(label).filter((s) => !s.startsWith("ps:state")),
      [
        "ps:elevated",
        "ps:lockscoop",
        `ps:stop ${APP_SERVICE}`,
        "ps:scoop update",
        "ps:scoop update pos --global",
        `node ${path.join(t.prefix, "server", "dist", "cli.js")} migrate`,
        `ps:start ${APP_SERVICE}`,
      ],
    );
    assert.ok(t.out.some((l) => l.includes("0.1.0 → 0.2.0")));
  });

  it("이미 최신이거나 --check면 아무것도 바꾸지 않는다", async () => {
    const t = updateDeps();
    assert.equal(await runUpdate({ yes: true }, { ...t.deps, latestVersion: async () => "0.1.0" }), 0);
    assert.equal(t.calls.length, 0);
    assert.equal(await runUpdate({ check: true }, t.deps), 0);
    assert.equal(t.calls.length, 0);
    assert.equal(t.backups(), 0);
  });

  it("백업이 실패하면 받지 않고 앱을 다시 켠다", async () => {
    const t = updateDeps({ backupOk: false });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.ok(!t.calls.some((c) => isPs(c, "scoop update")));
    assert.equal(t.states[APP_SERVICE], "Running");
  });

  it("백업이 예외로 끝나도 받지 않고 원래 돌던 앱을 다시 켠다", async () => {
    const t = updateDeps({ backupThrows: true });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.ok(!t.calls.some((c) => isPs(c, "scoop update")));
    assert.equal(t.states[APP_SERVICE], "Running");
    assert.match(t.errs.join("\n"), /DB에 연결하지 못했어요/);
  });

  it("새 버전 응답은 설정 파일의 HOST로 확인한다", async () => {
    const t = updateDeps({ host: "::1", appState: "Running" });
    assert.equal(await runUpdate({ yes: true }, t.deps), 0, t.errs.join("\n"));
    assert.deepEqual(t.healthHosts, ["::1"]);
  });

  it("pos start로 직접 띄운 앱이 돌고 있으면 백업·Scoop·마이그레이션을 시작하지 않는다", async () => {
    for (const appState of ["Missing", "Stopped", "Running"]) {
      const t = updateDeps({ directApp: true, appState });
      assert.equal(await runUpdate({ yes: true }, t.deps), 1);
      assert.equal(t.backups(), 0);
      assert.ok(!t.calls.some((c) => isPs(c, "scoop update") || c.args[1] === "migrate"));
      assert.match(t.errs.join("\n"), /직접 띄운/);
      // 원래 돌던 서비스는 다시 켠다.
      if (appState === "Running") assert.equal(t.states[APP_SERVICE], "Running");
    }
  });

  it("되돌리다가 앱을 멈추지 못하면 버전을 바꾸지 않고 직접 할 일을 알려 준다", async () => {
    const t = updateDeps({ migrateCode: 1, rollbackStopFails: true });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.ok(!t.calls.some((c) => isPs(c, "scoop reset")));
    const guide = t.errs.join("\n");
    assert.match(guide, /멈추지 못해 되돌리지 않았어요/);
    assert.match(guide, /pos decrypt-backup/);
  });

  it("멈춰 있던 앱은 멈추지도 켜지도 않는다(백업 실패·성공 모두)", async () => {
    const failed = updateDeps({ appState: "Stopped", backupThrows: true });
    assert.equal(await runUpdate({ yes: true }, failed.deps), 1);
    assert.equal(failed.states[APP_SERVICE], "Stopped");
    assert.ok(!failed.calls.some((c) => isPs(c, "Start-Service") || isPs(c, "Stop-Service")));
    const ok = updateDeps({ appState: "Stopped" });
    assert.equal(await runUpdate({ yes: true }, ok.deps), 0);
    assert.equal(ok.states[APP_SERVICE], "Stopped");
    assert.ok(!ok.calls.some((c) => isPs(c, "Start-Service")));
  });

  it("Scoop이 current를 끊고 실패하면(current 없음) 다시 켜기 전에 이전 버전으로 다시 잇는다", async () => {
    const t = updateDeps({ currentGone: true });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    const seq = t.calls.map(label);
    const reset = seq.indexOf("ps:scoop reset pos@0.1.0");
    assert.ok(reset >= 0, seq.join("\n"));
    assert.ok(seq.lastIndexOf(`ps:start ${APP_SERVICE}`) > reset);
    assert.ok(!seq.some((s) => s.includes("migrate")));
    assert.equal(t.states[APP_SERVICE], "Running");
    assert.match(t.errs.join("\n"), /설치 폴더를 읽을 수 없음/);
  });

  it("마이그레이션이 실패하면 이전 버전으로 되돌리고 백업으로 되살리는 방법을 알려 준다(DB는 건드리지 않음)", async () => {
    const t = updateDeps({ migrateCode: 1 });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    const seq = t.calls.map(label);
    assert.ok(seq.includes("ps:scoop reset pos@0.1.0"));
    assert.equal(t.states[APP_SERVICE], "Running");
    const guide = t.errs.join("\n");
    assert.match(guide, /pos decrypt-backup "E:\\backup\\foodbank-pos-update-20261217-1000\.posbak"/);
    assert.match(guide, /DROP SCHEMA public CASCADE; CREATE SCHEMA public;/);
    assert.match(guide, /pg_restore --single-transaction --exit-on-error --no-owner -h 127\.0\.0\.1 -p 5432 -U pos -d foodbank_pos/);
    assert.match(guide, /자동으로 DB를 덮어쓰지 않았어요/);
  });

  it("새 버전이 응답하지 않아도 되돌린다", async () => {
    const t = updateDeps({ healthy: false });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.ok(t.calls.map(label).includes("ps:scoop reset pos@0.1.0"));
  });

  it("Scoop이 새 버전을 받지 않았으면(매니페스트가 그대로) 다시 시작만 하고 알린다", async () => {
    const t = updateDeps({ installedAfter: "0.1.0" });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    const seq = t.calls.map(label);
    assert.ok(!seq.some((s) => s.includes("migrate") || s.includes("reset")));
    assert.equal(t.states[APP_SERVICE], "Running");
    assert.match(t.errs.join("\n"), /매니페스트/);
  });

  it("Scoop이 버전을 바꾼 뒤 실패하면 새 버전으로 띄우지 않고 되돌린다", async () => {
    const t = updateDeps({ updateFails: true });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    const seq = t.calls.map(label);
    assert.ok(seq.includes("ps:scoop reset pos@0.1.0"));
    assert.ok(!seq.some((s) => s.includes("migrate")));
  });

  it("관리자 권한이 아니면 백업도 하지 않는다", async () => {
    const t = updateDeps({ admin: false });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.equal(t.backups(), 0);
    assert.ok(!t.calls.some((c) => isPs(c, "Stop-Service")));
  });

  it("되살리기 안내: 풀어 낸 파일은 메인 PC 내 문서에, 다 쓰면 지우기", () => {
    const steps = restoreSteps("E:\\b\\x.posbak", "-h 127.0.0.1 -p 5432 -U pos -d foodbank_pos").join("\n");
    assert.match(steps, /\$env:USERPROFILE\\Documents\\foodbank-restore\.dump/);
    assert.ok(steps.indexOf("Stop-Service") < steps.indexOf("DROP SCHEMA"));
    assert.ok(steps.indexOf("DROP SCHEMA") < steps.indexOf("pg_restore"));
    assert.match(steps, /지우세요/);
  });

  it("터미널이 아닌데 --yes가 없으면 묻지 못하므로 멈춘다", async () => {
    const t = updateDeps();
    assert.equal(await runUpdate({}, t.deps), 2);
    assert.equal(t.backups(), 0);
  });
});

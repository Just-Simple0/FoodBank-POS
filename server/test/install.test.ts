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
import { appHosts, dataLayout, exeInstall, FIREWALL_RULE, generateSecret, LAYOUT_MARKER, listeningOnAny, portInUse, PS_UTF8, renderEnvFile, setEnvValue, waitForHealth, type InstallPaths, type RunOptions, type Runner } from "../src/ops/system.js";
import { fetchLatestVersion, INSTALLER_ARGS, installerName, isNewer, parseVersion, restoreSteps, runUpdate, type UpdateDeps } from "../src/ops/update.js";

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
/** 설치 폴더 막기. 데이터 폴더와 달리 Users에게 읽기를 준다. */
const isLock = (c: Call) => isPs(c, "S-1-5-32-545");
/** 실행 파일 이름(.exe 없이). Windows에서는 exe()가 .exe를 붙인다. */
const base = (cmd: string) => cmd.split(/[\\/]/).pop()!.replace(/\.exe$/i, "");
const label = (c: Call): string => {
  if (c.cmd !== "powershell.exe") return `${base(c.cmd)} ${c.args.join(" ")}`;
  const s = script(c);
  if (s.includes("IsInRole")) return "ps:elevated";
  if (s.includes("GetOwner") && !s.includes("SetAccessRuleProtection")) return "ps:owner";
  // 설치 폴더만 Users에게 읽기를 준다.
  if (s.includes("S-1-5-32-545")) return "ps:lock";
  if (s.includes("SetAccessRuleProtection")) return "ps:protect";
  assert.ok(!s.includes("New-NetFirewallRule"), "방화벽은 열지 않는다");
  if (s.includes("Remove-NetFirewallRule")) return "ps:firewall-remove";
  if (s.includes("Start-Service")) return `ps:start ${c.opts?.env?.POS_SERVICE}`;
  if (s.includes("Stop-Service")) return `ps:stop ${c.opts?.env?.POS_SERVICE}`;
  if (s.includes("Get-Service")) return `ps:state ${c.opts?.env?.POS_SERVICE}`;
  return "ps:?";
};

/** 가짜 .exe 설치 폴더(대표 파일과 버전, 설치 표시만). */
function fakeInstall(root: string, apps: string[] = ["postgresql", "node", "pos", "winsw"]): InstallPaths {
  const g = exeInstall(root);
  const files: Record<string, string> = {
    postgresql: path.join(g.pgBin, "pg_ctl.exe"),
    node: g.node,
    pos: g.cli,
    winsw: path.join(g.winswDir, "WinSW.exe"),
  };
  for (const a of apps) {
    fs.mkdirSync(path.dirname(files[a]!), { recursive: true });
    fs.writeFileSync(files[a]!, a === "winsw" ? "fake exe" : "fake");
  }
  writeAppVersion(g, "0.1.0");
  fs.writeFileSync(path.join(root, LAYOUT_MARKER), JSON.stringify({ kind: "exe" }));
  return g;
}

function writeAppVersion(g: InstallPaths, v: string) {
  fs.mkdirSync(path.join(g.appDir, "server"), { recursive: true });
  fs.writeFileSync(path.join(g.appDir, "server", "package.json"), JSON.stringify({ version: v }));
}

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-install-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("도구", () => {
  it("직접 띄운 앱은 설정한 HOST와 루프백 IPv4·IPv6 모두에서 찾는다", async () => {
    assert.deepEqual(appHosts("127.0.0.2"), ["127.0.0.2", "127.0.0.1", "::1"]);
    assert.deepEqual(appHosts("[::1]"), ["::1", "127.0.0.1"]);
    const asked: string[] = [];
    assert.equal(await listeningOnAny(3000, appHosts("127.0.0.2"), async (_p, h) => (asked.push(h), h === "127.0.0.2")), true);
    assert.deepEqual(asked, ["127.0.0.2"]);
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
    assert.equal(await waitForHealth(3000, 1000, fetchImpl, "127.0.0.2"), true);
    assert.equal(await waitForHealth(3000, 1000, fetchImpl, "::1"), true);
    assert.equal(await waitForHealth(3000, 1000, fetchImpl), true);
    assert.deepEqual(urls, ["http://127.0.0.2:3000/api/health", "http://[::1]:3000/api/health", "http://127.0.0.1:3000/api/health"]);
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

  it("설정 파일의 한 줄만 바꾸고 나머지는 그대로 둔다", () => {
    const file = path.join(tmp, "pos.env");
    fs.writeFileSync(file, "# 설명 PUBLIC_ACCESS=on\r\nBACKUP_PASSWORD=abc\r\nPUBLIC_ACCESS=off\r\n\r\n# 끝\r\nPUBLIC_ACCESS = off\r\n");
    setEnvValue(file, "PUBLIC_ACCESS", "on");
    assert.equal(fs.readFileSync(file, "utf8"), "# 설명 PUBLIC_ACCESS=on\r\nBACKUP_PASSWORD=abc\r\nPUBLIC_ACCESS=on\r\n\r\n# 끝\r\n");
    fs.writeFileSync(file, "PORT=3000\n");
    setEnvValue(file, "PUBLIC_ACCESS", "off");
    assert.equal(fs.readFileSync(file, "utf8"), "PORT=3000\r\nPUBLIC_ACCESS=off\r\n");
    assert.deepEqual(fs.readdirSync(tmp), ["pos.env"]);
    assert.throws(() => setEnvValue(file, "PUBLIC_ACCESS", "on\nPORT=1"));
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

  it("파일 이름과 3년 지난 파일 세기(앱이 지우지 않는 백업만)", () => {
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
    assert.equal(countOldBackupFiles(names, "2023-12-16"), 2);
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
    const g = fakeInstall(path.join(tmp, "Program Files", "FoodBankPOS"));
    const provisioned: string[] = [];
    const prepared: { url: string; name: string; pin: string | null }[] = [];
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
      env: { POS_DATA_DIR: path.join(tmp, "FoodBankPOS") },
      install: g,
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
    return { deps, calls: fake.calls, g, provisioned, prepared, out, errs };
  }

  it("--test-install이면 설정 파일에 시험 설치 표시를 남긴다", async () => {
    const t = setupDeps();
    assert.equal(await runSetup({ name: "관리 예시", backupDir: path.join(tmp, "b"), testInstall: true }, t.deps), 0, t.errs.join("\n"));
    const env = parseEnv(fs.readFileSync(dataLayout(t.deps.env).envFile, "utf8"));
    assert.equal(env.POS_TEST_INSTALL, "1");
    assert.ok(t.out.some((l) => l.includes("시험 설치")));
  });

  it("설치 폴더 막기 → 폴더 권한 → initdb → 임시 시작 → DB·설정 파일 → 마이그레이션·책임자 → 멈춤", async () => {
    const backupDir = path.join(tmp, "ext-backup");
    const t = setupDeps();
    const code = await runSetup({ name: " 관리  예시 ", backupDir }, t.deps);
    assert.equal(code, 0, t.errs.join("\n"));
    const L = dataLayout(t.deps.env);
    assert.deepEqual(
      t.calls.map((c) => label(c).split(" ").slice(0, 2).join(" ")),
      ["ps:elevated", "ps:lock", "ps:protect", "initdb -D", "pg_ctl start", "pg_ctl stop", "ps:protect"],
    );
    assert.equal(t.calls[4]!.args[0], "start");
    assert.equal(t.calls[5]!.args[0], "stop");
    // initdb·pg_ctl 동안만 설치한 계정에 권한을 주고, 끝나면 뺀다.
    assert.equal(t.calls[2]!.opts?.env?.POS_TARGET, L.dir);
    assert.equal(t.calls[2]!.opts?.env?.POS_INCLUDE_ME, "1");
    assert.equal(t.calls[6]!.opts?.env?.POS_TARGET, L.dir);
    assert.equal(t.calls[6]!.opts?.env?.POS_INCLUDE_ME, undefined);
    // 서비스가 SYSTEM으로 돌릴 설치 폴더를 막고, PostgreSQL은 설치 폴더의 것을 쓴다.
    assert.equal(t.calls[1]!.opts?.env?.POS_TARGET, t.g.root);
    assert.equal(t.calls[3]!.cmd, path.join(t.g.pgBin, "initdb.exe"));
    // 127.0.0.1에서만, 정한 포트로
    assert.match(fs.readFileSync(path.join(L.pgdata, "postgresql.conf"), "utf8"), /listen_addresses = '127\.0\.0\.1'\nport = 5432/);
    // 설정 파일: 앱 계정 주소, 백업 폴더·암호
    const env = parseEnv(fs.readFileSync(L.envFile, "utf8"));
    assert.equal(env.DATABASE_URL, `postgres://${APP_ROLE}:${t.provisioned[0]}@127.0.0.1:5432/${APP_DB}`);
    assert.equal(env.BACKUP_DIR, backupDir);
    assert.match(env.BACKUP_PASSWORD ?? "", /^[A-Za-z0-9]{24}$/);
    // 앱은 127.0.0.1에만 연다. 없앤 설정(IDENTITY_MODE, HTTPS_PORT)은 쓰지 않는다. 다른 PC에서 쓰는 주소는 꺼 둔 채로 적는다.
    assert.equal(env.IDENTITY_MODE, undefined);
    assert.equal(env.HOST, "127.0.0.1");
    assert.equal(env.HTTPS_PORT, undefined);
    assert.deepEqual([env.PUBLIC_ACCESS, env.PUBLIC_PORT], ["off", "3001"]);
    assert.equal(loadConfig({ ...env }).publicAccess, false);
    const out = t.out.join("\n");
    assert.match(out, /pos reset-pin/);
    assert.match(out, /http:\/\/127\.0\.0\.1:3000\//);
    assert.doesNotMatch(out, /tailscale serve/);
    // 시험 설치 표시는 --test-install로만 남는다.
    assert.equal(env.POS_TEST_INSTALL, undefined);
    assert.ok(loadConfig({ ...env }).backup);
    assert.ok(fs.existsSync(backupDir));
    // 관리자 암호 파일은 남지 않는다.
    assert.deepEqual(fs.readdirSync(L.dir).filter((f) => f.startsWith(".setup-")), []);
    assert.deepEqual(t.prepared, [{ url: env.DATABASE_URL, name: "관리 예시", pin: null }]);
    // 백업 암호를 한 번 보여 준다.
    assert.ok(t.out.some((l) => l.includes(env.BACKUP_PASSWORD!)));
  });

  it("창에서 하면 이름과 PIN을 묻고, 다른 PC에서도 쓰겠다고 하면 그렇게 적는다. PIN은 화면에 남지 않는다", async () => {
    const pins = ["123456", "482915", "482916", "482915", "482915"];
    const t = setupDeps({ ask: async (q) => (/이름/.test(q) ? "관리 예시" : ""), askHidden: async () => pins.shift() ?? "" });
    assert.equal(await runSetup({ publicAccess: true, appPort: 3001 }, t.deps), 0, t.errs.join("\n"));
    assert.deepEqual(t.prepared.map((p) => [p.name, p.pin]), [["관리 예시", "482915"]]);
    const env = parseEnv(fs.readFileSync(dataLayout(t.deps.env).envFile, "utf8"));
    assert.deepEqual([env.PUBLIC_ACCESS, env.PORT, env.PUBLIC_PORT], ["on", "3001", "3002"]);
    assert.ok(loadConfig({ ...env }).publicAccess);
    assert.ok(![...t.out, ...t.errs].join("\n").includes("482915"));
    assert.doesNotMatch(t.out.join("\n"), /pos reset-pin/);

    fs.rmSync(dataLayout(t.deps.env).dir, { recursive: true });
    const bad = setupDeps({ ask: async () => "관리 예시", askHidden: async () => "111111" });
    assert.equal(await runSetup({}, bad.deps), 2);
    assert.ok(!fs.existsSync(dataLayout(bad.deps.env).dir));
  });

  it("이미 설정돼 있거나 데이터 폴더가 있으면 아무것도 바꾸지 않는다", async () => {
    const t = setupDeps();
    const L = dataLayout(t.deps.env);
    fs.mkdirSync(L.dir, { recursive: true });
    fs.writeFileSync(L.envFile, "DATABASE_URL=postgres://pos:x@127.0.0.1/pos\n");
    assert.equal(await runSetup({ name: "관리 예시", backupDir: path.join(tmp, "b") }, t.deps), 1);
    assert.equal(fs.readFileSync(L.envFile, "utf8"), "DATABASE_URL=postgres://pos:x@127.0.0.1/pos\n");

    fs.rmSync(L.envFile);
    fs.mkdirSync(L.pgdata);
    fs.writeFileSync(path.join(L.pgdata, "PG_VERSION"), "16\n");
    const t2 = setupDeps();
    assert.equal(await runSetup({ name: "관리 예시", backupDir: path.join(tmp, "b") }, t2.deps), 1);
    assert.ok(!t2.calls.some((c) => base(c.cmd) === "initdb"));
  });

  it("관리자가 아닌 계정이 데이터 폴더를 먼저 만들어 두었으면 그 안의 것을 쓰지 않고 멈춘다", async () => {
    const foreign = (c: Call) => (label(c) === "ps:owner" ? { stdout: "foreign\r\n" } : undefined);
    const t = setupDeps({}, foreign);
    const L = dataLayout(t.deps.env);
    fs.mkdirSync(L.dir, { recursive: true });
    fs.writeFileSync(L.envFile, "PG_DUMP_BIN=C:\\x\\y.exe\n");
    const o = { name: "관리 예시", backupDir: path.join(tmp, "b") };
    assert.equal(await runSetup(o, t.deps), 1);
    assert.match(t.errs.join("\n"), /관리자가 아닌 계정이 만들어 두어/);
    assert.deepEqual(t.calls.map(label), ["ps:elevated", "ps:owner"]);
    // 표준 계정이 아니라 설치하는 계정 본인이 주인이어도 처음 설치에서는 받지 않는다.
    assert.equal(t.calls[1]!.opts?.env?.POS_INCLUDE_ME, undefined);

    // 처음에 볼 때는 없었는데 만들기 직전에 생긴 것도 본다.
    fs.rmSync(L.dir, { recursive: true });
    const late = setupDeps({ prepare: async () => void fs.mkdirSync(L.dir) }, foreign);
    assert.equal(await runSetup(o, late.deps), 1);
    assert.ok(!late.calls.some((c) => label(c) === "ps:protect"));
    assert.deepEqual(fs.readdirSync(L.dir), []);

    // 주인을 보지 못해도 멈춘다. 관리자가 만든 빈 폴더면 그대로 쓴다.
    const blind = setupDeps({}, (c) => (label(c) === "ps:owner" ? { code: 1, stderr: "Access denied(예시)" } : undefined));
    assert.equal(await runSetup(o, blind.deps), 1);
    assert.match(blind.errs.join("\n"), /주인을 확인하지 못해.*Access denied/);
    const ok = setupDeps({}, (c) => (label(c) === "ps:owner" ? { stdout: "ok\r\n" } : undefined));
    assert.equal(await runSetup(o, ok.deps), 0, ok.errs.join("\n"));
  });

  it("관리자 권한이 아니거나, 포트를 쓰고 있거나, 책임자 이름이 없으면 시작하지 않는다", async () => {
    const notAdmin = setupDeps({}, (c) => (isPs(c, "IsInRole") ? { stdout: "False" } : undefined));
    assert.equal(await runSetup({ name: "관리 예시" }, notAdmin.deps), 1);
    assert.equal(notAdmin.calls.length, 1);

    const busy = setupDeps({ portInUse: async () => true });
    assert.equal(await runSetup({ name: "관리 예시" }, busy.deps), 1);
    assert.ok(!busy.calls.some((c) => isLock(c)));

    const appBusy = setupDeps({ portInUse: async (p) => p === 3000 });
    assert.equal(await runSetup({ name: "관리 예시" }, appBusy.deps), 1);
    assert.match(appBusy.errs.join("\n"), /3000번 포트/);
    assert.ok(!appBusy.calls.some((c) => isLock(c)));

    // 설정 파일에 쓸 수 없는 백업 폴더 이름이면 폴더를 만들기 전에 멈춘다.
    const badDir = setupDeps();
    assert.equal(await runSetup({ name: "관리 예시", backupDir: path.join(tmp, "a#b") }, badDir.deps), 2);
    assert.ok(!fs.existsSync(dataLayout(badDir.deps.env).dir));

    const noManager = setupDeps();
    assert.equal(await runSetup({ backupDir: path.join(tmp, "b") }, noManager.deps), 2);
    assert.ok(!fs.existsSync(dataLayout(noManager.deps.env).dir));
  });

  it("설치 파일로 깐 곳이 아니면(개발 PC 등) 아무것도 바꾸지 않는다", async () => {
    const t = setupDeps({ install: null });
    assert.equal(await runSetup({ name: "관리 예시", backupDir: path.join(tmp, "b") }, t.deps), 1);
    assert.match(t.errs.join("\n"), /설치 파일\(\.exe\)로 깐 메인 PC에서 써요/);
    assert.ok(!t.calls.some((c) => isLock(c)));
    assert.ok(!fs.existsSync(dataLayout(t.deps.env).dir));
  });

  it("설치 폴더를 막지 못하면 데이터 폴더를 만들지 않는다", async () => {
    const t = setupDeps({}, (c) => (isLock(c) ? { code: 1 } : undefined));
    assert.equal(await runSetup({ name: "관리 예시", backupDir: path.join(tmp, "b") }, t.deps), 1);
    assert.ok(!fs.existsSync(dataLayout(t.deps.env).dir));
  });

  it("설치가 끝난 뒤 설치한 계정 권한을 빼지 못하면 백업 암호는 보여 주되 실패로 끝낸다", async () => {
    let protects = 0;
    const t = setupDeps({}, (c) => {
      if (isPs(c, "SetAccessRuleProtection") && !isLock(c) && ++protects === 2) return { code: 1 };
    });
    // 설정은 끝났으니 다시 할 일은 pos service install뿐이라는 코드로 끝낸다(.exe 마법사가 이 값으로 안내를 고른다).
    assert.equal(await runSetup({ name: "관리 예시", backupDir: path.join(tmp, "b") }, t.deps), EXIT_SERVICE_PENDING);
    assert.match(t.out.join("\n"), /자동 백업 암호: /);
    assert.match(t.errs.join("\n"), /권한을 빼지 못했어요/);
    assert.doesNotMatch(t.out.join("\n"), /다음 순서/);
  });

  it("Windows가 아니면 쓰지 않는다", async () => {
    const t = setupDeps({ platform: "linux" });
    assert.equal(await runSetup({ name: "관리 예시" }, t.deps), 2);
    assert.equal(t.calls.length, 0);
  });

  it("설정 파일을 쓴 뒤 DB 준비가 실패해도 PostgreSQL을 멈추고 임시 권한을 뺀다", async () => {
    const t = setupDeps({
      prepareApp: async () => {
        throw new Error("마이그레이션 실패(예시)");
      },
    });
    assert.equal(await runSetup({ name: "관리 예시", backupDir: path.join(tmp, "b") }, t.deps), 1);
    const L = dataLayout(t.deps.env);
    assert.ok(fs.existsSync(L.envFile));
    assert.deepEqual(t.calls.slice(-2).map((c) => label(c).split(" ").slice(0, 2).join(" ")), ["pg_ctl stop", "ps:protect"]);
    const last = t.calls.at(-1)!;
    assert.equal(last.opts?.env?.POS_TARGET, L.dir);
    assert.equal(last.opts?.env?.POS_INCLUDE_ME, undefined);
    assert.match(t.errs.join("\n"), /DB를 준비하지 못했어요/);
    assert.match(t.errs.join("\n"), /치운 뒤 pos setup을 다시/);
    assert.doesNotMatch(t.errs.join("\n"), /권한도 빼지 못했어요/);
  });

  it("시험 설치가 중간에 멈추면 다시 할 때도 --test-install을 붙이라고 안내한다", async () => {
    const t = setupDeps({
      prepareApp: async () => {
        throw new Error("마이그레이션 실패(예시)");
      },
    });
    // 설정 파일은 이미 썼지만 DB 준비가 안 됐으니 서비스 등록만 남은 경우(EXIT_SERVICE_PENDING)가 아니다.
    assert.equal(await runSetup({ name: "관리 예시", backupDir: path.join(tmp, "b"), testInstall: true }, t.deps), 1);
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
    assert.equal(await runSetup({ name: "관리 예시", backupDir: path.join(tmp, "b") }, initFail.deps), 1);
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
        if (isPs(c, "SetAccessRuleProtection") && !isLock(c) && ++protects === 2) return { code: 1 };
      },
    );
    assert.equal(await runSetup({ name: "관리 예시", backupDir: path.join(tmp, "b2") }, both.deps), 1);
    assert.match(both.errs.join("\n"), /권한도 빼지 못했어요/);
    assert.ok(!fs.existsSync(dataLayout(both.deps.env).envFile));
  });

  it("폴더 권한을 막지 못하면 데이터 폴더를 만들지 않는다", async () => {
    const t = setupDeps({}, (c) => (isPs(c, "SetAccessRuleProtection") ? { code: 1 } : undefined));
    assert.equal(await runSetup({ name: "관리 예시", backupDir: path.join(tmp, "b") }, t.deps), 1);
    assert.ok(!t.calls.some((c) => base(c.cmd) === "initdb"));
  });
});

describe("pos service", () => {
  function serviceDeps(states: Record<string, string>, handler?: (c: Call) => Partial<{ code: number; stdout: string }> | void) {
    const L = dataLayout({ POS_DATA_DIR: path.join(tmp, "FoodBankPOS") });
    fs.mkdirSync(L.pgdata, { recursive: true });
    fs.writeFileSync(path.join(L.pgdata, "PG_VERSION"), "16\n");
    fs.writeFileSync(L.envFile, "DATABASE_URL=postgres://pos:x@127.0.0.1:5432/pos\nPORT=3100\n");
    const g = fakeInstall(path.join(tmp, "Program Files", "FoodBankPOS"));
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
      env: { POS_DATA_DIR: L.dir },
      install: g,
      waitForHealth: async (port, _ms, host) => {
        health.push(`${host}:${port}`);
        return true;
      },
    };
    return { deps, calls: fake.calls, L, g, out, errs, health };
  }

  it("처음 등록: PostgreSQL 등록·시작 → WinSW 복사·설정·등록 → 예전 방화벽 규칙 지우기 → 시작 → 응답 확인", async () => {
    const t = serviceDeps({});
    assert.equal(await serviceInstall(t.deps), 0, t.errs.join("\n"));
    const seq = t.calls.map(label);
    assert.deepEqual(seq, [
      "ps:elevated",
      "ps:owner",
      "ps:lock",
      "ps:protect",
      `ps:state ${PG_SERVICE}`,
      `pg_ctl register -N ${PG_SERVICE} -D ${t.L.pgdata} -S auto -w`,
      `sc failure ${PG_SERVICE} reset= 86400 actions= restart/60000/restart/60000/restart/60000`,
      `ps:start ${PG_SERVICE}`,
      `ps:state ${APP_SERVICE}`,
      `${APP_SERVICE} install`,
      "ps:firewall-remove",
      `ps:start ${APP_SERVICE}`,
    ]);
    const xml = fs.readFileSync(path.join(t.L.service, `${APP_SERVICE}.xml`), "utf8");
    // 설치 폴더의 고정 경로(업데이트해도 같은 자리, 관리자만 고칠 수 있음)
    assert.ok(xml.includes(`<executable>${t.g.node}</executable>`));
    assert.ok(xml.includes(`"${t.g.cli}" start`));
    assert.equal(t.calls[5]!.cmd, path.join(t.g.pgBin, "pg_ctl.exe"));
    assert.equal(t.calls[3]!.opts?.env?.POS_TARGET, t.L.dir);
    assert.equal(t.calls[3]!.opts?.env?.POS_INCLUDE_ME, undefined);
    assert.match(xml, /<stopparentprocessfirst>true<\/stopparentprocessfirst>/);
    assert.equal(fs.readFileSync(path.join(t.L.service, `${APP_SERVICE}.exe`), "utf8"), "fake exe");
    assert.deepEqual(t.health, ["127.0.0.1:3100"]);
  });

  it("응답은 127.0.0.1로 확인하고, 메인 PC에서 열 주소를 안내한다", async () => {
    const t = serviceDeps({});
    fs.appendFileSync(t.L.envFile, "HTTPS_PORT=8443\n");
    assert.equal(await serviceInstall(t.deps), 0, t.errs.join("\n"));
    assert.deepEqual(t.health, ["127.0.0.1:3100"]);
    const out = t.out.join("\n");
    assert.match(out, /http:\/\/127\.0\.0\.1:3100\//);
    assert.doesNotMatch(out, /tailscale serve/);
  });

  it("예전 버전이 만든 방화벽 규칙은 설치할 때 지운다. 못 지워도 설치는 이어 간다", async () => {
    const t = serviceDeps({}, (c) => (isPs(c, "Remove-NetFirewallRule") ? { stdout: "removed\r\n" } : undefined));
    assert.equal(await serviceInstall(t.deps), 0, t.errs.join("\n"));
    assert.match(t.out.join("\n"), /지움: 방화벽 규칙 FoodBankPOS-HTTPS/);
    const fail = serviceDeps({}, (c) => (isPs(c, "Remove-NetFirewallRule") ? { code: 1 } : undefined));
    assert.equal(await serviceInstall(fail.deps), 0, fail.errs.join("\n"));
    assert.match(fail.errs.join("\n"), /FoodBankPOS-HTTPS/);
  });

  it("예전 설치의 설정(serve 방식, tailnet IP의 HTTP)이 남아 있으면 고칠 것을 알리고 아무것도 등록하지 않는다", async () => {
    for (const [extra, want] of [
      ["IDENTITY_MODE=serve\n", /IDENTITY_MODE 줄을 지우고/],
      ["IDENTITY_MODE=direct\nHOST=100.64.0.7\n", /HOST는 127\.0\.0\.1로 두세요/],
    ] as const) {
      const t = serviceDeps({});
      fs.appendFileSync(t.L.envFile, extra);
      assert.equal(await serviceInstall(t.deps), 1);
      assert.match(t.errs.join("\n"), want);
      assert.match(t.errs.join("\n"), /예전 설정에서 옮기기/);
      assert.deepEqual(t.calls.map(label), ["ps:elevated", "ps:owner"]);
    }
    // #14부터 pos setup이 쓰던 IDENTITY_MODE=direct는 그대로 등록한다.
    const ok = serviceDeps({});
    fs.appendFileSync(ok.L.envFile, "IDENTITY_MODE=direct\n");
    assert.equal(await serviceInstall(ok.deps), 0, ok.errs.join("\n"));
  });

  it("관리자가 아닌 계정이 만든 데이터 폴더면 등록하지 않는다. 예전에 깐 관리자 본인은 받는다", async () => {
    const t = serviceDeps({}, (c) => (label(c) === "ps:owner" ? { stdout: "foreign" } : undefined));
    assert.equal(await serviceInstall(t.deps), 1);
    assert.match(t.errs.join("\n"), /전에 FoodBank POS를 썼다면 바꾸지 말고/);
    assert.deepEqual(t.calls.map(label), ["ps:elevated", "ps:owner"]);
    const env = t.calls[1]!.opts?.env;
    assert.deepEqual([env?.POS_TARGET, env?.POS_FILE, env?.POS_INCLUDE_ME], [t.L.dir, t.L.envFile, "1"]);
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

  it("pos setup 전이거나, 설치 파일로 깐 곳이 아니거나, 설치 폴더에 pos·WinSW가 없으면 등록하지 않는다", async () => {
    const t = serviceDeps({});
    fs.rmSync(t.L.envFile);
    assert.equal(await serviceInstall(t.deps), 1);
    assert.deepEqual(t.calls.map(label), ["ps:elevated", "ps:owner"]);
    const none = serviceDeps({});
    assert.equal(await serviceInstall({ ...none.deps, install: null }), 1);
    assert.match(none.errs.join("\n"), /설치 파일\(\.exe\)로 깐 메인 PC에서 써요/);
    assert.ok(!none.calls.some((c) => isLock(c) || base(c.cmd) === "pg_ctl"));
    for (const [app, file] of [
      ["pos", (g: InstallPaths) => g.cli],
      ["winsw", (g: InstallPaths) => path.join(g.winswDir, "WinSW.exe")],
    ] as const) {
      const t2 = serviceDeps({});
      fs.rmSync(file(t2.g));
      assert.equal(await serviceInstall(t2.deps), 1);
      assert.match(t2.errs.join("\n"), new RegExp(app));
      assert.ok(!t2.calls.some((c) => isLock(c) || base(c.cmd) === "pg_ctl"));
    }
    // 폴더를 막지 못하면 등록하지 않는다.
    const t3 = serviceDeps({}, (c) => (isLock(c) ? { code: 1 } : undefined));
    assert.equal(await serviceInstall(t3.deps), 1);
    assert.ok(!t3.calls.some((c) => base(c.cmd) === "pg_ctl"));
    // 설정 폴더를 다시 막지 못해도 등록하지 않는다.
    const t4 = serviceDeps({}, (c) => (isPs(c, "SetAccessRuleProtection") && !isLock(c) ? { code: 1 } : undefined));
    assert.equal(await serviceInstall(t4.deps), 1);
    assert.ok(t4.calls.some((c) => isLock(c)));
    assert.ok(!t4.calls.some((c) => base(c.cmd) === "pg_ctl"));
  });

  it("등록 지우기: 앱 → PostgreSQL 순으로 멈추고 지우며, 데이터는 둔다", async () => {
    const t = serviceDeps({ [PG_SERVICE]: "Running", [APP_SERVICE]: "Running" });
    fs.mkdirSync(t.L.service, { recursive: true });
    fs.writeFileSync(path.join(t.L.service, `${APP_SERVICE}.exe`), "exe");
    assert.equal(await serviceUninstall(t.deps), 0);
    const seq = t.calls.map(label).filter((s) => !s.startsWith("ps:state") && s !== "ps:elevated");
    // 앱 전용 방화벽 규칙은 마지막에 정리한다(없으면 그냥 넘어감).
    assert.deepEqual(seq, [`ps:stop ${APP_SERVICE}`, `${APP_SERVICE} uninstall`, `ps:stop ${PG_SERVICE}`, `pg_ctl unregister -N ${PG_SERVICE}`, "ps:firewall-remove"]);
    assert.ok(fs.existsSync(t.L.envFile));
    assert.ok(fs.existsSync(t.L.pgdata));
  });

  it("등록을 지우면 방화벽 규칙도 지운다", async () => {
    const t = serviceDeps({ [PG_SERVICE]: "Running", [APP_SERVICE]: "Running" }, (c) => (isPs(c, "Remove-NetFirewallRule") ? { stdout: "removed\r\n" } : undefined));
    fs.mkdirSync(t.L.service, { recursive: true });
    fs.writeFileSync(path.join(t.L.service, `${APP_SERVICE}.exe`), "exe");
    assert.equal(await serviceUninstall(t.deps), 0);
    assert.equal(t.calls.map(label).filter((s) => s.startsWith("ps:firewall")).join(), "ps:firewall-remove");
    assert.match(t.out.join("\n"), /지움: 방화벽 규칙 FoodBankPOS-HTTPS/);
  });

  it("설정 파일이 예전 설정이거나 포트를 바꿨어도, 지울 때 남은 방화벽 규칙을 이름으로 찾아 지운다", async () => {
    for (const extra of ["", "IDENTITY_MODE=serve\n", "HTTPS_PORT=8443\n"]) {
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

  it("등록을 지우면 열려 있던 앱 주소(Funnel)도 닫는다. 설정 파일을 못 읽어도 기본 포트로 본다", async () => {
    for (const [extra, port] of [["PUBLIC_PORT=3105\n", 3105], [null, 3001]] as const) {
      const t = serviceDeps({ [PG_SERVICE]: "Running", [APP_SERVICE]: "Running" });
      if (extra) fs.appendFileSync(t.L.envFile, extra);
      else fs.rmSync(t.L.envFile);
      const asked: number[] = [];
      assert.equal(await serviceUninstall({ ...t.deps, closeFunnel: async (p) => (asked.push(p), "off") }), 0);
      assert.deepEqual(asked, [port]);
      assert.match(t.out.join("\n"), /닫음: 다른 PC의 앱 주소/);
    }
    const t = serviceDeps({ [PG_SERVICE]: "Running", [APP_SERVICE]: "Running" });
    assert.equal(await serviceUninstall({ ...t.deps, closeFunnel: async () => ({ problem: "예시" }) }), 0);
    assert.match(t.out.join("\n"), /tailscale funnel status/);
  });
});

describe("pos update", () => {
  function updateDeps(opts: { installedAfter?: string; migrateCode?: number; healthy?: boolean; backupOk?: boolean; backupThrows?: boolean; appState?: string; directApp?: boolean; rollbackStopFails?: boolean; admin?: boolean; host?: string; oldHealthy?: boolean } = {}) {
    const g = fakeInstall(path.join(tmp, "Program Files", "FoodBankPOS"), ["pos", "node"]);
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
      // 켜지는지만 보는 실행: 표시만 남긴다.
      const probe = c.args.find((a) => a.startsWith("/PROBE="));
      if (probe) {
        fs.mkdirSync(g.updates, { recursive: true });
        fs.writeFileSync(probe.slice("/PROBE=".length), "ok");
        return { code: 1 };
      }
      // 설치 파일: 새 버전은 opts.installedAfter(기본 0.2.0)를, 이전 버전은 0.1.0을 깐다.
      if (base(c.cmd) === base(installerName("0.2.0"))) {
        assert.deepEqual(c.args, INSTALLER_ARGS);
        writeAppVersion(g, opts.installedAfter ?? "0.2.0");
        return;
      }
      if (base(c.cmd) === base(installerName("0.1.0"))) {
        writeAppVersion(g, "0.1.0");
        return;
      }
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
        assert.equal(c.cmd, g.node);
        assert.equal(c.args[0], g.cli);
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
      envFile: "C:\\ProgramData\\FoodBankPOS\\pos.env",
      restoreArgs: "-h 127.0.0.1 -p 5432 -U pos -d foodbank_pos",
      host: opts.host ?? "127.0.0.1",
      waitForHealth: async (_port, host) => {
        healthChecks++;
        healthHosts.push(host);
        if (opts.oldHealthy === false) return false;
        // 첫 확인(새 버전)만 opts.healthy를 따르고, 되돌린 뒤에는 정상.
        return healthChecks > 1 ? true : (opts.healthy ?? true);
      },
      // 서비스가 돌면 포트를 듣는다. directApp은 pos start로 직접 띄운 앱(서비스와 무관하게 듣는다).
      appListening: async () => opts.directApp === true || states[APP_SERVICE] === "Running",
      install: g,
      fetchInstaller: async (v, dir) => path.join(dir, installerName(v)),
    };
    return { deps, calls: fake.calls, out, errs, states, g, backups: () => backups, appAtBackup: () => appAtBackup, healthHosts };
  }

  /** 설치 파일 실행(그 버전). */
  const ranSetup = (c: Call, v: string) => base(c.cmd) === base(installerName(v)) && c.args.includes("/UPDATER=1");

  it("이미 최신이거나 --check면 아무것도 바꾸지 않는다", async () => {
    const t = updateDeps();
    assert.equal(await runUpdate({ yes: true }, { ...t.deps, latestVersion: async () => "0.1.0" }), 0);
    assert.equal(t.calls.length, 0);
    assert.equal(await runUpdate({ check: true }, t.deps), 0);
    assert.equal(t.calls.length, 0);
    assert.equal(t.backups(), 0);
  });

  it("설치 파일로 깐 곳이 아니면(개발 PC 등) 새 버전만 알려 주고 아무것도 바꾸지 않는다", async () => {
    const t = updateDeps();
    assert.equal(await runUpdate({ check: true }, { ...t.deps, install: null }), 0);
    assert.ok(t.out.some((l) => l.includes("0.1.0 → 0.2.0")));
    assert.equal(await runUpdate({ yes: true }, { ...t.deps, install: null }), 1);
    assert.match(t.errs.join("\n"), /설치 파일\(\.exe\)로 깐 메인 PC에서 써요/);
    assert.ok(!t.calls.some((c) => isLock(c) || isPs(c, "Stop-Service")));
    assert.equal(t.backups(), 0);
  });

  it("백업이 실패하면 설치 파일을 실행하지 않고 앱을 다시 켠다", async () => {
    const t = updateDeps({ backupOk: false });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.ok(!t.calls.some((c) => ranSetup(c, "0.2.0")));
    assert.equal(t.states[APP_SERVICE], "Running");
  });

  it("백업이 예외로 끝나도 설치 파일을 실행하지 않고 원래 돌던 앱을 다시 켠다", async () => {
    const t = updateDeps({ backupThrows: true });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.ok(!t.calls.some((c) => ranSetup(c, "0.2.0")));
    assert.equal(t.states[APP_SERVICE], "Running");
    assert.match(t.errs.join("\n"), /DB에 연결하지 못했어요/);
  });

  it("새 버전 응답은 설정 파일의 HOST로 확인한다", async () => {
    const t = updateDeps({ host: "::1", appState: "Running" });
    assert.equal(await runUpdate({ yes: true }, t.deps), 0, t.errs.join("\n"));
    assert.deepEqual(t.healthHosts, ["::1"]);
  });

  it("pos start로 직접 띄운 앱이 돌고 있으면 백업·설치 파일·마이그레이션을 시작하지 않는다", async () => {
    for (const appState of ["Missing", "Stopped", "Running"]) {
      const t = updateDeps({ directApp: true, appState });
      assert.equal(await runUpdate({ yes: true }, t.deps), 1);
      assert.equal(t.backups(), 0);
      assert.ok(!t.calls.some((c) => ranSetup(c, "0.2.0") || c.args[1] === "migrate"));
      assert.match(t.errs.join("\n"), /직접 띄운/);
      // 원래 돌던 서비스는 다시 켠다.
      if (appState === "Running") assert.equal(t.states[APP_SERVICE], "Running");
    }
  });

  it("되돌리다가 앱을 멈추지 못하면 버전을 바꾸지 않고 직접 할 일을 알려 준다", async () => {
    const t = updateDeps({ migrateCode: 1, rollbackStopFails: true });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.ok(!t.calls.some((c) => ranSetup(c, "0.1.0")));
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

  it("마이그레이션이 실패하면 이전 버전으로 되돌리고, 그래도 앱이 켜지지 않으면 백업으로 되살리는 방법을 알려 준다", async () => {
    const back = updateDeps({ migrateCode: 1 });
    assert.equal(await runUpdate({ yes: true }, back.deps), 1);
    assert.equal(back.states[APP_SERVICE], "Running");
    assert.doesNotMatch(back.errs.join("\n"), /decrypt-backup/);

    const t = updateDeps({ migrateCode: 1, oldHealthy: false });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.ok(t.calls.some((c) => ranSetup(c, "0.1.0")));
    assert.equal(t.states[APP_SERVICE], "Running");
    const guide = t.errs.join("\n");
    assert.match(guide, /pos decrypt-backup "E:\\backup\\foodbank-pos-update-20261217-1000\.posbak"/);
    assert.match(guide, /DROP SCHEMA public CASCADE; DROP SCHEMA IF EXISTS pos_before_restore CASCADE; CREATE SCHEMA public;/);
    assert.match(guide, /pg_restore\.exe" --single-transaction --exit-on-error --no-owner -h 127\.0\.0\.1 -p 5432 -U pos -d foodbank_pos/);
  });

  it("새 버전이 응답하지 않아도 되돌린다", async () => {
    const t = updateDeps({ healthy: false });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.ok(t.calls.some((c) => ranSetup(c, "0.1.0")));
  });

  it("설치 파일을 실행했는데 버전이 바뀌지 않았으면 마이그레이션 없이 이전 설치 파일로 되돌린다", async () => {
    const t = updateDeps({ installedAfter: "0.1.0" });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.ok(t.calls.some((c) => ranSetup(c, "0.1.0")));
    assert.ok(!t.calls.some((c) => c.args[1] === "migrate"));
    assert.equal(t.states[APP_SERVICE], "Running");
    assert.match(t.errs.join("\n"), /버전이 바뀌지 않았어요/);
  });

  it("관리자 권한이 아니면 백업도 하지 않는다", async () => {
    const t = updateDeps({ admin: false });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.equal(t.backups(), 0);
    assert.ok(!t.calls.some((c) => isPs(c, "Stop-Service")));
  });

  it("되살리기 안내: 풀어 낸 파일은 메인 PC 내 문서에, 다 쓰면 지우기", () => {
    const steps = restoreSteps("E:\\b\\x.posbak", "-h 127.0.0.1 -p 5432 -U pos -d foodbank_pos", "C:\\Program Files\\FoodBankPOS\\pgsql\\bin").join("\n");
    // PATH에는 pos만 있다. 적힌 그대로 붙여 넣어도 되게 PostgreSQL 도구는 전체 경로로 부른다.
    assert.match(steps, /& "C:\\Program Files\\FoodBankPOS\\pgsql\\bin\\psql\.exe" -v ON_ERROR_STOP=1 -h 127\.0\.0\.1/);
    assert.match(steps, /& "C:\\Program Files\\FoodBankPOS\\pgsql\\bin\\pg_restore\.exe" --single-transaction/);
    assert.match(steps, /\$env:USERPROFILE\\Documents\\foodbank-restore\.dump/);
    assert.ok(steps.indexOf("Stop-Service") < steps.indexOf("DROP SCHEMA"));
    assert.ok(steps.indexOf("DROP SCHEMA") < steps.indexOf("pg_restore"));
    assert.ok(steps.indexOf("pg_restore") < steps.indexOf("pos after-restore"));
    assert.ok(steps.indexOf("pos after-restore") < steps.indexOf("Start-Service"));
    assert.match(steps, /지우세요/);
  });

  it("터미널이 아닌데 --yes가 없으면 묻지 못하므로 멈춘다", async () => {
    const t = updateDeps();
    assert.equal(await runUpdate({}, t.deps), 2);
    assert.equal(t.backups(), 0);
  });
});

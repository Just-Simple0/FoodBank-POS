import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { AccountKind, ManagerPin } from "../src/manager.js";
import { LINK_FILE, writeAppLink } from "../src/ops/desktop-link.js";
import { Redactor, StatusFile, type StatusIo } from "../src/ops/installer-status.js";
import { runInstaller, type AppDb, type InstallerDeps } from "../src/ops/installer-steps.js";
import { finishOffice, LEFT_PIN, LEFT_SHARED, type OfficeDeps } from "../src/ops/office-setup.js";
import { childEnv, dataLayout, exeInstall, PS_UTF8, spawnRunner, type Runner } from "../src/ops/system.js";
import { KIT_FILE } from "../src/ops/staff-kit.js";
import { HOW_TO_SWITCH, LEFT_SWITCH, prepareMainPc, SAME_AS_MANAGER } from "../src/ops/main-pc.js";

/**
 * 설치 마법사의 도우미(pos installer). Windows 명령, Tailscale, DB는 모두 가짜로 바꾼다. 이름·주소·계정·PIN은 예시 값.
 */

const HOST = "main-pc.example.ts.net";
const URL_ = `https://${HOST}/`;
const MANAGER = "manager@example.com";
const OFFICE = "office@example.com";
const PIN = "482915";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-wizard-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** 상태 파일을 마법사처럼 읽는다. */
function readStatus(file: string): Record<string, string> {
  const text = fs.readFileSync(file, "utf8");
  assert.ok(text.startsWith("\ufeff"), "BOM");
  assert.ok(!/[^\r]\n/.test(text), "CRLF");
  return Object.fromEntries(
    text
      .slice(1)
      .split("\r\n")
      .filter(Boolean)
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
}

interface World {
  ac: number;
  acStuck: boolean;
  installed: boolean;
  installCode: number;
  state: string;
  login: string;
  /** 로그인 페이지에서 고를 계정. 빈 글자면 로그인하지 않는다. */
  picks: string;
  dns: boolean;
  https: boolean;
  certOk: boolean;
  expiry: string;
  busy: boolean;
  serviceFails: number;
  healthy: () => boolean;
  opens: boolean;
  manager: boolean;
}

function fakePc(init: Partial<World> = {}) {
  const w: World = { ac: 0, acStuck: false, installed: true, installCode: 0, state: "Running", login: OFFICE, picks: OFFICE, dns: true, https: true, certOk: true, expiry: "", busy: false, serviceFails: 0, healthy: () => true, opens: true, manager: true, ...init };
  const calls: string[] = [];
  const db: string[] = [];
  const secrets: string[] = [];
  let clock = Date.parse("2026-12-29T06:00:00Z");
  let page = "";
  let certDirs = 0;
  /** 화면을 읽을 때마다 부른다(그때그때 취소하거나 콘솔을 켠 것처럼 하려고). */
  let onSleep: (n: number) => void = () => undefined;
  let sleeps = 0;
  const root = path.join(tmp, "Program Files", "FoodBankPOS");
  const g = exeInstall(root);
  for (const f of [path.join(g.pgBin, "pg_ctl.exe"), g.node, g.cli, path.join(g.winswDir, "WinSW.exe")]) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, "fake");
  }
  const services = new Set<string>();

  const run: Runner = async (cmd, args, opts) => {
    assert.ok(!opts?.inherit, `창이 없으므로 출력을 물려주지 않는다: ${cmd}`);
    const ok = (stdout = "", code = 0, stderr = "") => ({ code, stdout, stderr });
    const name = cmd.split(/[\\/]/).pop()!.replace(/\.exe$/, "");
    if (cmd === "powershell.exe") {
      const s = args[args.length - 1]!.slice(PS_UTF8.length);
      const svc = opts?.env?.POS_SERVICE ?? "";
      if (s.includes("IsInRole")) return ok("True\r\n");
      if (s.includes("Install-Tailscale")) {
        calls.push("install");
        assert.equal(opts?.capture, true);
        if (w.installCode === 0) {
          w.installed = true;
          w.state = "NeedsLogin";
        }
        return ok("", w.installCode);
      }
      if (s.includes("Start-Service")) {
        calls.push(`start ${svc}`);
        if (w.serviceFails > 0) {
          w.serviceFails--;
          return ok("", 1);
        }
        return ok();
      }
      if (s.includes("Get-Service")) return ok(services.has(svc) ? "Stopped" : "Missing");
      return ok();
    }
    calls.push(`${name} ${args.join(" ")}`);
    if (name === "explorer") {
      page = args[0]!;
      if (w.picks && page.startsWith("https://login.tailscale.com/a/")) {
        w.state = "Running";
        w.login = w.picks;
      }
      return ok("", 1);
    }
    if (name === "powercfg") {
      if (args[0] === "/change" && !w.acStuck) w.ac = 0;
      return ok(args[0] === "/query" ? `AC: 0x${w.ac.toString(16).padStart(8, "0")}\nDC: 0x00000384\n` : "");
    }
    if (name === "initdb") {
      assert.equal(opts?.capture, true);
      const dir = args[args.indexOf("-D") + 1]!;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "postgresql.conf"), "");
      fs.writeFileSync(path.join(dir, "PG_VERSION"), "16\n");
      return ok("initdb 출력(예시)");
    }
    if (name === "pg_ctl" && args[0] === "register") services.add(args[args.indexOf("-N") + 1]!);
    if (name === "FoodBankPOS") services.add("FoodBankPOS");
    return ok();
  };

  const appDb = (url: string): AppDb => {
    secrets.push(url);
    return {
      migrate: async () => (db.push("migrate"), ["001"]),
      createManager: async (l, n) => db.push(`manager ${l} ${n}`),
      setFirstPin: async (l, pin) => {
        assert.equal(pin, PIN);
        db.push(`pin ${l}`);
        return "set";
      },
      registerShared: async (l) => (db.push(`shared ${l}`), "shared"),
      accountKind: async (l): Promise<AccountKind> => (l === MANAGER ? "manager" : "new"),
      hasManager: async () => w.manager,
      close: async () => void db.push("close"),
    };
  };

  const deps: InstallerDeps = {
    run,
    platform: "win32",
    env: { POS_DATA_DIR: path.join(tmp, "FoodBankPOS") },
    install: g,
    findTailscale: () => (w.installed ? "C:\\ts\\tailscale.exe" : null),
    exec: () => async (args) => {
      const r = (code: number, stdout = "", stderr = "") => ({ code, stdout, stderr });
      if (args[0] !== "status") calls.push(`ts ${args.join(" ")}`);
      if (w.busy) return r(1, "", "Tailscale already in use by EXAMPLE\\staff");
      if (args[0] === "switch" && args[1] === "--list") return r(0, `ID    Tailnet      Account\na1b2  example.com  ${w.login}*\nc3d4  example.org  old@example.org\n`);
      if (args[0] === "switch") {
        w.state = "Running";
        w.login = MANAGER;
        return r(0, "Success.");
      }
      if (args[0] === "login") {
        w.state = "NeedsLogin";
        w.login = "";
        // 진짜 명령처럼 로그인될 때까지 돌아오지 않는다.
        return new Promise(() => undefined);
      }
      if (args[0] === "cert") return w.certOk ? r(0) : r(1, "", "cert not ready");
      if (args[0] === "status") {
        const running = w.state === "Running";
        return r(
          0,
          JSON.stringify({
            BackendState: w.state,
            AuthURL: running ? "" : "https://login.tailscale.com/a/abc123",
            CurrentTailnet: { MagicDNSEnabled: w.dns },
            CertDomains: w.https ? [HOST] : null,
            User: { "7": { LoginName: w.login } },
            Self: { UserID: 7, TailscaleIPs: ["100.64.0.7"], DNSName: `${HOST}.`, ...(w.expiry ? { KeyExpiry: w.expiry } : {}) },
          }),
        );
      }
      return r(0);
    },
    tempDir: async () => {
      certDirs++;
      return { dir: tmp, remove: () => void certDirs-- };
    },
    sleep: async (ms) => {
      clock += ms;
      onSleep(++sleeps);
      await new Promise((r) => setImmediate(r));
    },
    now: () => new Date(clock),
    portInUse: async () => false,
    provision: async (url) => void secrets.push(url),
    openDb: appDb,
    waitForHealth: async () => w.healthy(),
    probe: async (u) => {
      assert.equal(u, URL_);
      return w.opens;
    },
    desktop: path.join(tmp, "Desktop"),
    pin: PIN,
  };
  const file = path.join(tmp, "wizard", "status.txt");
  const cancel = path.join(tmp, "wizard", "cancel");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const step = async (...args: string[]) => {
    const code = await runInstaller([args[0]!, "--status", file, "--cancel", cancel, ...args.slice(1)], deps);
    return { code, ...readStatus(file) } as Record<string, string> & { code: number };
  };
  const L = dataLayout(deps.env);
  return { w, deps, calls, db, secrets, step, file, cancel, L, page: () => page, certDirs: () => certDirs, onSleep: (fn: (n: number) => void) => void (onSleep = fn) };
}

const FINISH = ["finish", "--manager", "Manager@Example.com", "--name", "책임 예시"];

describe("상태 파일", () => {
  it("BOM·CRLF의 한 줄 키=값. 줄바꿈은 빈칸으로, 모르는 값은 빼고, 비밀값은 가린다", async () => {
    const red = new Redactor();
    red.add("s3cretBackup", PIN);
    const f = new StatusFile(path.join(tmp, "s.txt"), red.apply);
    f.set({ message: "첫 줄\r\n둘째=줄\u0000", login: undefined, error: `암호 s3cretBackup, ${PIN}, postgres://pos:abc@127.0.0.1:5432/pos`, "나쁜 키\nstate": "x" });
    assert.equal(await f.end("failed"), true);
    const s = readStatus(path.join(tmp, "s.txt"));
    assert.equal(s.message, "첫 줄 둘째=줄");
    assert.equal(s.state, "failed");
    assert.equal(s.error, "암호 ***, ***, postgres://***@127.0.0.1:5432/pos");
    assert.ok(!("login" in s));
    assert.deepEqual(fs.readdirSync(tmp), ["s.txt"]);
    assert.equal(red.apply("CREATE ROLE pos LOGIN PASSWORD 'abc' BACKUP_PASSWORD=zz"), "CREATE ROLE pos LOGIN PASSWORD '***' BACKUP_PASSWORD=***");
  });

  it("마법사가 읽는 중이라 이름을 못 바꾸면 잠깐 뒤 다시, 끝까지 안 되면 그 번은 건너뛴다. 마지막 상태는 더 오래 다시 한다", async () => {
    for (const code of ["EPERM", "EBUSY", "EACCES"]) {
      let busy = 3;
      const waits: number[] = [];
      const io: StatusIo = {
        write: (f, t) => fs.writeFileSync(f, t),
        rename: (a, b) => {
          if (busy-- > 0) throw Object.assign(new Error("busy"), { code });
          fs.renameSync(a, b);
        },
        remove: (f) => fs.rmSync(f, { force: true }),
        sleep: async (ms) => void waits.push(ms),
      };
      const file = path.join(tmp, `${code}.txt`);
      const f = new StatusFile(file, undefined, io);
      await f.start();
      assert.equal(readStatus(file).seq, "1");
      assert.equal(waits.length, 3);
      busy = 5;
      await f.start();
      assert.equal(readStatus(file).seq, "1", "건너뜀");
      busy = 100;
      assert.equal(await f.end("done"), true);
      assert.equal(readStatus(file).state, "done");
      assert.equal(readStatus(file).seq, "3");
    }
    // 폴더가 사라졌으면 던지지 않고 그만둔다.
    assert.equal(await new StatusFile(path.join(tmp, "없음", "s.txt")).end("done"), false);
  });

  it("오래 걸리는 일을 기다리는 동안에도 seq가 늘어난다", async () => {
    const t = fakePc({ installed: false });
    const run = t.deps.run;
    t.deps.run = async (cmd, args, o) => {
      if (args[args.length - 1]?.includes("Install-Tailscale")) {
        const before = Number(readStatus(t.file).seq);
        await new Promise((r) => setTimeout(r, 1300));
        const now = readStatus(t.file);
        assert.ok(Number(now.seq) >= before + 2, `${before} → ${now.seq}`);
        assert.equal(now.state, "running");
        assert.match(now.message!, /받아 설치하고/);
      }
      return run(cmd, args, o);
    };
    assert.equal((await t.step("ready", "--tailscale")).state, "done");
  });
});

describe("look·ready", () => {
  it("look은 아무것도 바꾸지 않고 사실만 알린다", async () => {
    const t = fakePc({ ac: 1800, login: MANAGER, expiry: "2027-06-20T00:00:00Z", https: false });
    const s = await t.step("look", "--manager", "Manager@example.com");
    assert.equal(s.code, 0);
    assert.deepEqual(
      { ...s, seq: undefined, message: undefined, code: undefined },
      { seq: undefined, message: undefined, code: undefined, state: "done", percent: "100", error: "", hint: "", sleep: "on", tailscale: "yes", signedIn: "yes", login: MANAGER, same: "yes", host: HOST, url: URL_, dns: "on", https: "off", expiry: "2027-06-20" },
    );
    assert.ok(t.calls.every((c) => c.startsWith("powercfg /query")), t.calls.join("\n"));
  });

  it("Tailscale이 없거나, 로그인 전이거나, 다른 Windows 계정이 쓰는 중", async () => {
    let s = await fakePc({ installed: false }).step("look");
    assert.equal(s.tailscale, "no");
    assert.equal(s.signedIn, "no");
    s = await fakePc({ state: "NeedsLogin" }).step("look");
    assert.equal(s.signedIn, "no");
    assert.ok(!("login" in s) && !("dns" in s) && !("same" in s));
    s = await fakePc({ busy: true }).step("look");
    assert.equal(s.signedIn, "other");
  });

  it("ready는 시킨 것만 하고, 일부가 안 돼도 done에 까닭을 남긴다", async () => {
    const a = fakePc({ ac: 1800, installed: false });
    let s = await a.step("ready");
    assert.ok(!a.calls.some((c) => c === "install" || c.includes("/change")));
    assert.equal(s.sleep, "on");

    s = await a.step("ready", "--sleep", "--tailscale");
    assert.equal(s.state, "done");
    assert.equal(s.sleep, "off");
    assert.equal(s.tailscale, "yes");
    assert.ok(!("sleepProblem" in s) && !("tailscaleProblem" in s));

    const b = fakePc({ ac: 1800, acStuck: true, installed: false, installCode: 11 });
    s = await b.step("ready", "--sleep", "--tailscale");
    assert.equal(s.state, "done");
    assert.match(s.sleepProblem!, /절전을 끄지 못했어요/);
    assert.match(s.tailscaleProblem!, /인터넷/);
    assert.equal(s.tailscale, "no");
  });
});

describe("signin", () => {
  it("로그인 페이지를 열고 기다렸다가 Run unattended를 켠다", async () => {
    const t = fakePc({ state: "NeedsLogin" });
    const s = await t.step("signin", "--manager", MANAGER);
    assert.equal(s.state, "done");
    assert.equal(s.login, OFFICE);
    assert.equal(s.same, "no");
    assert.ok(!("waiting" in s) && !("authUrl" in s) && !("unattendedProblem" in s));
    assert.deepEqual(t.calls, ["ts up --unattended --timeout=10m", "explorer https://login.tailscale.com/a/abc123", "ts set --unattended=true"]);
  });

  it("기다리는 동안 waiting과 authUrl을 알린다. 취소하면 1초 안에 stopped", async () => {
    const t = fakePc({ state: "NeedsLogin", picks: "" });
    // 실제 시간으로 기다리게 해서 취소를 본다.
    t.deps.sleep = () => new Promise((r) => setTimeout(r, 60_000).unref());
    const done = t.step("signin");
    await new Promise((r) => setTimeout(r, 900));
    const mid = readStatus(t.file);
    assert.equal(mid.waiting, "browser");
    assert.equal(mid.authUrl, "https://login.tailscale.com/a/abc123");
    fs.writeFileSync(t.cancel, "");
    const at = Date.now();
    const s = await done;
    assert.ok(Date.now() - at < 1000);
    assert.equal(s.state, "stopped");
    assert.equal(s.code, 0);
    assert.ok(!("waiting" in s));
    assert.ok(!t.calls.includes("ts set --unattended=true"));
  });

  it("이미 로그인돼 있으면 페이지를 열지 않는다. 10분이 지나면 failed", async () => {
    const a = fakePc();
    assert.equal((await a.step("signin")).state, "done");
    assert.deepEqual(a.calls, ["ts set --unattended=true"]);
    const b = fakePc({ state: "NeedsLogin", picks: "" });
    b.deps.exec = ((exec) => () => async (args: string[], ms: number) => (args[0] === "up" ? new Promise<never>(() => undefined) : exec("")(args, ms)))(b.deps.exec);
    const t0 = b.deps.now().getTime();
    const s = await b.step("signin");
    assert.equal(s.state, "failed");
    assert.equal(s.code, 1);
    assert.match(s.error!, /로그인이 끝나지 않았어요/);
    assert.ok(b.deps.now().getTime() - t0 >= 10 * 60_000);
  });

  it("다른 Windows 계정이 쓰는 중이면 까닭을 알리고 failed", async () => {
    const s = await fakePc({ busy: true }).step("signin");
    assert.equal(s.state, "failed");
    assert.equal(s.signedIn, "other");
    assert.match(s.hint!, /Run unattended/);
  });

  it("--switch: 새 프로필로 로그인해 계정이 바뀔 때까지 기다린다", async () => {
    const t = fakePc({ login: MANAGER });
    const s = await t.step("signin", "--switch", "--manager", MANAGER);
    assert.equal(s.state, "done");
    assert.equal(s.login, OFFICE);
    assert.equal(s.same, "no");
    assert.ok(t.calls.includes("ts login --unattended --timeout=10m"));
    assert.ok(!t.calls.some((c) => c === "ts switch a1b2"));
  });

  it("--switch를 취소하거나 시간이 지나면 쓰던 계정으로 되돌린다", async () => {
    const a = fakePc({ login: MANAGER, picks: "" });
    a.onSleep((n) => {
      if (n === 3) fs.writeFileSync(a.cancel, "");
    });
    a.deps.sleep = ((sleep) => async (ms: number) => {
      await sleep(ms);
      await new Promise((r) => setTimeout(r, 100));
    })(a.deps.sleep);
    let s = await a.step("signin", "--switch", "--manager", MANAGER);
    assert.equal(s.state, "stopped");
    assert.equal(a.calls.at(-1), "ts switch a1b2");
    assert.equal(s.login, MANAGER);
    assert.equal(s.signedIn, "yes");

    const b = fakePc({ login: MANAGER, picks: "" });
    fs.rmSync(b.cancel, { force: true });
    s = await b.step("signin", "--switch");
    assert.equal(s.state, "failed");
    assert.match(s.hint!, /되돌려 뒀어요/);
    assert.equal(b.calls.at(-1), "ts switch a1b2");
  });

  it("--switch에서 같은 계정으로 또 로그인하면 다른 계정을 고르라고 한다", async () => {
    const t = fakePc({ login: MANAGER, picks: MANAGER });
    const exec = t.deps.exec;
    // 로그인되면 명령이 끝난다.
    t.deps.exec = () => async (args, ms) => {
      if (args[0] !== "login") return exec("")(args, ms);
      void exec("")(args, ms);
      while (t.w.state !== "Running") await new Promise((r) => setImmediate(r));
      return { code: 0, stdout: "", stderr: "" };
    };
    const s = await t.step("signin", "--switch");
    assert.equal(s.state, "failed");
    assert.match(s.error!, /같은 계정/);
    assert.ok(!t.calls.includes("ts switch a1b2"));
  });
});

describe("console", () => {
  it("셋이 다 될 때까지 다시 보고, https가 켜지면 인증서를 받아 본다", async () => {
    const t = fakePc({ dns: false, https: false, expiry: "2027-06-20T00:00:00Z" });
    const seen: string[] = [];
    t.onSleep((n) => {
      if (n === 2) t.w.dns = true;
      if (n === 4) t.w.https = true;
      if (n === 8) t.w.expiry = "";
      seen.push(t.calls.filter((c) => c.startsWith("ts cert")).length ? "cert" : "-");
    });
    const s = await t.step("console");
    assert.equal(s.state, "done");
    assert.deepEqual([s.dns, s.https, s.expiry, s.cert], ["on", "on", "off", "yes"]);
    assert.equal(t.calls.filter((c) => c.startsWith("ts cert")).length, 1);
    assert.deepEqual(seen.slice(0, 4), ["-", "-", "-", "-"]);
    assert.equal(t.certDirs(), 0);
  });

  it("인증서만 계속 안 되면 몇 번 뒤 까닭과 함께 끝낸다. 마법사가 사라지면 그만둔다", async () => {
    const t = fakePc({ certOk: false });
    const s = await t.step("console");
    assert.equal(s.state, "done");
    assert.equal(s.cert, "no");
    assert.match(s.certProblem!, /인증서를 받지 못했어요/);
    assert.equal(t.calls.filter((c) => c.startsWith("ts cert")).length, 5);

    const b = fakePc({ https: false });
    b.deps.sleep = () => new Promise((r) => setTimeout(r, 50));
    const code = runInstaller(["console", "--status", b.file], b.deps);
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(path.dirname(b.file), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    assert.equal(await code, 0);
    assert.ok(!fs.existsSync(path.dirname(b.file)));
  });
});

describe("finish", () => {
  it("DB·책임자·PIN·공용 계정 → 서비스 → 바탕화면 → 주소. 비밀값은 상태 파일과 기록에 없다", async () => {
    const t = fakePc();
    const texts: string[] = [];
    t.deps.statusIo = { write: (f, s) => (texts.push(s), fs.writeFileSync(f, s)), rename: fs.renameSync, remove: (f) => fs.rmSync(f, { force: true }), sleep: async () => undefined };
    const s = await t.step(...FINISH, "--backup-dir", path.join(tmp, "외장 백업"), "--test-install");
    assert.equal(s.state, "done", s.error);
    assert.deepEqual([s.shared, s.service, s.open, s.url, s.password, s.percent], ["yes", "yes", "yes", URL_, "yes", "100"]);
    assert.ok(!("left" in s), s.left);
    assert.deepEqual(t.db, ["migrate", `manager ${MANAGER} 책임 예시`, `pin ${MANAGER}`, `shared ${OFFICE}`, "close"]);
    assert.equal(s.kit, path.join(t.deps.desktop, KIT_FILE));
    assert.match(fs.readFileSync(s.kit!, "utf8"), /main-pc\.example\.ts\.net/);
    assert.match(fs.readFileSync(path.join(t.deps.desktop, LINK_FILE), "utf8"), /^\[InternetShortcut\]\r\nURL=https:\/\/main-pc\.example\.ts\.net\/\r\n/);

    const env = parseEnv(fs.readFileSync(t.L.envFile, "utf8"));
    assert.equal(env.POS_TEST_INSTALL, "1");
    const logs = fs.readdirSync(t.L.logs).filter((f) => f.startsWith("installer-"));
    assert.equal(logs.length, 1);
    const log = fs.readFileSync(path.join(t.L.logs, logs[0]!), "utf8");
    assert.match(log, /설치 준비가 끝났어요/);
    assert.match(log, /initdb 출력\(예시\)/);
    const superPw = new URL(t.secrets[0]!).password;
    const appPw = new URL(env.DATABASE_URL!).password;
    for (const secret of [env.BACKUP_PASSWORD!, superPw, appPw, PIN]) {
      assert.ok(secret.length >= 6);
      assert.ok(!log.includes(secret));
      assert.ok(!texts.join("").includes(secret));
    }
  });

  it("취소 파일이 있어도 멈추지 않는다", async () => {
    const t = fakePc();
    fs.writeFileSync(t.cancel, "");
    assert.equal((await t.step(...FINISH)).state, "done");
  });

  it("이 PC가 책임자 계정이면 same, 로그인 전이면 none. 못 한 것은 left로", async () => {
    const a = fakePc({ login: MANAGER, https: false, expiry: "2027-06-20T00:00:00Z", ac: 1800 });
    let s = await a.step(...FINISH);
    assert.equal(s.state, "done");
    assert.equal(s.shared, "same");
    assert.equal(s.open, "no");
    assert.ok(!a.db.some((x) => x.startsWith("shared")));
    const left = s.left!.split(" | ");
    assert.equal(left.length, 4);
    assert.match(left.join("\n"), /절전 끄기[\s\S]*사무실 공용 계정으로 바꾸기[\s\S]*HTTPS 인증서 켜기[\s\S]*만료 끄기/);

    fs.rmSync(a.L.dir, { recursive: true });
    const b = fakePc({ installed: false });
    s = await b.step(...FINISH);
    assert.equal(s.state, "done");
    assert.equal(s.shared, "none");
    assert.ok(!("url" in s) && !("kit" in s));
    assert.match(s.left!, /Tailscale 설치와 로그인/);
  });

  it("주소가 3분 안에 답하지 않거나 공용 계정을 못 정한 것은 실패가 아니라 남은 일이다", async () => {
    const t = fakePc({ opens: false });
    const open = t.deps.openDb;
    t.deps.openDb = (u) => ({ ...open(u), registerShared: async () => Promise.reject(new Error(`끊김 ${u}`)) });
    const t0 = t.deps.now().getTime();
    const s = await t.step(...FINISH);
    assert.equal(s.state, "done");
    assert.equal(s.shared, "failed");
    assert.equal(s.open, "no");
    assert.match(s.left!, /공용 계정으로 정하기.* \| .*아직 답하지 않아요/);
    const spent = t.deps.now().getTime() - t0;
    assert.ok(spent >= 180_000 && spent < 200_000, String(spent));
  });

  it("서비스 등록만 실패하면 failed지만 password=yes, 다시 할 명령은 pos service install", async () => {
    const t = fakePc({ healthy: () => false });
    const s = await t.step(...FINISH);
    assert.equal(s.state, "failed");
    assert.deepEqual([s.password, s.service, s.again, s.shared, s.retry], ["yes", "no", "pos service install", "yes", "no"]);
    assert.match(s.error!, /앱이 응답하지 않아요/);
    // 같은 마법사에서 다시 눌러도 설정을 덮어쓰지 않는다.
    const env = fs.readFileSync(t.L.envFile, "utf8");
    const again = await t.step(...FINISH);
    assert.equal(again.state, "failed");
    assert.equal(again.password, "yes");
    assert.equal(again.again, "pos service install");
    assert.equal(fs.readFileSync(t.L.envFile, "utf8"), env);
  });

  it("DB 준비에서 실패하면 만들다 만 것의 이름만 바꿔 두어 바로 다시 할 수 있다. 못 바꾸면 폴더 이름을 바꾸라고 한다", async () => {
    const t = fakePc();
    const open = t.deps.openDb;
    t.deps.openDb = (u) => ({ ...open(u), migrate: async () => Promise.reject(new Error(`접속 실패 ${u}`)) });
    let s = await t.step(...FINISH, "--test-install");
    assert.equal(s.state, "failed");
    assert.match(s.error!, /DB를 준비하지 못했어요: 접속 실패 postgres:\/\/\*\*\*@127/);
    assert.deepEqual([s.password, s.again, s.retry], ["no", "pos setup --service --test-install", "yes"]);
    assert.ok(!fs.existsSync(t.L.envFile) && !fs.existsSync(t.L.pgdata));
    assert.equal(fs.readdirSync(t.L.dir).filter((f) => f.includes(".failed-")).length, 2);
    t.deps.openDb = open;
    assert.equal((await t.step(...FINISH)).state, "done");

    const stuck = fakePc();
    stuck.deps.env = { POS_DATA_DIR: path.join(tmp, "stuck") };
    const S = dataLayout(stuck.deps.env);
    stuck.deps.openDb = (u) => {
      // 옮길 자리에 이미 무엇이 있어 이름을 못 바꾸는 것으로, PostgreSQL이 폴더를 쥐고 있는 것을 흉내 낸다.
      const to = `${S.pgdata}.failed-${stuck.deps.now().toISOString().replace(/[:.]/g, "-")}`;
      fs.mkdirSync(to);
      fs.writeFileSync(path.join(to, "x"), "");
      return { ...open(u), migrate: async () => Promise.reject(new Error("접속 실패")) };
    };
    s = await stuck.step(...FINISH);
    assert.equal(s.retry, "no");
    assert.ok(s.hint!.includes(S.dir) && s.hint!.includes("FoodBankPOS-old"));
    assert.ok(fs.existsSync(S.envFile) && fs.existsSync(S.pgdata), "짝은 함께 남는다");

    const b = fakePc();
    b.deps.env = { POS_DATA_DIR: path.join(tmp, "B") };
    b.deps.portInUse = async (p) => p === 5432;
    s = await b.step(...FINISH);
    assert.equal(s.state, "failed");
    assert.match(s.error!, /5432번 포트를 이미/);
    assert.equal(s.retry, "yes");
    assert.ok(!fs.existsSync(path.join(tmp, "B")), "권한을 막기 전에는 폴더도 기록도 만들지 않는다");
    b.deps.portInUse = async () => false;
    assert.equal((await b.step(...FINISH)).state, "done");
  });

  it("쓰던 데이터가 있으면 이름을 바꾸라고 하지 않고 멈춘 까닭만 알린다", async () => {
    const t = fakePc();
    fs.mkdirSync(t.L.pgdata, { recursive: true });
    fs.writeFileSync(path.join(t.L.pgdata, "PG_VERSION"), "16\n");
    const s = await t.step(...FINISH);
    assert.equal(s.state, "failed");
    assert.match(s.error!, /데이터 폴더가 이미 있어요/);
    assert.match(s.hint!, /덮어쓰지 않으려고/);
    assert.ok(!s.hint!.includes("만들다 만"));
    assert.deepEqual(fs.readdirSync(t.L.dir), ["pgdata"], "쓰던 데이터는 건드리지 않는다");
  });

  it("너무 쉬운 PIN은 아무것도 만들기 전에 멈춘다", async () => {
    const t = fakePc();
    t.deps.pin = "123456";
    const s = await t.step(...FINISH);
    assert.equal(s.state, "failed");
    assert.match(s.error!, /이어지는 숫자/);
    assert.ok(!fs.existsSync(t.L.dir));
  });

  it("다른 사람이 만든 같은 이름의 바로가기는 덮어쓰지 않는다", async () => {
    const t = fakePc();
    fs.mkdirSync(t.deps.desktop);
    const file = path.join(t.deps.desktop, LINK_FILE);
    fs.writeFileSync(file, "[InternetShortcut]\r\nURL=https://example.com/\r\n");
    const s = await t.step(...FINISH);
    assert.equal(s.state, "done");
    assert.match(s.left!, /덮어쓰지 않았어요/);
    assert.match(fs.readFileSync(file, "utf8"), /example\.com\/\r\n$/);
    fs.rmSync(file);
    writeAppLink(t.deps.desktop, URL_);
    writeAppLink(t.deps.desktop, "https://other-pc.example.ts.net/");
    assert.match(fs.readFileSync(file, "utf8"), /other-pc/);
    // 사무실 PC 준비 파일이 만든 모양도 우리 것이다.
    fs.writeFileSync(file, `[InternetShortcut]\r\nURL=${URL_}\r\n`);
    writeAppLink(t.deps.desktop, "https://other-pc.example.ts.net/");
    assert.throws(() => writeAppLink(t.deps.desktop, "https://example.com/"), /올바르지 않아요/);
  });
});

describe("repair", () => {
  async function installed(init: Partial<World> = {}) {
    const t = fakePc();
    assert.equal((await t.step(...FINISH)).state, "done");
    t.db.length = t.calls.length = 0;
    Object.assign(t.w, init);
    return t;
  }

  it("서비스를 등록하고 계정은 바꾸지 않는다", async () => {
    const t = await installed();
    const s = await t.step("repair");
    assert.equal(s.state, "done", s.error);
    assert.deepEqual([s.service, s.open, s.shared, s.password], ["yes", "yes", "no", "yes"]);
    assert.deepEqual(t.db, ["close", "close"]);
    assert.match(s.left!, /공용 계정으로 정하기/);
    assert.doesNotMatch(s.left!, /첫 책임자/);
    t.w.manager = false;
    assert.match((await t.step("repair")).left!, /첫 책임자 만들기/);
  });

  it("앱이 안 켜지면 구조를 맞추고 한 번 더. 그래도 안 되면 failed", async () => {
    let n = 0;
    const t = await installed({ healthy: () => ++n > 1 });
    let s = await t.step("repair");
    assert.equal(s.state, "done", s.error);
    assert.equal(t.db[0], "migrate");
    t.w.healthy = () => false;
    s = await t.step("repair");
    assert.equal(s.state, "failed");
    assert.equal(s.again, "pos service install");
  });

  it("설정 파일을 읽지 못하면 failed", async () => {
    const s = await fakePc().step("repair");
    assert.equal(s.state, "failed");
    assert.match(s.error!, /설정 파일을 읽지 못했어요/);
  });
});

describe("부르는 방식", () => {
  it("모르는 단계나 옵션이어도 상태 파일에 failed를 남긴다. 예상 못 한 오류도 가려서 남긴다", async () => {
    const t = fakePc();
    for (const args of [["없는단계"], ["look", "--nope"], ["look", "ready"]]) {
      const s = await t.step(...args);
      assert.equal(s.code, 2);
      assert.equal(s.state, "failed");
    }
    t.deps.findTailscale = () => {
      throw new Error(`펑 ${PIN}`);
    };
    const s = await t.step("look");
    assert.equal(s.state, "failed");
    assert.equal(s.error, "예상하지 못한 오류가 났어요: 펑 ***");
  });

  it("pos installer는 창 없이 상태 파일로만 말하고, PIN은 자식에게 물려주지 않는다", () => {
    assert.ok(!Object.keys(childEnv({ POS_SETUP_PIN: PIN, Pos_Setup_Pin: PIN, OK: "1" })).some((k) => /pin/i.test(k)));
    const file = path.join(tmp, "s.txt");
    // Windows가 아닌 PC(또는 설치 파일로 깔지 않은 곳)에서는 설정 전에 멈춘다.
    const r = spawnSync(process.execPath, ["--import", "tsx", path.join("src", "cli.ts"), "installer", "finish", "--status", file, "--manager", MANAGER, "--name", ""], {
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, POS_SETUP_PIN: PIN, POS_DATA_DIR: path.join(tmp, "data") },
    });
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.stdout, "");
    const s = readStatus(file);
    assert.equal(s.state, "failed");
    assert.equal(s.password, "no");
    assert.ok(!fs.existsSync(path.join(tmp, "data")));
    const help = spawnSync(process.execPath, ["--import", "tsx", path.join("src", "cli.ts"), "help"], { encoding: "utf8", timeout: 60_000 });
    assert.doesNotMatch(help.stdout, /installer/);
  });

  it("capture: 남긴 프로그램이 출력을 쥐고 있어도 명령이 끝나면 돌아온다", async () => {
    const child = "const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { stdio: ['ignore', 'inherit', 'inherit'], detached: true }); c.unref(); console.log(c.pid);";
    const at = Date.now();
    const r = await spawnRunner(process.execPath, ["-e", child], { capture: true });
    assert.ok(Date.now() - at < 6000);
    assert.equal(r.code, 0);
    process.kill(Number(r.stdout.trim()));
  });
});

describe("창에서 하는 마무리(pos prepare)", () => {
  function office(init: { kind?: AccountKind; managers?: ManagerPin[]; answers?: string[]; pins?: string[] } = {}) {
    const answers = [...(init.answers ?? [])];
    const pins = [...(init.pins ?? [])];
    const did: string[] = [];
    const out: string[] = [];
    const deps: OfficeDeps = {
      log: (m) => out.push(m),
      ask: async (q) => (out.push(q), answers.shift() ?? ""),
      askHidden: async (q) => (out.push(q), pins.shift() ?? ""),
      accountKind: async () => init.kind ?? "new",
      registerShared: async (l) => (did.push(`shared ${l}`), "shared"),
      managers: async () => init.managers ?? [{ login: MANAGER, name: "책임 예시", hasPin: false }],
      setPin: async (l, p) => (did.push(`pin ${l} ${p}`), "set"),
    };
    return { deps, did, out };
  }

  it("묻고 나서 공용 계정을 등록하고, PIN은 두 번 같게 넣어야 정한다", async () => {
    const t = office({ answers: ["y", "y"], pins: ["111111", PIN, "482916", PIN, PIN] });
    assert.deepEqual(await finishOffice(t.deps, "Office@Example.com"), []);
    assert.deepEqual(t.did, [`shared ${OFFICE}`, `pin ${MANAGER} ${PIN}`]);
    assert.ok(!t.out.join("\n").includes(PIN));
  });

  it("y가 아니면 바꾸지 않고 남은 일로", async () => {
    const t = office();
    assert.deepEqual(await finishOffice(t.deps, OFFICE), [LEFT_SHARED, LEFT_PIN]);
    assert.deepEqual(t.did, []);
  });

  it("이미 공용이고 PIN이 있는 책임자가 있으면 묻지 않는다. 책임자 계정이면 경고한다", async () => {
    const managers = [{ login: MANAGER, name: "", hasPin: false }, { login: "b@example.com", name: "", hasPin: true }];
    const a = office({ kind: "shared", managers });
    assert.deepEqual(await finishOffice(a.deps, OFFICE), []);
    assert.ok(!a.out.some((l) => /y를/.test(l)));
    const b = office({ kind: "manager", managers });
    assert.deepEqual(await finishOffice(b.deps, MANAGER), [LEFT_SWITCH]);
    assert.ok(b.out.join("\n").includes(SAME_AS_MANAGER));
    for (const kind of ["disabled", "bad"] as const) {
      const c = office({ kind, managers });
      assert.equal((await finishOffice(c.deps, OFFICE)).length, 1);
      assert.deepEqual(c.did, []);
    }
  });

  it("책임자가 여럿이면 번호로 고른다. 로그인 전이면 공용 계정은 묻지 않는다", async () => {
    const managers = [{ login: MANAGER, name: "가", hasPin: false }, { login: "b@example.com", name: "나", hasPin: false }];
    const t = office({ managers, answers: ["y", "2"], pins: [PIN, PIN] });
    assert.deepEqual(await finishOffice(t.deps, ""), []);
    assert.deepEqual(t.did, [`pin b@example.com ${PIN}`]);
    const u = office({ managers, answers: ["y", "3"] });
    assert.deepEqual(await finishOffice(u.deps, ""), [LEFT_PIN]);
  });

  it("창의 로그인 단계도 이 PC의 계정이 --manager와 같으면 경고한다", async () => {
    const t = fakePc({ login: MANAGER });
    const out: string[] = [];
    const deps = { run: t.deps.run, log: (m: string) => void out.push(m), ask: async () => "n", findTailscale: t.deps.findTailscale, exec: t.deps.exec, sleep: t.deps.sleep, tempDir: t.deps.tempDir };
    assert.deepEqual(await prepareMainPc(deps, { manager: "Manager@example.com" }), [LEFT_SWITCH]);
    assert.ok(out.join("\n").includes(SAME_AS_MANAGER) && out.join("\n").includes(HOW_TO_SWITCH));
    assert.deepEqual(await prepareMainPc(deps, { manager: "other@example.com" }), []);
    assert.deepEqual(await prepareMainPc(deps), []);
  });
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { afterEach, beforeEach, describe, it } from "node:test";
import { LINK_FILE } from "../src/ops/desktop-link.js";
import { runInTurn, takeSetupTurn, TURN_FILE } from "../src/ops/setup-turn.js";
import { Redactor, StatusFile, type StatusIo } from "../src/ops/installer-status.js";
import { runInstaller, type AppDb, type InstallerDeps } from "../src/ops/installer-steps.js";
import { childEnv, dataLayout, exeInstall, PS_UTF8, spawnRunner, type Runner } from "../src/ops/system.js";

/**
 * 설치 마법사의 도우미(pos installer). Windows 명령, Tailscale, DB는 모두 가짜로 바꾼다. 이름·주소·계정·PIN은 예시 값.
 */

const HOST = "main-pc.example.ts.net";
const PUBLIC_URL = `https://${HOST}/`;
const LOCAL_URL = "http://127.0.0.1:3000/";
const LOGIN = "office@example.com";
const CONSENT = "https://login.tailscale.com/f/funnel?node=nEXAMPLE";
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
  /** 로그인 페이지에서 로그인하는지. */
  signs: boolean;
  dns: boolean;
  https: boolean;
  /** 관리 콘솔에서 Funnel을 허용했는지. */
  funnel: boolean;
  expiry: string;
  busy: boolean;
  serviceFails: number;
  healthy: () => boolean;
  /** 다른 PC의 주소가 답하는지. */
  answers: boolean;
  managers: { hasPin: boolean; locked: boolean }[];
  migrateFails: boolean;
  /** 책임자를 읽다 실패하는 횟수. */
  managerFails: number;
  newer: string | null;
  backup: { file: string } | { problem: string } | "none";
  /** 데이터 폴더를 관리자가 아닌 계정이 만들어 둠. */
  foreign: boolean;
}

function fakePc(init: Partial<World> = {}) {
  const w: World = { ac: 0, acStuck: false, installed: true, installCode: 0, state: "Running", login: LOGIN, signs: true, dns: true, https: true, funnel: true, expiry: "", busy: false, serviceFails: 0, healthy: () => true, answers: true, managers: [{ hasPin: true, locked: false }], migrateFails: false, managerFails: 0, newer: null, backup: "none", foreign: false, ...init };
  const calls: string[] = [];
  const db: string[] = [];
  const secrets: string[] = [];
  let clock = Date.parse("2026-12-29T06:00:00Z");
  let page = "";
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
      if (s.includes("'foreign'")) return ok(w.foreign ? "foreign\r\n" : "ok\r\n");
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
      if (w.signs && page.startsWith("https://login.tailscale.com/a/")) w.state = "Running";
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
      migrate: async () => {
        if (w.migrateFails) throw new Error("구조 변경 실패(예시)");
        db.push("migrate");
        return ["001"];
      },
      newer: async () => w.newer,
      backupBeforeMigrate: async (env) => {
        assert.ok(env.BACKUP_DIR && env.BACKUP_PASSWORD);
        db.push("backup");
        return w.backup;
      },
      createManager: async (name, pin) => {
        assert.ok(pin === PIN || pin === null);
        return db.push(`manager ${name} ${pin ? "PIN 있음" : "PIN 없음"}`);
      },
      managers: async () => {
        if (w.managerFails > 0 && w.managerFails--) throw new Error("연결이 끊김(예시)");
        return w.managers;
      },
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
      // 허용 전에는 링크만 낸다. 허용한 PC에서 부르면 정말 열리므로, 도우미는 부르지 않아야 한다.
      if (args[0] === "funnel") {
        assert.equal(w.funnel, false, "허용한 뒤에 켜는 것은 앱이 한다");
        assert.deepEqual(args, ["funnel", "--bg", "--https=443", "http://127.0.0.1:3001"]);
        return r(1, `To enable, visit:\n\n         ${CONSENT}\n`);
      }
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
            Self: { UserID: 7, CapMap: { ...(w.https ? { https: null } : {}), ...(w.funnel ? { funnel: null } : {}) }, TailscaleIPs: ["100.64.0.7"], DNSName: `${HOST}.`, ...(w.expiry ? { KeyExpiry: w.expiry } : {}) },
          }),
        );
      }
      return r(0);
    },
    sleep: async (ms) => {
      clock += ms;
      onSleep(++sleeps);
      await new Promise((r) => setImmediate(r));
    },
    now: () => new Date(clock),
    portInUse: async () => false,
    provision: async (url) => void secrets.push(url),
    takeTurn: () => takeSetupTurn(path.join(root, TURN_FILE)),
    openDb: appDb,
    waitForHealth: async () => w.healthy(),
    answers: async (u) => {
      assert.equal(u, PUBLIC_URL);
      calls.push("answers");
      return w.answers;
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
  return { w, deps, calls, db, secrets, step, file, cancel, L, page: () => page, onSleep: (fn: (n: number) => void) => void (onSleep = fn) };
}

const FINISH = ["finish", "--name", "책임 예시"];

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
    const t = fakePc({ ac: 1800, expiry: "2027-06-20T00:00:00Z", https: false });
    const s = await t.step("look");
    assert.equal(s.code, 0);
    assert.deepEqual(
      { ...s, seq: undefined, message: undefined, code: undefined },
      { seq: undefined, message: undefined, code: undefined, state: "done", percent: "100", error: "", hint: "", sleep: "on", tailscale: "yes", signedIn: "yes", login: LOGIN, host: HOST, dns: "on", https: "off", funnel: "off", expiry: "2027-06-20", publicDefault: "off" },
    );
    assert.ok(t.calls.every((c) => c.startsWith("powercfg /query")), t.calls.join("\n"));
  });

  it("Tailscale이 없거나, 로그인 전이거나, 다른 Windows 계정이 쓰는 중", async () => {
    let s = await fakePc({ installed: false }).step("look");
    assert.equal(s.tailscale, "no");
    assert.equal(s.signedIn, "no");
    s = await fakePc({ state: "NeedsLogin" }).step("look");
    assert.equal(s.signedIn, "no");
    assert.ok(!("login" in s) && !("dns" in s) && !("funnel" in s));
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
    const s = await t.step("signin");
    assert.equal(s.state, "done");
    assert.equal(s.login, LOGIN);
    assert.ok(!("waiting" in s) && !("authUrl" in s) && !("unattendedProblem" in s));
    assert.deepEqual(t.calls, ["ts up --unattended --timeout=10m", "explorer https://login.tailscale.com/a/abc123", "ts set --unattended=true"]);
  });

  it("기다리는 동안 waiting과 authUrl을 알린다. 취소하면 1초 안에 stopped", async () => {
    const t = fakePc({ state: "NeedsLogin", signs: false });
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
    const b = fakePc({ state: "NeedsLogin", signs: false });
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
});

describe("console", () => {
  it("다 될 때까지 다시 본다. 다른 PC에서 쓰지 않기로 했으면 Funnel은 묻지도 부르지도 않는다", async () => {
    const t = fakePc({ dns: false, https: false, funnel: false, expiry: "2027-06-20T00:00:00Z" });
    t.onSleep((n) => {
      if (n === 2) t.w.dns = true;
      if (n === 4) t.w.https = true;
      if (n === 8) t.w.expiry = "";
    });
    const s = await t.step("console");
    assert.equal(s.state, "done");
    assert.deepEqual([s.dns, s.https, s.expiry, s.funnel], ["on", "on", "off", "off"]);
    assert.ok(!("funnelUrl" in s));
    assert.deepEqual(t.calls, []);
  });

  it("--public이면 tailscale이 낸 허용 링크를 한 번 받아 넘기고, 허용될 때까지 본다. 켜는 것은 하지 않는다", async () => {
    const t = fakePc({ funnel: false });
    t.onSleep((n) => {
      if (n === 3) t.w.funnel = true;
    });
    const s = await t.step("console", "--public");
    assert.equal(s.state, "done");
    assert.deepEqual([s.funnel, s.funnelUrl], ["on", CONSENT]);
    assert.equal(t.calls.filter((c) => c.startsWith("ts funnel")).length, 1);
    // 이미 허용한 PC면 부르지 않는다(부르면 그대로 열린다).
    const b = fakePc();
    assert.equal((await b.step("console", "--public")).state, "done");
    assert.deepEqual(b.calls, []);
  });

  it("마법사가 사라지면 그만둔다", async () => {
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
  it("DB·책임자와 PIN → 서비스 → 바탕화면. 메인 PC의 주소를 넘기고, 비밀값은 상태 파일과 기록에 없다", async () => {
    const t = fakePc();
    const texts: string[] = [];
    t.deps.statusIo = { write: (f, s) => (texts.push(s), fs.writeFileSync(f, s)), rename: fs.renameSync, remove: (f) => fs.rmSync(f, { force: true }), sleep: async () => undefined };
    const s = await t.step(...FINISH, "--backup-dir", path.join(tmp, "외장 백업"), "--test-install");
    assert.equal(s.state, "done", s.error);
    assert.deepEqual([s.service, s.open, s.url, s.public, s.password, s.percent], ["yes", "yes", LOCAL_URL, "off", "yes", "100"]);
    assert.ok(!("left" in s), s.left);
    assert.deepEqual(t.db, ["migrate", "manager 책임 예시 PIN 있음", "close"]);
    assert.deepEqual(fs.readdirSync(t.deps.desktop), [LINK_FILE]);
    assert.match(fs.readFileSync(path.join(t.deps.desktop, LINK_FILE), "utf8"), /^\[InternetShortcut\]\r\nURL=http:\/\/127\.0\.0\.1:3000\/\r\n/);

    const env = parseEnv(fs.readFileSync(t.L.envFile, "utf8"));
    assert.equal(env.POS_TEST_INSTALL, "1");
    assert.equal(env.PUBLIC_ACCESS, "off");
    assert.ok(!t.calls.some((c) => c === "answers" || c.startsWith("ts funnel")), "열지 않기로 했으면 주소를 보지 않는다");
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

  it("시작한 뒤에는 취소 파일이 생겨도 끝까지 하고, 시작하기 전이면 아무것도 하지 않는다", async () => {
    const t = fakePc();
    const { run } = t.deps;
    t.deps.run = (...a) => (fs.writeFileSync(t.cancel, ""), run(...a));
    assert.equal((await t.step(...FINISH)).state, "done");
    const b = fakePc();
    assert.equal((await b.step(...FINISH)).state, "stopped");
    assert.deepEqual(b.calls, []);
  });

  it("Tailscale을 건너뛰거나 다 못 해도 설치는 끝나고 메인 PC에서 연다. 못 한 것은 left로", async () => {
    const a = fakePc({ https: false, funnel: false, expiry: "2027-06-20T00:00:00Z", ac: 1800 });
    let s = await a.step(...FINISH, "--public");
    assert.equal(s.state, "done");
    assert.deepEqual([s.open, s.url, s.public], ["yes", LOCAL_URL, "wait"]);
    const left = s.left!.split(" | ");
    assert.equal(left.length, 4);
    assert.match(left.join("\n"), /절전 끄기[\s\S]*HTTPS 인증서 켜기[\s\S]*만료 끄기[\s\S]*Funnel 허용/);

    fs.rmSync(a.L.dir, { recursive: true });
    const b = fakePc({ installed: false });
    s = await b.step(...FINISH);
    assert.equal(s.state, "done");
    assert.deepEqual([s.open, s.url, s.public], ["yes", LOCAL_URL, "off"]);
    assert.match(s.left!, /Tailscale 설치와 로그인.*pos prepare/);
    assert.ok(fs.existsSync(path.join(b.deps.desktop, LINK_FILE)));
  });

  it("--public이면 그렇게 적고, 다른 PC의 주소가 답할 때까지 본다. 3분 안에 안 되면 실패가 아니라 남은 일", async () => {
    const a = fakePc();
    let s = await a.step(...FINISH, "--public");
    assert.equal(s.state, "done");
    assert.deepEqual([s.public, s.publicUrl], ["on", PUBLIC_URL]);
    assert.ok(!("left" in s), s.left);
    assert.equal(parseEnv(fs.readFileSync(a.L.envFile, "utf8")).PUBLIC_ACCESS, "on");

    fs.rmSync(a.L.dir, { recursive: true });
    const t = fakePc({ answers: false });
    const t0 = t.deps.now().getTime();
    s = await t.step(...FINISH, "--public");
    assert.equal(s.state, "done");
    assert.deepEqual([s.open, s.public], ["yes", "wait"]);
    assert.match(s.left!, /아직 답하지 않아요/);
    const spent = t.deps.now().getTime() - t0;
    assert.ok(spent >= 180_000 && spent < 200_000, String(spent));
  });

  it("PIN 없이 부르면 PIN 없이 만들고, 이름이 없으면 아무것도 만들지 않는다", async () => {
    const t = fakePc();
    t.deps.pin = undefined;
    const s = await t.step(...FINISH);
    assert.equal(s.state, "done");
    assert.ok(t.db.includes("manager 책임 예시 PIN 없음"));
    assert.match(s.left!, /pos reset-pin/);
    fs.rmSync(t.L.dir, { recursive: true });
    assert.equal((await t.step("finish", "--name", " ")).state, "failed");
    assert.ok(!fs.existsSync(t.L.dir));
  });

  it("서비스 등록만 실패하면 failed지만 password=yes, 다시 할 명령은 pos service install", async () => {
    const t = fakePc({ healthy: () => false });
    const s = await t.step(...FINISH);
    assert.equal(s.state, "failed");
    assert.deepEqual([s.password, s.service, s.again, s.open, s.retry], ["yes", "no", "pos service install", undefined, "no"]);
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

  it("서비스를 등록하고 책임자는 바꾸지 않는다. 책임자나 PIN이 없으면 만드는 방법을 알린다", async () => {
    const t = await installed();
    const s = await t.step("repair");
    assert.equal(s.state, "done", s.error);
    assert.deepEqual([s.service, s.open, s.url, s.password, s.public], ["yes", "yes", LOCAL_URL, "yes", "off"]);
    assert.deepEqual(t.db, ["close"]);
    assert.ok(!("left" in s), s.left);
    // PIN이 없거나 모두 잠겨 있으면 아무도 못 들어간다. 한 명이라도 들어올 수 있으면 된다.
    const [none, locked, fine] = [{ hasPin: false, locked: false }, { hasPin: true, locked: true }, { hasPin: true, locked: false }];
    for (const managers of [[none], [locked], [locked, none]]) {
      t.w.managers = managers;
      assert.match((await t.step("repair")).left!, /pos reset-pin/);
    }
    t.w.managers = [locked, fine];
    assert.ok(!("left" in (await t.step("repair"))));
    t.w.managers = [];
    assert.match((await t.step("repair")).left!, /pos create-manager/);
  });

  it("책임자를 읽지 못하면 다 된 것처럼 끝내지 않고 확인할 것을 남긴다. 잠깐 안 된 것이면 다시 본다", async () => {
    const t = await installed({ managerFails: 2 });
    const ok = await t.step("repair");
    assert.deepEqual([ok.state, ok.left], ["done", undefined]);
    t.w.managerFails = 99;
    const s = await t.step("repair");
    assert.deepEqual([s.state, s.open], ["done", "yes"]);
    assert.match(s.left!, /책임자와 PIN이 있는지 확인.*pos check-manager/);
    assert.equal(s.message, "설치는 끝났고, 남은 일이 있어요.");
  });

  it("앱이 안 켜지면 먼저 백업하고 구조를 맞춘 뒤 한 번 더. 그래도 안 되면 failed", async () => {
    let n = 0;
    const t = await installed({ healthy: () => ++n > 1, backup: { file: "D:\\b\\foodbank-pos-update-20261229-1500.posbak" } });
    let s = await t.step("repair");
    assert.equal(s.state, "done", s.error);
    assert.deepEqual(t.db.filter((x) => x !== "close"), ["backup", "migrate"]);
    t.w.healthy = () => false;
    s = await t.step("repair");
    assert.equal(s.state, "failed");
    assert.equal(s.again, "pos service install");
  });

  it("구조를 맞추지 못하면 앞서 나온 서비스 오류가 아니라 그 까닭과, 받아 둔 백업을 알린다", async () => {
    const t = await installed({ serviceFails: 9, backup: { file: "D:\\backup\\before.posbak" }, migrateFails: true });
    const s = await t.step("repair");
    assert.deepEqual([s.state, s.service, s.retry], ["failed", "no", "yes"]);
    assert.match(s.error!, /DB 구조를 이 버전에 맞추지 못했어요: 구조 변경 실패/);
    assert.match(s.hint!, /before\.posbak/);
    assert.match(s.again!, /pos migrate.*pos service install/);
    Object.assign(t.w, { serviceFails: 0, migrateFails: false });
    assert.equal((await t.step("repair")).state, "done");
  });

  it("구조를 바꾸기 전에 백업하지 못하면 멈추고, 백업이 됐을 때만 이어지는 명령을 알린다", async () => {
    const t = await installed({ healthy: () => false, backup: { problem: "백업 폴더를 찾지 못했어요: E:\\b" } });
    const s = await t.step("repair");
    assert.equal(s.state, "failed");
    assert.match(s.error!, /백업하지 못해 멈췄어요: 백업 폴더를 찾지 못했어요/);
    assert.match(s.hint!, /외장 디스크/);
    assert.deepEqual([s.retry, s.again], ["yes", "pos backup; if ($?) { pos migrate; if ($?) { pos service install } }"]);
    assert.ok(!t.db.includes("migrate"));
  });

  it("더 새 버전이 쓰던 DB면 백업도 구조 변경도 하지 않고 알린다. DB에 닿지 않으면 처음 까닭을 알린다", async () => {
    const t = await installed({ healthy: () => false, newer: "이 DB는 더 새 버전의 것이에요(예시)" });
    let s = await t.step("repair");
    assert.deepEqual([s.state, s.error, s.retry], ["failed", "이 DB는 더 새 버전의 것이에요(예시)", "no"]);
    assert.deepEqual(t.db, ["close"]);
    const open = t.deps.openDb;
    t.deps.openDb = (u) => ({ ...open(u), newer: async () => Promise.reject(new Error("connect ECONNREFUSED")) });
    s = await t.step("repair");
    assert.match(s.error!, /앱이 응답하지 않아요/);
  });

  it("관리자가 아닌 계정이 만들어 둔 설정이면 읽지도 등록하지도 않는다", async () => {
    const t = await installed({ foreign: true });
    const s = await t.step("repair");
    assert.equal(s.state, "failed");
    assert.match(s.error!, /관리자가 아닌 계정이 만들어 두어/);
    assert.deepEqual([t.db, t.calls], [[], []]);
  });

  it("처음 설정이 끊긴 PC면 책임자 만들기와, 보여 준 적 없는 백업 암호를 남은 일로", async () => {
    const t = await installed({ managers: [] });
    const s = await t.step("repair");
    assert.match(s.left!, /pos create-manager.*BACKUP_PASSWORD/);
    assert.ok(!s.left!.includes(parseEnv(fs.readFileSync(t.L.envFile, "utf8")).BACKUP_PASSWORD!));
  });

  it("설정 파일을 읽지 못하면 failed", async () => {
    const s = await fakePc().step("repair");
    assert.equal(s.state, "failed");
    assert.match(s.error!, /설정 파일을 읽지 못했어요/);
  });
});

describe("한 번에 하나만", () => {
  /** 상태를 남기지 못한 채 DB 준비에서 오래 걸리는 처음 설정. 마법사는 대답이 없다고 보고 [다시 하기]를 보인다. */
  async function slowFinish(init: Partial<World> = {}) {
    const t = fakePc(init);
    let go = () => {};
    const gate = new Promise<void>((r) => (go = r));
    let reached = () => {};
    const at = new Promise<void>((r) => (reached = r));
    const silent = path.join(tmp, "wizard", "status-1.txt");
    const cancel = path.join(tmp, "wizard", "cancel-1");
    const busy = () => {
      throw Object.assign(new Error("busy"), { code: "EPERM" });
    };
    const deps: InstallerDeps = { ...t.deps, run: async (cmd, args, o) => (/initdb/.test(cmd) && (reached(), await gate), t.deps.run(cmd, args, o)), statusIo: { write: () => undefined, rename: busy, remove: () => undefined, sleep: () => new Promise((r) => setImmediate(r)) } };
    const first = runInstaller([FINISH[0]!, "--status", silent, "--cancel", cancel, ...FINISH.slice(1)], deps);
    await at;
    assert.ok(!fs.existsSync(silent));
    // 마법사가 대답 없는 도우미에 남기는 것. 이미 시작한 처음 설정은 끝까지 한다.
    fs.writeFileSync(cancel, "cancel");
    return { t, first, go };
  }

  for (const [again, args] of [["처음 설정", FINISH], ["서비스 등록", ["repair"]]] as const) {
    it(`대답이 없던 처음 설정이 끝나기 전에 ${again}을 다시 하면, 끝날 때까지 기다렸다가 서비스 등록만 이어서 한다`, async () => {
      const { t, first, go } = await slowFinish();
      const before = t.calls.length;
      const waits: string[] = [];
      t.onSleep(() => {
        waits.push(t.calls.slice(before).join());
        if (waits.length === 5) go();
      });
      const s = await t.step(...args);
      assert.equal(await first, 0);
      assert.deepEqual([s.state, s.password, s.open], ["done", "yes", "yes"], s.error);
      // 기다리는 동안에는 아무것도 하지 않았다.
      assert.deepEqual(waits.slice(0, 5), ["", "", "", "", ""]);
      assert.equal(t.calls.filter((c) => c.startsWith("initdb")).length, 1);
      assert.equal(t.db.filter((c) => c.startsWith("manager ")).length, 1);
      assert.ok(t.calls.filter((c) => c === "start FoodBankPOS").length >= 2);
    });
  }

  it("다시 하기 전에 앞의 것이 이미 처음 설정을 끝냈어도 실패로 보지 않고 서비스 등록만 이어서 한다", async () => {
    const t = fakePc();
    assert.equal((await t.step(...FINISH)).state, "done");
    const env = fs.readFileSync(t.L.envFile, "utf8");
    const s = await t.step(...FINISH);
    assert.deepEqual([s.state, s.password, s.open, s.error], ["done", "yes", "yes", ""]);
    assert.equal(fs.readFileSync(t.L.envFile, "utf8"), env);
    assert.equal(t.calls.filter((c) => c.startsWith("initdb")).length, 1);
  });

  it("창에서 하는 명령은 다른 것이 하는 중이거나 그런지 알 수 없으면 아무것도 하지 않고 까닭을 알린다", async () => {
    const said: string[] = [];
    let worked = 0;
    let released = 0;
    const go = (take: () => (() => void) | null, code = 0) => runInTurn(take, (m) => void said.push(m), async () => (worked++, code));
    const broken = (code: string) => () => {
      throw Object.assign(new Error(`${code}(예시)`), { code });
    };
    assert.equal(await go(() => null), 1);
    assert.equal(await go(broken("EPERM")), 1);
    assert.equal(await go(broken("EIO")), 1);
    assert.equal(worked, 0);
    assert.match(said.join("\n"), /다른 설치 작업이 아직.*\n관리자 권한이 필요해요.*\n.*확인하지 못해 시작하지 않았어요: EIO/);
    assert.equal(await go(() => () => void released++, 3), 3);
    await assert.rejects(runInTurn(() => () => void released++, () => undefined, () => Promise.reject(new Error("멈춤"))));
    assert.deepEqual([worked, released], [1, 2]);
  });

  it("기다리는 동안에는 그만둘 수 있고, 15분이 지나면 시작하지 않고 할 일을 알린다", async () => {
    const { t, first, go } = await slowFinish();
    const before = t.calls.length;
    fs.writeFileSync(t.cancel, "cancel");
    assert.equal((await t.step(...FINISH)).state, "stopped");
    fs.rmSync(t.cancel);
    const s = await t.step(...FINISH);
    assert.deepEqual([s.state, s.retry, s.service], ["failed", "yes", "no"]);
    assert.match(s.error! + s.hint!, /앞서 하던 설치 작업이 끝나지 않아.*PC를 다시 시작/);
    assert.equal(t.calls.length, before);
    go();
    assert.equal(await first, 0);
    assert.equal((await t.step("repair")).state, "done");
  });

  it("차례 표시는 하나만 잡을 수 있고, 놓으면 다음 것이 잡는다", () => {
    const file = path.join(tmp, TURN_FILE);
    const release = takeSetupTurn(file)!;
    assert.equal(takeSetupTurn(file), null);
    release();
    const next = takeSetupTurn(file)!;
    release();
    assert.equal(takeSetupTurn(file), null, "이미 놓은 것을 또 놓아도 남의 차례는 그대로");
    next();
    assert.throws(() => takeSetupTurn(path.join(tmp, "없는 폴더", TURN_FILE)));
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
    const r = spawnSync(process.execPath, ["--import", "tsx", path.join("src", "cli.ts"), "installer", "finish", "--status", file, "--name", "책임 예시"], {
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

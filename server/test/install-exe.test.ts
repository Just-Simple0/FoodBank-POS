import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ConfigError, loadConfig } from "../src/config.js";
import { downloadInstaller, keptInstaller, parseSha256File, pruneInstallers } from "../src/ops/installer-download.js";
import { APP_SERVICE, PG_SERVICE } from "../src/ops/service.js";
import { runSetup, type SetupDeps } from "../src/ops/setup.js";
import { exeInstall, installPaths, LAYOUT_MARKER, PS_UTF8, type InstallPaths, type RunOptions, type Runner } from "../src/ops/system.js";
import { copyRunnerNode, finishQueued, withQueuedCleanup, launchUpdateTask, pruneRunnerDirs, RUN_DIR_KEEP_MS, RUNNER_NODE, samePath, UPDATE_TASK, updateLogName } from "../src/ops/update-launch.js";
import { HOLD_SERVICES, INSTALLER_ARGS, installerName, MIN_FREE_BYTES, RESUME_TASK, resumeUpdate, runUpdate, type DbRestore, type UpdateDeps, type UpdateJournal, type UpdateStatus } from "../src/ops/update.js";
import { journalStore, readJournal, RESUME_SCRIPT } from "../src/ops/update-resume.js";
import { acquireUpdateLock, GUARD_FILE, lockPath, parseBootId, takeGuard, tasklistIsPos, updateLocked, type LockEnv } from "../src/update-lock.js";
import { inProgress, readStatus, STALE_MS, statusPath, writeStatus } from "../src/update-status.js";

/**
 * .exe 설치. Windows 명령은 가짜 Runner로 바꿔 순서와 실패 처리만 본다. 경로·계정·주소는 모두 예시 값.
 */

type Call = { cmd: string; args: string[]; opts?: RunOptions };

function fakeRunner(handler: (c: Call) => Partial<{ code: number; stdout: string; stderr: string; notStarted: boolean }> | void) {
  const calls: Call[] = [];
  const run: Runner = async (cmd, args, opts) => {
    const c = { cmd, args, opts };
    calls.push(c);
    const r = handler(c) ?? {};
    return { code: r.code ?? 0, stdout: r.stdout ?? "", stderr: r.stderr ?? "", notStarted: r.notStarted };
  };
  return { run, calls };
}

const script = (c: Call) => (c.cmd === "powershell.exe" ? c.args[c.args.length - 1]!.slice(PS_UTF8.length) : "");
const isPs = (c: Call, needle: string) => c.cmd === "powershell.exe" && script(c).includes(needle);
const base = (cmd: string) => cmd.split(/[\\/]/).pop()!.replace(/\.exe$/i, "");
const label = (c: Call): string => {
  if (c.cmd !== "powershell.exe") return `${base(c.cmd)} ${c.args.join(" ")}`;
  const s = script(c);
  if (s.includes("IsInRole")) return "ps:elevated";
  if (s.includes("GetOwner") && !s.includes("SetAccessRuleProtection")) return "ps:owner";
  // 설치 폴더만 Users에게 읽기를 준다.
  if (s.includes("S-1-5-32-545")) return "ps:lock";
  if (s.includes("SetAccessRuleProtection")) return "ps:protect";
  if (s.includes("Start-Service")) return `ps:start ${c.opts?.env?.POS_SERVICE}`;
  if (s.includes("Stop-Service")) return `ps:stop ${c.opts?.env?.POS_SERVICE}`;
  if (s.includes("Get-Service")) return `ps:state ${c.opts?.env?.POS_SERVICE}`;
  return "ps:?";
};

/** 가짜 .exe 설치 폴더(대표 파일만). */
function fakeExeInstall(root: string, version = "0.1.0", parts: string[] = ["pgsql", "node", "app", "winsw"]): InstallPaths {
  const g = exeInstall(root);
  const files: Record<string, string> = {
    pgsql: path.join(g.pgBin, "pg_ctl.exe"),
    node: g.node,
    app: g.cli,
    winsw: path.join(g.winswDir, "WinSW.exe"),
  };
  for (const p of parts) {
    fs.mkdirSync(path.dirname(files[p]!), { recursive: true });
    fs.writeFileSync(files[p]!, p === "winsw" ? "fake exe" : "fake");
  }
  writeAppVersion(g, version);
  fs.writeFileSync(path.join(root, LAYOUT_MARKER), JSON.stringify({ kind: "exe" }));
  return g;
}

function writeAppVersion(g: InstallPaths, v: string) {
  fs.mkdirSync(path.join(g.appDir, "server"), { recursive: true });
  fs.writeFileSync(path.join(g.appDir, "server", "package.json"), JSON.stringify({ version: v }));
}

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-exe-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("설치 방식 알아보기", () => {
  it("설치 폴더에 표시 파일이 있고 cli.js가 app 아래면 .exe 설치", () => {
    const root = path.join(tmp, "FoodBankPOS");
    const g = fakeExeInstall(root);
    const p = installPaths(g.cli);
    assert.ok(p);
    assert.equal(p.root, root);
    assert.equal(p.node, path.join(root, "node", "node.exe"));
    assert.equal(p.pgBin, path.join(root, "pgsql", "bin"));
    assert.equal(p.updates, path.join(root, "updates"));
  });

  it("표시 파일이 없거나 다른 값이거나 cli.js가 app 아래가 아니면 설치 파일로 깐 곳이 아니다(null)", () => {
    const root = path.join(tmp, "FoodBankPOS");
    const g = fakeExeInstall(root);
    assert.equal(installPaths(path.join(root, "app", "server", "src", "cli.js")), null);
    fs.writeFileSync(path.join(root, LAYOUT_MARKER), JSON.stringify({ kind: "other" }));
    assert.equal(installPaths(g.cli), null);
    fs.writeFileSync(path.join(root, LAYOUT_MARKER), "깨진 파일");
    assert.equal(installPaths(g.cli), null);
    fs.rmSync(path.join(root, LAYOUT_MARKER));
    assert.equal(installPaths(g.cli), null);
  });

  it("Windows 경로는 Windows 방식으로 잇는다", () => {
    const p = exeInstall("C:\\Program Files\\FoodBankPOS");
    assert.equal(p.cli, "C:\\Program Files\\FoodBankPOS\\app\\server\\dist\\cli.js");
    assert.equal(p.node, "C:\\Program Files\\FoodBankPOS\\node\\node.exe");
  });

  it("같은 파일인지: Windows는 대소문자 구분 없이", () => {
    assert.ok(samePath("C:\\Program Files\\FoodBankPOS\\node\\NODE.EXE", "c:\\program files\\foodbankpos\\node\\node.exe", "win32"));
    assert.ok(!samePath("C:\\x\\node.exe", "C:\\x\\updates\\node-runner.exe", "win32"));
  });
});

describe(".exe 설치에서 pos setup", () => {
  it("setup: 설치 폴더에 PostgreSQL이 없으면 설치 파일을 다시 실행하라고 한다", async () => {
    const g = fakeExeInstall(path.join(tmp, "FoodBankPOS"), "0.1.0", ["node", "app", "winsw"]);
    const errs: string[] = [];
    const fake = fakeRunner((c) => (isPs(c, "IsInRole") ? { stdout: "True" } : undefined));
    const deps: SetupDeps = {
      run: fake.run,
      log: () => undefined,
      err: (m) => errs.push(m),
      platform: "win32",
      env: { POS_DATA_DIR: path.join(tmp, "data") },
      ask: null,
      portInUse: async () => false,
      provision: async () => undefined,
      prepareApp: async () => undefined,
      now: () => new Date(),
      install: g,
    };
    assert.equal(await runSetup({ name: "관리 예시", backupDir: path.join(tmp, "backup") }, deps), 1);
    assert.match(errs.join("\n"), /설치 파일을 다시 받아 실행하세요/);
    assert.ok(!fs.existsSync(path.join(tmp, "data")));
  });
});

describe(".exe 설치에서 pos update", () => {
  function exeUpdate(
    opts: { migrateCode?: number; installFails?: boolean; installFailsKeepingVersion?: boolean; installerCode?: number; fetchFails?: boolean; pgState?: string; runningInstallNode?: boolean; latest?: string; dbOk?: boolean; pgStartFailsOnce?: boolean; stateFails?: boolean; blocked?: string; blockedLate?: string; healthFails?: number; db?: DbRestore; free?: number } = {},
  ) {
    const g = fakeExeInstall(path.join(tmp, "FoodBankPOS"));
    const setups = path.join(tmp, "dl");
    fs.mkdirSync(setups, { recursive: true });
    fs.mkdirSync(g.updates, { recursive: true });
    const states: Record<string, string> = { [APP_SERVICE]: "Running", [PG_SERVICE]: opts.pgState ?? "Running" };
    const out: string[] = [];
    const errs: string[] = [];
    const statuses: UpdateStatus[] = [];
    const fetched: string[] = [];
    let pgFailed = false;
    const fake = fakeRunner((c) => {
      if (isPs(c, "IsInRole")) return { stdout: "True" };
      if (isPs(c, "Stop-Service")) {
        states[c.opts!.env!.POS_SERVICE!] = "Stopped";
        return;
      }
      if (isPs(c, "Get-Service")) return opts.stateFails ? { code: 1, stderr: "PowerShell 오류(예시)" } : { stdout: states[c.opts!.env!.POS_SERVICE!] ?? "Missing" };
      if (isPs(c, "Start-Service")) {
        // 새 버전 파일로는 PostgreSQL이 켜지지 않음(이전 버전으로 되돌리면 켜짐).
        if (opts.pgStartFailsOnce && c.opts!.env!.POS_SERVICE === PG_SERVICE && !pgFailed) {
          pgFailed = true;
          return { code: 1 };
        }
        states[c.opts!.env!.POS_SERVICE!] = "Running";
      }
      const probe = c.args.find((a) => a.startsWith("/PROBE="));
      if (probe) {
        assert.ok(!c.args.includes("/UPDATER=1"), "켜 보기는 업데이트로 실행하지 않는다");
        if (opts.blocked && c.cmd.includes(opts.blocked)) return { code: 1, notStarted: true };
        fs.writeFileSync(probe.slice("/PROBE=".length), "ok");
        return { code: 1 };
      }
      if (base(c.cmd).startsWith("FoodBankPOS-Setup-")) {
        if (opts.blockedLate && c.cmd.includes(opts.blockedLate)) return { code: 1, notStarted: true };
        // 설치 파일은 PostgreSQL이 멈춘 동안에만 돈다(pgsql 폴더를 바꾸므로).
        assert.equal(states[PG_SERVICE] === "Running", false, "설치 파일은 PostgreSQL을 멈춘 뒤에");
        assert.deepEqual(c.args, INSTALLER_ARGS);
        const v = /FoodBankPOS-Setup-(\d+\.\d+\.\d+)/.exec(c.cmd)![1]!;
        // 설치 파일이 이전 파일을 지운 뒤 실패: package.json은 이전 버전이 남아 있을 수 있다.
        if (opts.installFailsKeepingVersion && v === "0.2.0") return { code: 1 };
        // 준비 단계(Visual C++ 런타임)에서 멈춤: 파일을 바꾸기 전에 끝난다.
        if (opts.installerCode !== undefined && v === "0.2.0") return { code: opts.installerCode };
        writeAppVersion(g, v);
        if (opts.installFails && v === "0.2.0") return { code: 1 };
      }
      if (c.args[1] === "migrate") {
        assert.equal(c.cmd, g.node);
        assert.equal(c.args[0], g.cli);
        return { code: opts.migrateCode ?? 0 };
      }
    });
    let t = 0;
    let dbChecks = 0;
    let healthLeft = opts.healthFails ?? 0;
    const restored: string[] = [];
    const journal: string[] = [];
    const deps: UpdateDeps = {
      run: fake.run,
      log: (m) => out.push(m),
      err: (m) => errs.push(m),
      platform: "win32",
      currentVersion: "0.1.0",
      latestVersion: async () => opts.latest ?? "0.2.0",
      ask: null,
      backup: async () => ({ ok: true, file: "E:\\backup\\foodbank-pos-update-20261217-1000.posbak", size: 10 }),
      port: 3000,
      envFile: "C:\\ProgramData\\FoodBankPOS\\pos.env",
      restoreArgs: "-h 127.0.0.1 -p 5432 -U pos -d foodbank_pos",
      host: "127.0.0.1",
      waitForHealth: async () => healthLeft-- <= 0,
      restoreDb: async (f) => {
        restored.push(f);
        return opts.db ?? { state: "same" };
      },
      journal: {
        save: async (j) => {
          journal.push(j.phase);
          return null;
        },
        clear: async () => void journal.push("clear"),
      },
      freeBytes: () => opts.free ?? null,
      appListening: async () => states[APP_SERVICE] === "Running",
      install: g,
      runningInstallNode: opts.runningInstallNode ?? false,
      fetchInstaller: async (v) => {
        fetched.push(v);
        if (opts.fetchFails) throw new Error("받지 못했어요(예시)");
        return path.join(setups, installerName(v));
      },
      onStatus: (s) => statuses.push(s),
      dbReady: async () => {
        dbChecks++;
        return opts.dbOk ?? true;
      },
      now: () => new Date(Date.UTC(2026, 11, 17, 1, 0, t++)),
    };
    return { g, deps, calls: fake.calls, out, errs, states, statuses, fetched, restored, journal, dbChecks: () => dbChecks };
  }

  it("설치 파일 받기 → 앱 멈춤 → 백업 → PostgreSQL 멈춤 → 조용히 설치 → PostgreSQL 시작 → 새 버전 migrate → 앱 시작", async () => {
    const t = exeUpdate();
    assert.equal(await runUpdate({ yes: true }, t.deps), 0, t.errs.join("\n"));
    assert.deepEqual(t.fetched, ["0.2.0", "0.1.0"]);
    assert.deepEqual(
      t.calls.map(label).filter((s) => !s.startsWith("ps:state")),
      [
        "ps:elevated",
        "ps:lock",
        ...["0.2.0", "0.1.0"].map((v) => `FoodBankPOS-Setup-${v} /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /PROBE=${path.join(t.g.updates, "probe.txt")}`),
        `ps:stop ${APP_SERVICE}`,
        `ps:stop ${PG_SERVICE}`,
        `FoodBankPOS-Setup-0.2.0 ${INSTALLER_ARGS.join(" ")}`,
        `ps:start ${PG_SERVICE}`,
        `node ${t.g.cli} migrate`,
        `ps:start ${APP_SERVICE}`,
      ],
    );
    assert.equal(t.statuses.length, 2);
    assert.equal(t.statuses[0]!.state, "running");
    assert.deepEqual({ ...t.statuses[1], startedAt: undefined, finishedAt: undefined }, { state: "done", from: "0.1.0", to: "0.2.0", ok: true, startedAt: undefined, finishedAt: undefined });
  });

  it("마이그레이션이 실패하면 이전 버전 설치 파일로 되돌리고 결과에 마지막 오류를 남긴다", async () => {
    const t = exeUpdate({ migrateCode: 1 });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    const seq = t.calls.map(label);
    assert.ok(seq.includes(`FoodBankPOS-Setup-0.1.0 ${INSTALLER_ARGS.join(" ")}`), seq.join("\n"));
    assert.equal(t.states[APP_SERVICE], "Running");
    assert.equal(t.states[PG_SERVICE], "Running");
    const done = t.statuses.at(-1)!;
    assert.equal(done.state, "done");
    assert.equal(done.ok, false);
    assert.ok(done.message && done.message.length <= 300);
  });

  it("새 버전 설치 파일이 실패해도 되돌린다", async () => {
    const t = exeUpdate({ installFails: true });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.ok(t.calls.map(label).includes(`FoodBankPOS-Setup-0.1.0 ${INSTALLER_ARGS.join(" ")}`));
    assert.equal(t.states[APP_SERVICE], "Running");
  });

  it("설치 파일이 시작한 뒤 실패하면 버전이 그대로여도 이전 설치 파일로 되돌리고 DB·앱을 따로 확인한다", async () => {
    const t = exeUpdate({ installFailsKeepingVersion: true });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    const seq = t.calls.map(label).filter((s) => !s.startsWith("ps:state"));
    const i = seq.indexOf(`FoodBankPOS-Setup-0.2.0 ${INSTALLER_ARGS.join(" ")}`);
    const j = seq.indexOf(`FoodBankPOS-Setup-0.1.0 ${INSTALLER_ARGS.join(" ")}`);
    assert.ok(i >= 0 && j > i, seq.join("\n"));
    // 그냥 다시 켜지 않고, 되돌린 뒤에야 앱을 켠다.
    assert.ok(seq.lastIndexOf(`ps:start ${APP_SERVICE}`) > j, seq.join("\n"));
    assert.equal(t.dbChecks(), 1);
    assert.equal(t.states[APP_SERVICE], "Running");
    assert.equal(t.states[PG_SERVICE], "Running");
    assert.match(t.errs.join("\n"), /도중에 실패/);
    assert.match(t.out.join("\n"), /DB: 접속돼요/);
  });

  it("새 버전에서 PostgreSQL이 켜지지 않으면 이전 설치 파일로 되돌린 뒤 업데이트 전처럼 PostgreSQL을 다시 켠다", async () => {
    const t = exeUpdate({ pgStartFailsOnce: true });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    const seq = t.calls.map(label).filter((s) => !s.startsWith("ps:state"));
    const j = seq.indexOf(`FoodBankPOS-Setup-0.1.0 ${INSTALLER_ARGS.join(" ")}`);
    assert.ok(j >= 0, seq.join("\n"));
    assert.ok(seq.slice(j).includes(`ps:start ${PG_SERVICE}`), seq.join("\n"));
    assert.equal(t.states[PG_SERVICE], "Running");
    assert.equal(t.states[APP_SERVICE], "Running");
    assert.equal(t.dbChecks(), 1);
  });

  it("설치 파일이 준비 단계(7·8)에서 멈추면 이유를 알리고 이전 설치 파일 없이 서비스만 다시 켠다. 그 밖의 오류는 되돌린다", async () => {
    for (const [code, msg, reverts] of [
      [8, /Windows를 다시 시작한 뒤 다시 업데이트/, false],
      [7, /준비 단계에서 멈췄어요.*Visual C\+\+ 런타임/, false],
      [5, /오류 코드 5/, true],
    ] as const) {
      const t = exeUpdate({ installerCode: code });
      assert.equal(await runUpdate({ yes: true }, t.deps), 1);
      assert.match(t.errs.join("\n"), msg);
      assert.equal(t.calls.some((c) => base(c.cmd).startsWith("FoodBankPOS-Setup-0.1.0") && c.args.includes("/UPDATER=1")), reverts, `code ${code}`);
      assert.equal(t.states[APP_SERVICE], "Running", `code ${code}`);
      assert.equal(t.states[PG_SERVICE], "Running", `code ${code}`);
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(tmp, { recursive: true });
    }
  });

  it("되돌린 뒤 DB에 접속되지 않으면 PostgreSQL 서비스를 확인하라고 알린다", async () => {
    const t = exeUpdate({ installFailsKeepingVersion: true, dbOk: false });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.match(t.errs.join("\n"), new RegExp(`Get-Service ${PG_SERVICE}`));
  });

  it("PostgreSQL을 멈추지 못해 설치 파일을 실행하지 않았으면 되돌리지 않고 앱만 다시 켠다", async () => {
    const t = exeUpdate();
    const run = t.deps.run;
    t.deps.run = async (cmd, args, o) => (isPs({ cmd, args, opts: o }, "Stop-Service") && o?.env?.POS_SERVICE === PG_SERVICE ? { code: 1, stdout: "", stderr: "" } : run(cmd, args, o));
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.ok(!t.calls.some((c) => base(c.cmd).startsWith("FoodBankPOS-Setup-") && c.args.includes("/UPDATER=1")));
    assert.equal(t.states[APP_SERVICE], "Running");
    assert.equal(t.dbChecks(), 0);
  });

  const setups = (t: ReturnType<typeof exeUpdate>) => t.calls.filter((c) => c.args.includes("/UPDATER=1")).map((c) => /(\d+\.\d+\.\d+)/.exec(base(c.cmd))![1]);

  it("새 버전이 DB 구조를 바꾼 뒤 켜지지 않으면, 이전 버전으로 되돌리고 DB도 업데이트 전 백업으로 되돌린 뒤 켠다", async () => {
    const t = exeUpdate({ healthFails: 1, db: { state: "restored", kept: "foodbank-pos-update-20261217-1003.posbak" } });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.deepEqual(setups(t), ["0.2.0", "0.1.0"]);
    assert.deepEqual(t.restored, ["E:\\backup\\foodbank-pos-update-20261217-1000.posbak"]);
    assert.equal(t.states[APP_SERVICE], "Running");
    assert.match(t.out.join("\n"), /foodbank-pos-update-20261217-1003\.posbak에 남겨/);
    // 저절로 되돌렸으면 직접 되살리는 순서를 늘어놓지 않는다.
    assert.doesNotMatch(t.errs.join("\n"), /decrypt-backup/);
    assert.equal(t.statuses.at(-1)!.message, "새 버전이 켜지지 않았어요. 이전 버전으로 되돌렸고, 기록은 그대로예요.");
    assert.deepEqual(t.journal, ["install", "revert", "clear"]);
  });

  it("DB를 되돌리지 못하면 직접 되살리는 순서를 알리고, 화면에는 앱이 켜지지 않는다고 남긴다", async () => {
    const t = exeUpdate({ healthFails: 2, db: { state: "failed", message: "예시" } });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.match(t.errs.join("\n"), /되돌리지 못했어요: 예시/);
    assert.match(t.errs.join("\n"), /decrypt-backup/);
    assert.match(t.statuses.at(-1)!.message!, /앱이 켜지지 않아요/);
  });

  it("Windows가 설치 파일을 켜지 못하게 막으면(새것이든 되돌릴 것이든) 앱을 멈추기 전에 그만둔다", async () => {
    for (const v of ["0.2.0", "0.1.0"]) {
      const t = exeUpdate({ blocked: v });
      assert.equal(await runUpdate({ yes: true, queuedTo: "0.2.0" }, t.deps), 1);
      assert.ok(!t.calls.some((c) => isPs(c, "Stop-Service")));
      assert.deepEqual(setups(t), []);
      assert.match(t.statuses.at(-1)!.message!, /스마트 앱 컨트롤.*앱은 그대로예요/);
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(tmp, { recursive: true });
    }
  });

  it("켜 볼 때는 됐는데 막상 막히면, 파일은 그대로이니 되돌리지 않고 서비스만 다시 켠다", async () => {
    const t = exeUpdate({ blockedLate: "0.2.0" });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.deepEqual(setups(t), ["0.2.0"]);
    assert.equal(t.states[APP_SERVICE], "Running");
    assert.equal(t.states[PG_SERVICE], "Running");
    assert.deepEqual(t.journal, ["install", "clear"]);
  });

  it("디스크가 모자라면 앱을 멈추기 전에 그만둔다", async () => {
    const t = exeUpdate({ free: MIN_FREE_BYTES - 1 });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.match(t.errs.join("\n"), /빈 곳이 모자라/);
    assert.ok(!t.calls.some((c) => isPs(c, "Stop-Service")));
  });

  it("되돌리지도 못하면 이어서 하기 기록을 남겨 다음에 켤 때 한 번 더 한다", async () => {
    const t = exeUpdate({ installFails: true, blockedLate: "0.1.0" });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.deepEqual(t.journal, ["install", "revert"]);
    assert.match(t.statuses.at(-1)!.message!, /되돌리지도 못했어요/);
  });

  it("화면에서 고른 자동 새로고침은 그 업데이트의 진행 기록 끝까지 남고, 터미널에서 하면 꺼짐이다", async () => {
    const t = exeUpdate();
    assert.equal(await runUpdate({ yes: true, queuedTo: "0.2.0", reload: true }, t.deps), 0, t.errs.join("\n"));
    assert.deepEqual(t.statuses.map((s) => [s.state, s.reload]), [["running", true], ["done", true]]);
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    const cli = exeUpdate();
    assert.equal(await runUpdate({ yes: true }, cli.deps), 0);
    assert.ok(cli.statuses.every((s) => !("reload" in s)));
  });

  describe("도중에 꺼진 업데이트를 이어서", () => {
    const j = (phase: UpdateJournal["phase"], more: Partial<UpdateJournal> = {}): UpdateJournal => ({
      phase,
      from: "0.1.0",
      to: "0.2.0",
      newSetup: path.join(tmp, "dl", installerName("0.2.0")),
      oldSetup: path.join(tmp, "dl", installerName("0.1.0")),
      backupFile: "E:\\backup\\u.posbak",
      appWasRunning: true,
      startedAt: "2026-12-17T01:00:00.000Z",
      ...more,
    });

    it("새 버전이 다 깔렸으면 구조 변경과 시작만 하고 성공으로 끝낸다", async () => {
      const t = exeUpdate();
      writeAppVersion(t.g, "0.2.0");
      t.states[APP_SERVICE] = "Stopped";
      assert.equal(await resumeUpdate(j("install"), { ...t.deps, currentVersion: "0.2.0" }), 0, t.errs.join("\n"));
      assert.deepEqual(setups(t), []);
      assert.ok(t.calls.some((c) => c.args[1] === "migrate"));
      assert.equal(t.states[APP_SERVICE], "Running");
      assert.deepEqual(t.statuses.map((s) => [s.state, s.ok, s.from, s.to]), [["running", undefined, "0.1.0", "0.2.0"], ["done", true, "0.1.0", "0.2.0"]]);
      assert.deepEqual(t.journal, ["clear"]);
    });

    it("고른 자동 새로고침은 도중에 꺼졌다 이어서 끝내도 그대로다", async () => {
      const t = exeUpdate();
      let saved: UpdateJournal | undefined;
      t.deps.journal = { save: async (x) => ((saved ??= x), null), clear: async () => undefined };
      assert.equal(await runUpdate({ yes: true, reload: true }, t.deps), 0);
      assert.equal(saved!.reload, true);
      t.statuses.length = 0;
      assert.equal(await resumeUpdate(j("install", { reload: true }), { ...t.deps, currentVersion: "0.2.0" }), 0, t.errs.join("\n"));
      assert.deepEqual(t.statuses.map((s) => [s.state, s.reload]), [["running", true], ["done", true]]);
    });

    it("이어서 한 새 버전이 켜지지 않으면 이전 버전으로 되돌린다", async () => {
      const t = exeUpdate({ healthFails: 1 });
      writeAppVersion(t.g, "0.2.0");
      assert.equal(await resumeUpdate(j("install"), { ...t.deps, currentVersion: "0.2.0" }), 1);
      assert.deepEqual(setups(t), ["0.1.0"]);
      assert.equal(t.states[APP_SERVICE], "Running");
      assert.equal(t.restored.length, 1);
    });

    it("되돌리던 중이었으면 구조 변경 없이 DB를 보고 이전 버전을 켠다. 멈춰 있던 앱은 켜지 않는다", async () => {
      for (const appWasRunning of [true, false]) {
        const t = exeUpdate();
        t.states[APP_SERVICE] = "Stopped";
        assert.equal(await resumeUpdate(j("revert", { appWasRunning }), t.deps), 1);
        assert.deepEqual(setups(t), []);
        assert.ok(!t.calls.some((c) => c.args[1] === "migrate"));
        assert.equal(t.restored.length, 1);
        assert.equal(t.states[APP_SERVICE], appWasRunning ? "Running" : "Stopped");
        assert.equal(t.statuses.at(-1)!.message, "업데이트 도중에 PC가 꺼졌거나 작업이 끊겼어요. 이전 버전으로 되돌렸고, 기록은 그대로예요.");
      }
    });

    it("창을 닫아 끊긴 뒤 pos update를 다시 하면, 최신 버전을 묻기 전에 그것부터 설치 파일로 끝낸다", async () => {
      const t = exeUpdate();
      t.states[APP_SERVICE] = "Stopped";
      t.deps.acquireLock = () => ({ ok: true, release: () => undefined });
      t.deps.interrupted = () => ({ status: null, journal: j("install") });
      t.deps.latestVersion = async () => {
        throw new Error("묻지 않아야 한다");
      };
      assert.equal(await runUpdate({ yes: true }, t.deps), 0, t.errs.join("\n"));
      assert.deepEqual(setups(t), ["0.2.0"]);
      assert.equal(t.states[APP_SERVICE], "Running");
      assert.deepEqual(t.journal, ["clear"]);

      const r = exeUpdate();
      r.deps.acquireLock = () => ({ ok: true, release: () => undefined });
      r.deps.interrupted = () => ({ status: null, journal: j("revert") });
      assert.equal(await runUpdate({ yes: true }, r.deps), 1);
      assert.deepEqual(setups(r), ["0.1.0"]);
      assert.equal(r.states[APP_SERVICE], "Running");
    });

    it("깔기 전에 창을 닫아 앱만 멈춰 있으면, 앱을 켜고 끊긴 업데이트를 닫은 뒤 새로 한다", async () => {
      const t = exeUpdate();
      t.states[APP_SERVICE] = "Stopped";
      t.deps.acquireLock = () => ({ ok: true, release: () => undefined });
      t.deps.interrupted = () => ({ status: { state: "running", from: "0.1.0", to: "0.2.0", startedAt: "2026-12-17T00:00:00.000Z" }, journal: null });
      assert.equal(await runUpdate({ yes: true }, t.deps), 0, t.errs.join("\n"));
      assert.equal(t.states[APP_SERVICE], "Running");
      assert.deepEqual(t.statuses.map((s) => [s.state, s.ok]), [["done", false], ["running", undefined], ["done", true]]);
    });

    it("다 올리고 결과만 못 적은 채 끊겼으면 성공으로 닫는다", async () => {
      const t = exeUpdate();
      t.deps.acquireLock = () => ({ ok: true, release: () => undefined });
      t.deps.latestVersion = async () => "0.1.0";
      t.deps.interrupted = () => ({ status: { state: "running", from: "0.0.9", to: "0.1.0", startedAt: "2026-12-17T00:00:00.000Z" }, journal: null });
      assert.equal(await runUpdate({ yes: true }, t.deps), 0);
      assert.deepEqual(t.statuses.map((s) => [s.state, s.ok, s.message]), [["done", true, undefined]]);
    });

    it("켤 때 도는 작업이 이어서 하는 중이면 손대지 않는다", async () => {
      const t = exeUpdate();
      const run = t.deps.run;
      t.deps.run = async (cmd, args, o) => (isPs({ cmd, args, opts: o }, "Get-ScheduledTask") ? { code: 0, stdout: "True\r\n", stderr: "" } : run(cmd, args, o));
      t.deps.acquireLock = () => ({ ok: true, release: () => undefined });
      t.deps.interrupted = () => ({ status: null, journal: j("install") });
      assert.equal(await runUpdate({ yes: true }, t.deps), 1);
      assert.deepEqual(setups(t), []);
      assert.deepEqual(t.journal, []);
      assert.match(t.errs.join("\n"), /이어서 하는 중/);
    });

    it("되돌리다 뜻밖의 오류가 나면 기록을 남긴다", async () => {
      const t = exeUpdate({ healthFails: 1 });
      const run = t.deps.run;
      t.deps.run = async (cmd, args, o) => {
        if (t.journal.includes("revert")) throw new Error("예시");
        return run(cmd, args, o);
      };
      assert.equal(await runUpdate({ yes: true }, t.deps), 1);
      assert.deepEqual(t.journal, ["install", "revert", "revert"]);
    });

    it("앱을 멈춘 뒤의 시각부터를 새 버전에서 적은 것으로 본다", async () => {
      const t = exeUpdate({ healthFails: 1 });
      let stopped = false;
      const run = t.deps.run;
      t.deps.run = async (cmd, args, o) => {
        if (isPs({ cmd, args, opts: o }, "Stop-Service") && o?.env?.POS_SERVICE === APP_SERVICE) stopped = true;
        return run(cmd, args, o);
      };
      t.deps.now = () => new Date(stopped ? "2026-12-17T01:00:30Z" : "2026-12-17T01:00:00Z");
      const since: string[] = [];
      t.deps.restoreDb = async (_f, at) => (since.push(at), { state: "same" });
      assert.equal(await runUpdate({ yes: true }, t.deps), 1);
      assert.deepEqual(since, ["2026-12-17T01:00:30.000Z"]);
    });

    it("새 버전에서 이미 적은 기록이 있으면 되돌리지 않고 새 버전을 다시 깔아 계속한다", async () => {
      const t = exeUpdate({ db: { state: "used" } });
      assert.equal(await resumeUpdate(j("revert"), t.deps), 0, t.errs.join("\n"));
      assert.deepEqual(setups(t), ["0.2.0"]);
      assert.equal(t.states[APP_SERVICE], "Running");
      assert.deepEqual(t.journal, ["install", "clear"]);
    });

    it("DB를 되돌리지 못했으면 기록을 남겨 다음에 켤 때 또 해 본다", async () => {
      const t = exeUpdate({ healthFails: 1, db: { state: "failed", message: "예시" } });
      assert.equal(await resumeUpdate(j("revert"), t.deps), 1);
      assert.deepEqual(t.journal, []);
    });

    it("이어서 할 준비를 하지 못하면 깔지 않고 앱을 다시 켠다", async () => {
      const t = exeUpdate();
      t.deps.journal = { save: async () => "예시", clear: async () => undefined };
      assert.equal(await runUpdate({ yes: true }, t.deps), 1);
      assert.deepEqual(setups(t), []);
      assert.equal(t.states[APP_SERVICE], "Running");
      assert.match(t.statuses.at(-1)!.message!, /준비를 하지 못해 업데이트하지 않았어요: 예시/);
    });

    it("까는 동안 두 서비스의 자동 시작을 막고, 서비스를 켜기 전에 되돌린다", async () => {
      const t = exeUpdate();
      assert.equal(await runUpdate({ yes: true }, t.deps), 0);
      const hold = t.calls.flatMap((c, i) => (script(c) === HOLD_SERVICES ? [[i, c.opts!.env!.POS_HOLD] as const] : []));
      const setup = t.calls.findIndex((c) => c.args.includes("/UPDATER=1"));
      const start = t.calls.findIndex((c, i) => i > setup && isPs(c, "Start-Service"));
      assert.ok(hold.some(([i, v]) => v === "1" && i < setup));
      assert.ok(hold.some(([i, v]) => v === "0" && i > setup && i < start));
      assert.equal(hold.at(-1)![1], "0");
    });

    it("기록은 관리자만 고칠 수 있는 곳에 쓰고, 작업은 한 번만 등록하며, 끝나면 둘 다 치운다", async () => {
      const f = fakeRunner(() => undefined);
      const dir = path.join(tmp, "up");
      const store = journalStore(f.run, dir);
      assert.equal(await store.save(j("install")), null);
      assert.equal(await store.save(j("revert")), null);
      assert.equal(f.calls.length, 1);
      assert.match(script(f.calls[0]!), /AtStartup.*AtLogOn/);
      assert.equal(f.calls[0]!.opts?.env?.POS_TASK, RESUME_TASK);
      assert.deepEqual(readJournal(dir), j("revert"));
      // PowerShell이 다시 쓴 것도 읽는다.
      fs.writeFileSync(path.join(dir, "resume.json"), `\uFEFF${JSON.stringify(j("revert"), null, 4)}`);
      assert.equal(readJournal(dir)?.phase, "revert");
      fs.writeFileSync(path.join(dir, "resume.tries"), "2");
      await store.clear();
      assert.equal(readJournal(dir), null);
      assert.ok(!fs.existsSync(path.join(dir, "resume.tries")));
      assert.match(script(f.calls[1]!), /Unregister-ScheduledTask/);
      await store.clear();
      assert.equal(f.calls.length, 2);
      fs.writeFileSync(path.join(dir, "resume.json"), "{}");
      assert.equal(readJournal(dir), null);
      assert.match(RESUME_SCRIPT, /^[\x00-\x7f]*$/);
    });
  });

  it("다른 업데이트가 잠금을 잡고 있으면 받기·서비스 변경·진행 기록 없이 그만둔다", async () => {
    const dir = path.join(tmp, "updates");
    const other = acquireUpdateLock(dir, "screen");
    assert.ok(other.ok);
    const t = exeUpdate();
    t.deps.acquireLock = () => acquireUpdateLock(dir, "cli", {}, { now: () => new Date(), pid: 4242, alive: () => true });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.deepEqual(t.fetched, []);
    assert.deepEqual(t.calls, []);
    assert.deepEqual(t.statuses, []);
    assert.match(t.errs.join("\n"), /책임자 화면에서 띄운 업데이트가 이미 진행 중/);
    // 남의 잠금은 그대로.
    assert.ok(updateLocked(dir));
  });

  it("화면에서 띄운 작업은 화면 잠금을 넘겨받고, 끝나면 놓는다", async () => {
    const dir = path.join(tmp, "updates");
    assert.ok(acquireUpdateLock(dir, "screen").ok);
    const t = exeUpdate();
    t.deps.acquireLock = () => acquireUpdateLock(dir, "cli", { adopt: true });
    let heldDuring = false;
    const backup = t.deps.backup!;
    t.deps.backup = async () => {
      heldDuring = JSON.parse(fs.readFileSync(lockPath(dir), "utf8")).owner === "cli";
      return backup();
    };
    assert.equal(await runUpdate({ yes: true, queuedTo: "0.2.0" }, t.deps), 0, t.errs.join("\n"));
    assert.ok(heldDuring);
    assert.equal(fs.existsSync(lockPath(dir)), false);
  });

  it("설치 파일을 받지 못하면 앱을 멈추지 않는다", async () => {
    const t = exeUpdate({ fetchFails: true });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.ok(!t.calls.some((c) => isPs(c, "Stop-Service")));
    assert.match(t.errs.join("\n"), /설치 파일을 받지 못해/);
    // 바꾸기 시작하지 않았으니 진행 기록도 없다.
    assert.deepEqual(t.statuses, []);
  });

  it("멈춰 있던 PostgreSQL은 켜지 않는다", async () => {
    const t = exeUpdate({ pgState: "Stopped" });
    // 마이그레이션은 가짜라 PostgreSQL 없이도 된다.
    assert.equal(await runUpdate({ yes: true }, t.deps), 0, t.errs.join("\n"));
    assert.ok(!t.calls.some((c) => label(c) === `ps:start ${PG_SERVICE}` || label(c) === `ps:stop ${PG_SERVICE}`));
  });

  it("설치 폴더의 node.exe로 돌고 있으면 시작하지 않는다", async () => {
    const t = exeUpdate({ runningInstallNode: true });
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.deepEqual(t.fetched, []);
    assert.ok(!t.calls.some((c) => isPs(c, "Stop-Service")));
    assert.match(t.errs.join("\n"), /pos update로 다시 실행/);
  });

  it("화면에서 띄웠는데 이미 최신이거나 바꾸기 전에 멈추면 결과를 남긴다(기다림 표시가 남지 않게)", async () => {
    const latest = exeUpdate({ latest: "0.1.0" });
    assert.equal(await runUpdate({ yes: true, queuedTo: "0.2.0" }, latest.deps), 0);
    assert.equal(latest.statuses.length, 1);
    assert.equal(latest.statuses[0]!.state, "done");
    assert.equal(latest.statuses[0]!.ok, true);
    assert.equal(latest.statuses[0]!.to, "0.2.0");

    const failed = exeUpdate({ fetchFails: true });
    assert.equal(await runUpdate({ yes: true, queuedTo: "0.2.0" }, failed.deps), 1);
    assert.equal(failed.statuses.length, 1);
    assert.equal(failed.statuses[0]!.ok, false);
    assert.match(failed.statuses[0]!.message ?? "", /설치 파일을 받지 못해/);
  });

  it("서비스 상태를 읽다 예외가 나도 실패 결과를 남기고 잠금을 놓아 다시 할 수 있다(화면에서 띄운 것도)", async () => {
    const dir = path.join(tmp, "updates");
    assert.ok(acquireUpdateLock(dir, "screen").ok);
    const t = exeUpdate({ stateFails: true });
    t.deps.acquireLock = () => acquireUpdateLock(dir, "cli", { adopt: true });
    assert.equal(await runUpdate({ yes: true, queuedTo: "0.2.0" }, t.deps), 1);
    const done = t.statuses.at(-1)!;
    assert.equal(done.state, "done");
    assert.equal(done.ok, false);
    assert.match(done.message ?? "", /서비스 상태를 읽지 못했어요/);
    assert.equal(fs.existsSync(lockPath(dir)), false);
    assert.ok(!t.calls.some((c) => isPs(c, "Stop-Service")));
    // 놓았으니 바로 다시 잡을 수 있다.
    const again = acquireUpdateLock(dir, "cli");
    assert.ok(again.ok);
    again.release();
  });

  it("앱을 멈춘 뒤 포트 확인에서 예외가 나면 앱을 다시 켜고 실패 결과를 남긴다", async () => {
    const t = exeUpdate();
    t.deps.appListening = async () => {
      throw new Error("포트를 보지 못했어요(예시)");
    };
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.equal(t.states[APP_SERVICE], "Running");
    const done = t.statuses.at(-1)!;
    assert.equal(done.state, "done");
    assert.equal(done.ok, false);
    assert.match(done.message ?? "", /포트를 보지 못했어요/);
  });

  it("잠금을 잡다 예외가 나도 던지지 않고 실패로 끝낸다", async () => {
    const t = exeUpdate();
    t.deps.acquireLock = () => {
      throw new Error("EACCES(예시)");
    };
    assert.equal(await runUpdate({ yes: true }, t.deps), 1);
    assert.match(t.errs.join("\n"), /잠금을 잡지 못해/);
    assert.deepEqual(t.calls, []);
  });

  it("--check는 진행 기록을 남기지 않는다", async () => {
    const t = exeUpdate();
    assert.equal(await runUpdate({ check: true }, t.deps), 0);
    assert.deepEqual(t.statuses, []);
    assert.deepEqual(t.calls, []);
  });
});

describe("설치 파일 받기", () => {
  const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
  function fakeFetch(files: Record<string, Buffer | string>, seen: string[] = []) {
    return (async (input: string | URL | Request) => {
      const url = String(input);
      seen.push(url);
      const body = files[url];
      if (body === undefined) return new Response("없음", { status: 404 });
      return new Response(typeof body === "string" ? body : new Uint8Array(body), { status: 200 });
    }) as typeof fetch;
  }
  const BASE = "https://downloads.example.com/releases";
  const name = installerName("0.2.0");
  const data = Buffer.from("가짜 설치 파일(예시)");

  it("sha256 파일 한 줄 읽기: 이름이 다르면 거절", () => {
    assert.equal(parseSha256File(`${"A".repeat(64)}  ${name}\n`, name), "a".repeat(64));
    assert.equal(parseSha256File(`${"b".repeat(64)} *${name}`, name), "b".repeat(64));
    assert.throws(() => parseSha256File(`${"b".repeat(64)}  other.exe`, name));
    assert.throws(() => parseSha256File("abc", name));
  });

  it("받아서 sha256이 맞으면 저장하고, 같은 파일이 있으면 다시 받지 않는다", async () => {
    const dir = path.join(tmp, "updates");
    const seen: string[] = [];
    const files = { [`${BASE}/v0.2.0/${name}`]: data, [`${BASE}/v0.2.0/${name}.sha256`]: `${sha(data)}  ${name}\n` };
    const file = await downloadInstaller("0.2.0", { dir, base: BASE, fetchImpl: fakeFetch(files, seen) });
    assert.equal(file, path.join(dir, name));
    assert.deepEqual(fs.readFileSync(file), data);
    assert.equal(seen.length, 2);
    await downloadInstaller("0.2.0", { dir, base: BASE, fetchImpl: fakeFetch(files, seen) });
    // 두 번째는 .sha256만 받는다.
    assert.equal(seen.length, 3);
    assert.ok(seen[2]!.endsWith(".sha256"));
  });

  it("sha256이 다르면 저장하지 않는다(받다 만 파일도 남기지 않음)", async () => {
    const dir = path.join(tmp, "updates");
    const files = { [`${BASE}/v0.2.0/${name}`]: data, [`${BASE}/v0.2.0/${name}.sha256`]: `${"0".repeat(64)}  ${name}\n` };
    await assert.rejects(downloadInstaller("0.2.0", { dir, base: BASE, fetchImpl: fakeFetch(files) }), /sha256이 맞지 않아요/);
    assert.deepEqual(fs.readdirSync(dir), []);
  });

  it("https가 아니거나 버전이 이상하거나 파일이 없으면 받지 않는다", async () => {
    const dir = path.join(tmp, "updates");
    await assert.rejects(downloadInstaller("0.2.0", { dir, base: "http://downloads.example.com", fetchImpl: fakeFetch({}) }), /https/);
    await assert.rejects(downloadInstaller("0.2", { dir, base: BASE, fetchImpl: fakeFetch({}) }), /버전/);
    await assert.rejects(downloadInstaller("0.2.0", { dir, base: BASE, fetchImpl: fakeFetch({}) }), /HTTP 404/);
  });

  it("깔 때 남겨 둔 설치 파일은 옆의 sha256과 맞을 때만 쓴다", () => {
    const name = installerName("0.1.0");
    const file = path.join(tmp, name);
    assert.equal(keptInstaller("0.1.0", tmp), null);
    fs.writeFileSync(file, "예시");
    assert.equal(keptInstaller("0.1.0", tmp), null);
    fs.writeFileSync(`${file}.sha256`, `${createHash("sha256").update("예시").digest("hex")}  ${name}\n`);
    assert.equal(keptInstaller("0.1.0", tmp), file);
    fs.writeFileSync(file, "바뀜");
    assert.equal(keptInstaller("0.1.0", tmp), null);
  });

  it("업데이트가 끝나면 지금·이전 버전 말고 받아 둔 설치 파일만 지운다", () => {
    const dir = path.join(tmp, "updates");
    fs.mkdirSync(dir);
    for (const n of [installerName("0.1.0"), installerName("0.2.0"), installerName("0.0.9"), `${installerName("0.0.8")}.part`, RUNNER_NODE, "status.json"]) {
      fs.writeFileSync(path.join(dir, n), "x");
    }
    const removed = pruneInstallers(dir, ["0.1.0", "0.2.0"]);
    assert.deepEqual(removed.sort(), [installerName("0.0.9"), `${installerName("0.0.8")}.part`].sort());
    assert.deepEqual(fs.readdirSync(dir).sort(), [installerName("0.1.0"), installerName("0.2.0"), RUNNER_NODE, "status.json"].sort());
    assert.deepEqual(pruneInstallers(path.join(tmp, "없음"), []), []);
  });
});

describe("업데이트 진행 상황 파일", () => {
  it("쓰고 읽기, 모양이 다르면 null", () => {
    const dir = path.join(tmp, "updates");
    assert.equal(readStatus(dir), null);
    const s: UpdateStatus = { state: "done", from: "0.1.0", to: "0.2.0", startedAt: "2026-12-17T01:00:00.000Z", finishedAt: "2026-12-17T01:05:00.000Z", ok: false, message: "x".repeat(500) };
    assert.ok(writeStatus(dir, s));
    const back = readStatus(dir)!;
    assert.equal(back.message!.length, 300);
    assert.equal(back.ok, false);
    fs.writeFileSync(statusPath(dir), JSON.stringify({ state: "running", from: "1", to: "0.2.0", startedAt: "2026-12-17T01:00:00Z" }));
    assert.equal(readStatus(dir), null);
    fs.writeFileSync(statusPath(dir), "{");
    assert.equal(readStatus(dir), null);
    // 끝나면 새로 고치기로 한 것은 켰을 때만 읽는다.
    assert.ok(!("reload" in back));
    assert.ok(writeStatus(dir, { ...s, ok: true, reload: true }));
    assert.equal(readStatus(dir)!.reload, true);
    // 임시 파일이 남지 않는다.
    assert.deepEqual(fs.readdirSync(dir), ["status.json"]);
  });

  it("화면이 읽는 바로 그때라 바꿔 넣지 못하면(Windows) 잠깐 뒤 다시 한다", (t) => {
    const dir = path.join(tmp, "updates");
    const s: UpdateStatus = { state: "running", from: "0.1.0", to: "0.2.0", startedAt: "2026-12-17T01:00:00.000Z" };
    assert.ok(writeStatus(dir, s));
    const real = fs.renameSync;
    let blocked = 2;
    const rename = t.mock.method(fs, "renameSync", (from: string, to: string) => {
      if (blocked-- > 0) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      real(from, to);
    });
    assert.ok(writeStatus(dir, { ...s, state: "done", ok: true }));
    assert.equal(readStatus(dir)!.state, "done");
    // 끝내 안 되면 오래 붙잡지 않고 실패로 알리고, 임시 파일은 치운다.
    blocked = Infinity;
    assert.equal(writeStatus(dir, s), false);
    assert.ok(rename.mock.callCount() < 20);
    assert.deepEqual(fs.readdirSync(dir), ["status.json"]);
  });

  it("진행 중: queued·running이고 오래되지 않았을 때만", () => {
    const now = new Date("2026-12-17T03:00:00Z");
    const at = (ms: number) => new Date(now.getTime() - ms).toISOString();
    assert.equal(inProgress(null, now), false);
    assert.equal(inProgress({ state: "queued", from: "0.1.0", to: "0.2.0", startedAt: at(60_000) }, now), true);
    assert.equal(inProgress({ state: "running", from: "0.1.0", to: "0.2.0", startedAt: at(STALE_MS + 1) }, now), false);
    assert.equal(inProgress({ state: "done", from: "0.1.0", to: "0.2.0", startedAt: at(1) }, now), false);
  });
});

describe("업데이트 잠금", () => {
  const env = (over: Partial<LockEnv> = {}): LockEnv => ({ now: () => new Date("2026-12-17T01:00:00Z"), pid: 100, alive: () => true, ...over });

  it("한 번에 하나만 잡히고, 놓으면 다시 잡힌다", () => {
    const dir = path.join(tmp, "updates");
    const a = acquireUpdateLock(dir, "cli", {}, env({ pid: 100 }));
    assert.ok(a.ok);
    const b = acquireUpdateLock(dir, "cli", {}, env({ pid: 200 }));
    assert.equal(b.ok, false);
    assert.deepEqual(!b.ok && b.holder, { owner: "cli", pid: 100, startedAt: "2026-12-17T01:00:00.000Z" });
    // 터미널 잠금은 화면 작업도 넘겨받지 못한다.
    assert.equal(acquireUpdateLock(dir, "cli", { adopt: true }, env({ pid: 300 })).ok, false);
    assert.equal(acquireUpdateLock(dir, "screen", {}, env({ pid: 400 })).ok, false);
    if (a.ok) a.release();
    assert.ok(acquireUpdateLock(dir, "cli", {}, env({ pid: 200 })).ok);
  });

  it("끝난 프로세스의 잠금은 버려진 것으로 보고 가져간다(화면 잠금은 시각만 본다)", () => {
    const dir = path.join(tmp, "updates");
    assert.ok(acquireUpdateLock(dir, "cli", {}, env({ pid: 100 })).ok);
    assert.equal(updateLocked(dir, env({ alive: () => false })), false);
    assert.ok(acquireUpdateLock(dir, "cli", {}, env({ pid: 200, alive: () => false })).ok);

    const dir2 = path.join(tmp, "updates2");
    assert.ok(acquireUpdateLock(dir2, "screen", {}, env({ pid: 100 })).ok);
    // 앱이 업데이트로 멈춰도(프로세스 없음) 화면 잠금은 그대로 진행 중.
    assert.equal(updateLocked(dir2, env({ alive: () => false })), true);
    const later = env({ now: () => new Date(Date.parse("2026-12-17T01:00:00Z") + STALE_MS), pid: 200 });
    assert.equal(updateLocked(dir2, later), false);
    assert.ok(acquireUpdateLock(dir2, "cli", {}, later).ok);
  });

  it("터미널 잠금은 2시간이 지나도 잡은 프로세스가 살아 있으면 빼앗지 않고, PC를 다시 시작한 뒤면 가져간다", () => {
    const dir = path.join(tmp, "updates");
    const boot = "win:41";
    assert.ok(acquireUpdateLock(dir, "cli", {}, env({ pid: 100, boot: () => boot })).ok);
    assert.equal(JSON.parse(fs.readFileSync(lockPath(dir), "utf8")).boot, boot);
    const muchLater = (over: Partial<LockEnv> = {}) => env({ now: () => new Date(Date.parse("2026-12-17T01:00:00Z") + 5 * STALE_MS), pid: 200, boot: () => boot, ...over });
    assert.equal(updateLocked(dir, muchLater()), true);
    const r = acquireUpdateLock(dir, "cli", {}, muchLater());
    assert.equal(r.ok, false);
    assert.equal(acquireUpdateLock(dir, "cli", { adopt: true }, muchLater()).ok, false);
    assert.equal(JSON.parse(fs.readFileSync(lockPath(dir), "utf8")).pid, 100);
    // 시계를 고쳐도(지금 시각만 바뀜) 부팅 번호가 같고 프로세스가 살아 있으면 그대로.
    assert.equal(updateLocked(dir, muchLater({ now: () => new Date("2026-12-16T20:00:00Z") })), true);
    assert.equal(acquireUpdateLock(dir, "cli", {}, muchLater({ now: () => new Date("2026-12-18T09:00:00Z") })).ok, false);
    // 부팅 번호를 모르면 프로세스만 본다.
    assert.equal(updateLocked(dir, muchLater({ boot: () => undefined })), true);
    // 다시 시작한 뒤에는 같은 번호의 프로세스가 살아 있어도 다른 프로세스다.
    const rebooted = muchLater({ boot: () => "win:42" });
    assert.equal(updateLocked(dir, rebooted), false);
    assert.ok(acquireUpdateLock(dir, "cli", {}, rebooted).ok);
    assert.equal(JSON.parse(fs.readFileSync(lockPath(dir), "utf8")).pid, 200);

    // 다시 시작 전에 잡은 화면 잠금도 버려진 것.
    const dir2 = path.join(tmp, "updates2");
    assert.ok(acquireUpdateLock(dir2, "screen", {}, env({ pid: 100, boot: () => boot })).ok);
    assert.equal(updateLocked(dir2, env({ boot: () => boot })), true);
    assert.equal(updateLocked(dir2, env({ boot: () => "win:42" })), false);
  });

  it("부팅 번호는 레지스트리 BootId에서 읽는다", () => {
    const out = "\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters\r\n    BootId    REG_DWORD    0x2a\r\n";
    assert.equal(parseBootId(out), "win:42");
    assert.equal(parseBootId("ERROR: The system was unable to find the specified registry key or value."), undefined);
  });

  it("Windows: 그 번호의 프로세스가 pos의 node인지 tasklist로 본다", () => {
    assert.equal(tasklistIsPos('"node.exe","4242","Services","0","45,120 K"\r\n'), true);
    assert.equal(tasklistIsPos('"Node-Runner.EXE","4242","Services","0","45,120 K"'), true);
    assert.equal(tasklistIsPos('"svchost.exe","4242","Services","0","12,000 K"'), false);
    assert.equal(tasklistIsPos("INFO: No tasks are running which match the specified criteria.\r\n"), false);
    assert.equal(tasklistIsPos(""), null);
  });

  it("놓을 때 남이 가져간 잠금은 지우지 않는다", () => {
    const dir = path.join(tmp, "updates");
    const a = acquireUpdateLock(dir, "cli", {}, env({ pid: 100 }));
    const b = acquireUpdateLock(dir, "cli", {}, env({ pid: 200, alive: () => false }));
    assert.ok(a.ok && b.ok);
    a.release();
    assert.equal(JSON.parse(fs.readFileSync(lockPath(dir), "utf8")).pid, 200);
  });

  it("다른 프로세스가 회수 중(보호 표시)이면 버려진 잠금도 지우지 않고, 놓으면 회수한다", () => {
    const dir = path.join(tmp, "updates");
    assert.ok(acquireUpdateLock(dir, "cli", {}, env({ pid: 100 })).ok);
    const held = takeGuard(dir, env({ pid: 999 }));
    assert.ok(held);
    // 보호 표시는 한 번에 하나만.
    assert.equal(takeGuard(dir, env({ pid: 300 })), null);
    const dead = env({ pid: 200, alive: () => false });
    assert.equal(acquireUpdateLock(dir, "cli", {}, dead).ok, false);
    assert.equal(JSON.parse(fs.readFileSync(lockPath(dir), "utf8")).pid, 100);
    held();
    assert.ok(acquireUpdateLock(dir, "cli", {}, dead).ok);
    assert.equal(JSON.parse(fs.readFileSync(lockPath(dir), "utf8")).pid, 200);
  });

  it("Windows: 보호 표시는 OS 잠금이라 다른 프로세스가 열지 못하고, 잡은 프로세스가 끝나면 풀린다(파일을 지우지 않음)", { skip: process.platform !== "win32" && "보호 표시의 OS 잠금은 Windows 전용" }, async () => {
    const dir = path.join(tmp, "updates");
    fs.mkdirSync(dir, { recursive: true });
    const release = takeGuard(dir, env());
    assert.ok(release);
    assert.throws(() => fs.readFileSync(path.join(dir, GUARD_FILE)), /EBUSY|EPERM|EACCES/);
    release();
    assert.ok(fs.existsSync(path.join(dir, GUARD_FILE)));
    // 보호 표시를 잡은 채 끝난 프로세스: OS가 풀어 다시 잡힌다.
    const worker = path.join(tmp, "guard-worker.ts");
    fs.writeFileSync(
      worker,
      [
        `import { takeGuard } from ${JSON.stringify(pathToFileURL(path.resolve("src/update-lock.ts")).href)};`,
        "const g = takeGuard(process.argv[2]!);",
        "console.log(g ? 'held' : 'no');",
        "process.exit(0);",
      ].join("\n"),
    );
    const out = await new Promise<string>((resolve, reject) =>
      execFile(process.execPath, ["--import", "tsx", worker, dir], { cwd: process.cwd() }, (e, stdout) => (e ? reject(e) : resolve(stdout.trim()))),
    );
    assert.equal(out, "held");
    const again = takeGuard(dir, env());
    assert.ok(again);
    again();
  });

  it("같은 버려진 잠금을 여러 프로세스가 동시에 회수해도 하나만 잡는다", async () => {
    const worker = path.join(tmp, "lock-worker.ts");
    fs.writeFileSync(
      worker,
      [
        `import { acquireUpdateLock, processAlive } from ${JSON.stringify(pathToFileURL(path.resolve("src/update-lock.ts")).href)};`,
        "const dir = process.argv[2];",
        "process.stdin.once('data', () => {",
        "  const r = acquireUpdateLock(dir, 'cli', {}, { now: () => new Date(), pid: process.pid, alive: (p) => p !== 999 && processAlive(p) });",
        "  console.log(r.ok ? 'ok' : 'no');",
        "});",
        // 모두 답할 때까지 살아 있는다(끝난 프로세스의 잠금은 버려진 것으로 보므로). 입력이 닫히면 끝난다.
        "console.log('ready');",
      ].join("\n"),
    );
    for (let round = 0; round < 3; round++) {
      const dir = path.join(tmp, `race${round}`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(lockPath(dir), JSON.stringify({ owner: "cli", pid: 999, startedAt: new Date().toISOString() }));
      // Windows: 끝난 프로세스가 남긴 보호 표시 파일(OS 잠금은 이미 풀림)도 있는 채로 동시에 회수한다.
      if (process.platform === "win32") fs.writeFileSync(path.join(dir, GUARD_FILE), JSON.stringify({ pid: 999, token: "예시" }));
      // 느린 PC에서도 겹치게, 모두 켜진 것을 보고 한꺼번에 보낸다.
      const workers = Array.from({ length: 6 }, () => {
        const child = spawn(process.execPath, ["--import", "tsx", worker, dir], { stdio: ["pipe", "pipe", "inherit"] });
        const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
        return { child, line: async () => (await lines.next()).value as string | undefined, ended: once(child, "exit") };
      });
      let outs: (string | undefined)[];
      let codes: unknown[];
      try {
        for (const w of workers) assert.equal(await w.line(), "ready");
        for (const w of workers) w.child.stdin.write("go\n");
        outs = await Promise.all(workers.map((w) => w.line()));
      } finally {
        for (const w of workers) w.child.stdin.end();
        codes = (await Promise.all(workers.map((w) => w.ended))).map(([code]) => code);
      }
      // 모두 답하고 제대로 끝나야 겨룬 것이다. 하나만 잡고 나머지는 물러난다.
      assert.deepEqual([...outs].sort(), ["no", "no", "no", "no", "no", "ok"], `round ${round}: ${outs.join(",")}`);
      assert.deepEqual(codes, [0, 0, 0, 0, 0, 0], `round ${round}`);
      assert.notEqual(JSON.parse(fs.readFileSync(lockPath(dir), "utf8")).pid, 999);
    }
  });

  it("읽을 수 없는 잠금 파일은 잠깐 기다린 뒤에만 버린다", () => {
    const dir = path.join(tmp, "updates");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(lockPath(dir), "{");
    assert.equal(acquireUpdateLock(dir, "cli", {}, env({ now: () => new Date() })).ok, false);
    assert.ok(acquireUpdateLock(dir, "cli", {}, env({ now: () => new Date(Date.now() + 120_000) })).ok);
  });
});

describe("화면에서 업데이트 띄우기", () => {
  it("작업 스케줄러에 SYSTEM 작업을 등록해 시작한다(경로는 환경 변수로)", async () => {
    const fake = fakeRunner(() => undefined);
    await launchUpdateTask(fake.run, { node: "C:\\Program Files\\FoodBankPOS\\updates\\node-runner.exe", cli: "C:\\Program Files\\FoodBankPOS\\app\\server\\dist\\cli.js", workdir: "C:\\ProgramData\\FoodBankPOS" });
    assert.equal(fake.calls.length, 1);
    const c = fake.calls[0]!;
    assert.equal(c.cmd, "powershell.exe");
    const s = script(c);
    assert.match(s, /Register-ScheduledTask/);
    assert.match(s, /-UserId 'SYSTEM'/);
    assert.match(s, /update --yes --from-screen/);
    assert.match(s, /Start-ScheduledTask/);
    assert.ok(!s.includes("Program Files"), "경로는 스크립트에 끼워 넣지 않는다");
    assert.equal(c.opts?.env?.POS_TASK, UPDATE_TASK);
    assert.equal(c.opts?.env?.POS_NODE, "C:\\Program Files\\FoodBankPOS\\updates\\node-runner.exe");
  });

  it("등록에 실패하면 이유 한 줄과 함께 예외", async () => {
    const fake = fakeRunner(() => ({ code: 1, stderr: "Access is denied.\r\n두 번째 줄" }));
    await assert.rejects(launchUpdateTask(fake.run, { node: "n", cli: "c", workdir: "w" }), /업데이트 작업을 띄우지 못했어요: Access is denied\.$/);
  });

  it("Node 사본은 updates 폴더에, 기록 파일 이름에는 시각", () => {
    const node = path.join(tmp, "node.exe");
    fs.writeFileSync(node, "fake node");
    const runner = copyRunnerNode(node, path.join(tmp, "updates"));
    assert.equal(runner, path.join(tmp, "updates", RUNNER_NODE));
    assert.equal(fs.readFileSync(runner, "utf8"), "fake node");
    assert.equal(updateLogName(new Date("2026-12-17T01:02:03.456Z")), "update-2026-12-17T01-02-03-456Z.log");
  });
});

describe("설정: UPDATE_CHECK", () => {
  const env = { DATABASE_URL: "postgres://pos:x@127.0.0.1:5432/pos" };
  it("기본은 켜짐, on/off만", () => {
    assert.equal(loadConfig({ ...env }).updateCheck, true);
    assert.equal(loadConfig({ ...env, UPDATE_CHECK: "OFF" }).updateCheck, false);
    assert.equal(loadConfig({ ...env, UPDATE_CHECK: " on " }).updateCheck, true);
    assert.throws(() => loadConfig({ ...env, UPDATE_CHECK: "maybe" }), ConfigError);
  });
});

describe("화면 업데이트 작업이 넘겨받기 전에 끝남", () => {
  const at = "2026-12-17T01:00:00.000Z";
  const queued: UpdateStatus = { state: "queued", from: "0.1.0", to: "0.2.0", startedAt: at };

  it("queued 그대로면 화면 잠금을 넘겨받아 놓고 실패로 기록한다", () => {
    const dir = path.join(tmp, "updates");
    assert.ok(acquireUpdateLock(dir, "screen").ok);
    assert.ok(writeStatus(dir, queued));
    finishQueued(dir, queued, () => new Date("2026-12-17T01:01:00.000Z"));
    const s = readStatus(dir)!;
    assert.equal(s.state, "done");
    assert.equal(s.ok, false);
    assert.equal(s.to, "0.2.0");
    assert.equal(fs.existsSync(lockPath(dir)), false);
  });

  it("업데이트가 이미 기록을 바꿨거나 다른 업데이트가 잠금을 잡고 있으면 건드리지 않는다", () => {
    const dir = path.join(tmp, "updates");
    assert.ok(writeStatus(dir, { ...queued, state: "done", ok: true, finishedAt: at }));
    finishQueued(dir, queued);
    assert.equal(readStatus(dir)!.ok, true);

    assert.ok(writeStatus(dir, queued));
    const other = acquireUpdateLock(dir, "cli");
    assert.ok(other.ok);
    finishQueued(dir, queued);
    assert.equal(readStatus(dir)!.state, "queued");
    other.release();
  });
});

describe("화면 업데이트 작업 전체 감싸기", () => {
  const queued: UpdateStatus = { state: "queued", from: "0.1.0", to: "0.2.0", startedAt: "2026-12-17T01:00:00.000Z" };

  it("시작 직후(기록 파일 열기·설정 읽기) 예외로 끝나도 실패를 남기고 화면 잠금을 놓아 바로 다시 할 수 있다", async () => {
    const dir = path.join(tmp, "updates");
    assert.ok(acquireUpdateLock(dir, "screen").ok);
    assert.ok(writeStatus(dir, queued));
    await assert.rejects(
      withQueuedCleanup(dir, async () => {
        throw Object.assign(new Error("ENOSPC: no space left on device(예시)"), { code: "ENOSPC" });
      }),
      /ENOSPC/,
    );
    const s = readStatus(dir)!;
    assert.equal(s.state, "done");
    assert.equal(s.ok, false);
    assert.equal(inProgress(s, new Date()), false);
    assert.equal(fs.existsSync(lockPath(dir)), false);
    const again = acquireUpdateLock(dir, "screen");
    assert.ok(again.ok);
    again.release();
  });

  it("업데이트가 결과를 이미 썼으면 그대로 두고 결과 코드를 돌려준다", async () => {
    const dir = path.join(tmp, "updates");
    assert.ok(writeStatus(dir, queued));
    const done: UpdateStatus = { ...queued, state: "done", ok: true, finishedAt: "2026-12-17T01:05:00.000Z" };
    assert.equal(await withQueuedCleanup(dir, async () => (writeStatus(dir, done), 0)), 0);
    assert.equal(readStatus(dir)!.ok, true);
  });
});

describe("터미널 pos update의 Node 사본 폴더 치우기", () => {
  it("한 시간 넘은 run-<숫자> 폴더만 지우고 지금 쓰는 폴더와 다른 파일은 남긴다", () => {
    const dir = path.join(tmp, "updates");
    const mk = (name: string, ageMs: number) => {
      const p = path.join(dir, name);
      fs.mkdirSync(p, { recursive: true });
      fs.writeFileSync(path.join(p, RUNNER_NODE), "x");
      const t = new Date(Date.now() - ageMs);
      fs.utimesSync(p, t, t);
      return p;
    };
    const old = mk("run-123", RUN_DIR_KEEP_MS + 60_000);
    const mine = mk("run-456", RUN_DIR_KEEP_MS + 60_000);
    const fresh = mk("run-789", 1_000);
    const other = mk("backups-run-1", RUN_DIR_KEEP_MS + 60_000);
    fs.writeFileSync(path.join(dir, "FoodBankPOS-Setup-0.1.0.exe"), "x");
    assert.equal(pruneRunnerDirs(dir, mine), 1);
    assert.equal(fs.existsSync(old), false);
    assert.ok(fs.existsSync(mine));
    assert.ok(fs.existsSync(fresh));
    assert.ok(fs.existsSync(other));
    assert.ok(fs.existsSync(path.join(dir, "FoodBankPOS-Setup-0.1.0.exe")));
    assert.equal(pruneRunnerDirs(path.join(tmp, "없음"), mine), 0);
  });
});

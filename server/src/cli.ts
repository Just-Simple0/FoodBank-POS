#!/usr/bin/env node
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parse as parseConnectionString } from "pg-connection-string";
import { AccessHub } from "./access-hub.js";
import { afterRestore } from "./after-restore.js";
import { createApp } from "./app.js";
import { runBackup, startBackupSchedule } from "./auto-backup.js";
import { BackupDecryptError, createDecryptor, pgDumpSource } from "./backup.js";
import { ConfigError, loadConfig, type Config } from "./config.js";
import { clearPastCounter } from "./counter-store.js";
import { createPool, safeError } from "./db.js";
import { listenIpv6, syncLocalPortNotice } from "./local-port.js";
import { createManager, listManagers, managerHint, ManagerError, resetManagerPin } from "./manager.js";
import { migrate, newerDbProblem, pendingMigrations } from "./migrate.js";
import { dropFirewallRule, serviceInstall, serviceStatus, serviceUninstall, APP_SERVICE, type ServiceDeps } from "./ops/service.js";
import { provisionDatabase, runSetup, setupThenService } from "./ops/setup.js";
import { prepareMainPc } from "./ops/main-pc.js";
import { openAppDb } from "./ops/app-db.js";
import { publicDesktop, refreshAppLink } from "./ops/desktop-link.js";
import { runInstaller } from "./ops/installer-steps.js";
import { runInTurn, takeSetupTurn, TURN_FILE } from "./ops/setup-turn.js";
import { finishPublic, localUrl, publicAnswers, publicSettings } from "./ops/public-setup.js";
import { downloadInstaller, keptInstaller, pruneInstallers } from "./ops/installer-download.js";
import { appHosts, dataLayout, exe, installPaths, listeningOnAny, portInUse, spawnRunner, isElevated, readEnvFile, setEnvValue, startService, stopService, waitForHealth, type InstallPaths } from "./ops/system.js";
import { DEFAULT_RELEASES_URL, fetchLatestVersion, resumeUpdate, runUpdate, type UpdateDeps, type UpdateStatus } from "./ops/update.js";
import { restoreIfNewer } from "./ops/update-db.js";
import { journalStore, readJournal, settleInterrupted } from "./ops/update-resume.js";
import { copyRunnerNode, launchUpdateTask, pruneRunnerDirs, samePath, updateLogName, withQueuedCleanup } from "./ops/update-launch.js";
import { notify } from "./access.js";
import { addressFile, closeOurFunnel, fileAddressStore, PublicAccess } from "./public-access.js";
import { publicServer } from "./public-server.js";
import { UpdateBusyError, UpdateChecker, type UpdateControl } from "./update-check.js";
import { acquireUpdateLock, updateLocked } from "./update-lock.js";
import { readStatus, writeStatus } from "./update-status.js";
import { checkExportDir, issueLine, LegacyImportError } from "./legacy/data.js";
import { isDemoExport, isFakeExport, writeDemoExport, writeFakeExport } from "./legacy/fake.js";
import { demoConfirmProblem, demoInstallProblem, installedDatabaseUrl, practiceProblem, testInstallMarked } from "./legacy/practice.js";
import { importLegacy } from "./legacy/import.js";
import { verifyLegacy } from "./legacy/verify.js";
import { createPrivateDir, PrivateFileError, publishNoOverwrite, sealPrivateFile } from "./private-file.js";
import { runRetentionChecks } from "./retention.js";
import { funnelOpen, readFunnelConfig } from "./tailscale/funnel.js";
import { cliExec, defaultTailscaleBin, findTailscaleExe } from "./tailscale/self.js";

const cliFile = fileURLToPath(import.meta.url);
const here = path.dirname(cliFile);
/** .exe 설치 폴더. 지금 도는 cli.js의 위치로 정한다(설치 파일로 깐 곳이 아니면 null). */
const install = (): InstallPaths | null => installPaths(cliFile);
/** server/dist(또는 src)에서 본 web/dist. */
const defaultWebDir = path.resolve(here, "..", "..", "web", "dist");

/** server/package.json의 버전. */
function appVersion(): string {
  try {
    const v = (JSON.parse(fs.readFileSync(path.resolve(here, "..", "package.json"), "utf8")) as { version?: unknown }).version;
    return typeof v === "string" ? v : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

const HELP = `pos <명령>

메인 PC 설치·운영(관리자 권한 PowerShell, 자세한 순서는 docs/install.md)
  setup [--name <첫 책임자 이름>] [--backup-dir <폴더>] [--pg-port <번호>] [--port <번호>] [--service] [--test-install]
                                처음 한 번: 데이터 폴더·DB·설정 파일(pos.env)·첫 책임자(PIN은 물어봄)
                                (--service: 끝나면 이어서 서비스 등록, --test-install: 개발자 확인용 시험 설치로 표시)
  prepare                       메인 PC 준비 확인: 절전 끄기, Tailscale 설치·로그인·Run unattended, MagicDNS·HTTPS 인증서, 로그인 만료 끄기,
                                설치한 PC면 다른 PC에서도 쓸지(이미 된 것은 건너뜀. setup을 창에서 하면 먼저 물어봄)
  public-access on|off          다른 PC에서 쓰는 앱 주소를 열거나 닫기(닫으면 이 PC에서만 씀)
  service install|status|uninstall
                                PostgreSQL과 앱을 Windows 서비스로 등록·상태 보기·등록 지우기
  update [--check] [--yes]      새 버전 확인 → 백업 → 새 버전 설치 파일 실행 → 구조 변경 → 다시 시작
  backup                        지금 바로 백업(자동 백업과 같은 폴더·암호)

앱
  start                         API 서버 시작(마이그레이션이 남아 있으면 시작하지 않음)
  migrate                       DB 구조 변경 적용
  create-manager --name <이름>   책임자 만들기(PIN은 물어봄. 창이 아니면 표준 입력의 첫 줄)
  check-manager                 들어갈 수 있는 책임자(PIN 있음)가 있는지 보기
  reset-pin [--id <번호>]        책임자에게 임시 PIN을 만들어 한 번 보여 줌(PIN을 잊었거나 잠겼을 때. 번호를 빼면 물어봄)
  after-restore                 백업을 되살린 뒤 앱을 켜기 전에: DB 구조를 맞추고, 메인 PC 말고 모든 PC를 중지하고,
                                등록 링크와 열린 세션을 끝냄(순서는 docs/install.md의 '백업 되살리기')
  decrypt-backup <백업 파일> [<풀어 낼 파일>]
                                백업(.posbak)을 암호로 풀어 pg_restore용 파일로 만들기
                                (암호는 물어봄. POS_BACKUP_PASSWORD로도 줄 수 있음)

예전 앱 데이터 옮기기(메인 PC에서, 자세한 순서는 docs/migration.md)
  import-legacy <내보낸 폴더> [--report <파일>] [--practice | --demo]
                                예전 앱 내보내기를 새로 만든 DB에 넣기(한 트랜잭션, 이미 데이터가 있으면 멈춤)
                                가짜 내보내기는 --practice를 붙여야 넣음(연습용 DB에만)
                                시험용 합성 데이터는 --demo로 시험 설치(--test-install)의 DB에만 넣음(DB 이름을 입력해 확인)
  verify-legacy <내보낸 폴더> [--sample <수>]
                                넣은 뒤 건수·합계·표본을 내보낸 파일과 맞춰 보기
  legacy-fake <폴더> [--demo]    연습용 가짜 내보내기 폴더 만들기(실제 데이터 아님)
                                --demo: 화면을 두루 볼 시험용 합성 데이터(고객 150명, 여섯 달 치 제공 기록)

  version                       버전
  help                          이 안내

설정 파일: POS_ENV_FILE, 없으면 지금 폴더의 .env, 그것도 없으면(Windows) %ProgramData%\\FoodBankPOS\\pos.env.
설정 이름은 .env.example을 보세요.`;

/** 정리 알림 확인 간격. 시작 1분 뒤 한 번, 그다음 6시간마다. 알림만 남기고, 지우는 것은 창구의 지난 날 메모뿐이다. */
const RETENTION_FIRST_MS = 60_000;
const RETENTION_EVERY_MS = 6 * 3600_000;

/** 화면에 보이지 않게 암호를 묻는다(터미널이 아니면 한 줄을 읽는다). */
async function askHidden(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString("utf8").split(/\r?\n/)[0] ?? "";
  }
  process.stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const done = (err?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stdout.write("\n");
      if (err) reject(err);
      else resolve(value);
    };
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n") return done();
        if (c === "\u0003") return done(new Error("취소했어요."));
        if (c === "\u007f" || c === "\b") value = value.slice(0, -1);
        else value += c;
      }
    };
    stdin.on("data", onData);
  });
}

/** 한 줄을 묻는다. 터미널이 아니면 null(묻지 않음). */
function lineAsker(): ((q: string) => Promise<string>) | null {
  if (!process.stdin.isTTY) return null;
  return async (q: string) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await rl.question(q);
    } finally {
      rl.close();
    }
  };
}

/** 표준 입력에서 한 줄을 읽는다(창에서 입력하거나 파이프로 넘긴 값). 입력이 끝났으면 null. */
async function readLine(): Promise<string | null> {
  const rl = createInterface({ input: process.stdin, terminal: false });
  try {
    for await (const line of rl) return line;
    return null;
  } finally {
    rl.close();
  }
}

/**
 * 설정 파일 위치: POS_ENV_FILE → (Windows, pos setup을 한 PC) %ProgramData%\FoodBankPOS\pos.env → 지금 폴더의 .env.
 * 설치한 PC에서는 어느 폴더에서 실행하든 설치 설정을 쓴다(엉뚱한 .env를 집어 오지 않게).
 */
function envFilePath(): string {
  if (process.env.POS_ENV_FILE) return process.env.POS_ENV_FILE;
  if (process.platform === "win32" && fs.existsSync(dataLayout().dir)) return dataLayout().envFile;
  return path.resolve(".env");
}

/** 설정 파일을 읽는다. 관리자 권한이 없어 못 읽으면 알려 주고 false. */
function loadEnv(file: string): boolean {
  try {
    if (fs.existsSync(file)) process.loadEnvFile(file);
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "EACCES" && code !== "EPERM") throw e;
    console.error(`설정 파일을 읽을 권한이 없어요: ${file}`);
    console.error("관리자 권한 PowerShell에서 다시 실행하세요.");
    return false;
  }
}

const log = (m: string) => console.log(m);
const errLog = (m: string) => console.error(m);

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const tailscaleExe = () => process.env.TAILSCALE_BIN?.trim() || findTailscaleExe();

/** 메인 PC 준비를 돌리고 남은 일을 돌려준다. 예상 못 한 오류가 나도 던지지 않는다(설치를 막지 않게). */
async function runPrepare(ask: (q: string) => Promise<string>): Promise<string[]> {
  try {
    return await prepareMainPc({ run: spawnRunner, log, ask, findTailscale: tailscaleExe, exec: cliExec, sleep: wait });
  } catch (e) {
    errLog(`메인 PC 준비 확인이 도중에 멈췄어요: ${e instanceof Error ? e.message : String(e)}`);
    return ["메인 PC 준비 확인"];
  }
}

/** 남은 일을 보여 준다. 다 됐으면 true. */
function showLeft(items: string[]): boolean {
  const left = [...new Set(items)];
  log("");
  if (left.length) {
    log("아직 남은 일이 있어요:");
    for (const l of left) log(`  - ${l}`);
    log("나중에 관리자 권한 PowerShell에서 pos prepare를 하면 남은 것만 이어서 해요.");
  } else log("메인 PC 준비가 다 됐어요.");
  log("");
  return left.length === 0;
}

/** 설정 파일의 PUBLIC_ACCESS를 바꾸고 앱 서비스를 다시 시작한다. 됐으면 null, 아니면 까닭. */
async function setPublicAccess(on: boolean): Promise<string | null> {
  const file = dataLayout().envFile;
  try {
    setEnvValue(file, "PUBLIC_ACCESS", on ? "on" : "off");
  } catch (e) {
    return `설정 파일을 바꾸지 못했어요(${file}): ${e instanceof Error ? e.message : String(e)}`;
  }
  if ((await stopService(spawnRunner, APP_SERVICE)) && (await startService(spawnRunner, APP_SERVICE))) return null;
  return `설정은 바꿨지만 앱을 다시 시작하지 못했어요. Restart-Service ${APP_SERVICE}를 하세요.`;
}

/** 설치가 끝난 PC에서 다른 PC에서도 쓸지 묻고 이어서 한다(창에서만). 남은 일을 돌려준다. 아직 설정하지 않은 PC면 아무것도 하지 않는다. */
async function runPublic(ask: (q: string) => Promise<string>): Promise<string[]> {
  const L = dataLayout();
  const bin = tailscaleExe();
  if (!bin || !fs.existsSync(L.envFile)) return [];
  try {
    return await finishPublic({
      log,
      ask,
      sleep: wait,
      exec: cliExec(bin),
      open: async (url) => void (await spawnRunner("explorer.exe", [url])),
      settings: publicSettings(readEnvFile(L.envFile)),
      turnOn: () => setPublicAccess(true),
      answers: publicAnswers,
    });
  } catch (e) {
    errLog(`다른 PC에서 쓸 앱 주소를 열다가 멈췄어요: ${e instanceof Error ? e.message : String(e)}`);
    return ["다른 PC에서 쓸 앱 주소 열기(pos prepare)"];
  }
}

/** 처음 설정과 서비스 등록의 차례. .exe로 깐 PC가 아니면 겹칠 마법사가 없으므로 늘 바로 준다. */
function setupTurn(): (() => void) | null {
  const root = install()?.root;
  return root ? takeSetupTurn(path.join(root, TURN_FILE)) : () => undefined;
}
const inTurn = (work: () => Promise<number>) => runInTurn(setupTurn, errLog, work);

/** pos setup. */
async function setupCommand(rest: string[]): Promise<number> {
  const { values } = parseArgs({
    args: rest,
    options: {
      name: { type: "string" },
      "backup-dir": { type: "string" },
      "pg-port": { type: "string" },
      port: { type: "string" },
      service: { type: "boolean" },
      // 개발자가 직접 확인해 보는 PC: pos.env에 시험 설치 표시를 남긴다(이 설치에만 시험용 합성 데이터를 넣을 수 있다).
      "test-install": { type: "boolean" },
    },
  });
  const ask = lineAsker();
  // 답할 사람이 창을 보고 있을 때만 메인 PC 준비를 묻는다(CI·스크립트로 돌리면 묻지도 바꾸지도 않는다).
  const guide = process.stdout.isTTY ? ask : null;
  let left: string[] = [];
  let code = await runSetup(
    {
      name: values.name,
      backupDir: values["backup-dir"],
      pgPort: values["pg-port"] ? Number(values["pg-port"]) : undefined,
      appPort: values.port ? Number(values.port) : undefined,
      testInstall: values["test-install"],
    },
    {
      install: install(),
      run: spawnRunner,
      log,
      err: errLog,
      platform: process.platform,
      env: process.env,
      ask,
      askHidden: ask ? askHidden : undefined,
      prepare: guide
        ? async () => {
            left = await runPrepare(guide);
            showLeft(left);
          }
        : undefined,
      portInUse: (port) => portInUse(port),
      provision: provisionDatabase,
      prepareApp: async (url, m) => {
        const pool = createPool(url);
        try {
          const applied = await migrate(pool);
          log(`DB 구조 적용: ${applied.join(", ")}`);
          await createManager(pool, m.name, m.pin);
        } finally {
          await pool.end();
        }
      },
      now: () => new Date(),
    },
  );
  if (code === 0 && values.service) {
    log("");
    log("이어서 서비스 등록…");
    code = await setupThenService(code, () => serviceInstall(serviceDeps()), errLog);
    if (code === 0 && guide) showLeft([...left, ...(await runPublic(guide))]);
  }
  return code;
}

/** 설치 마법사가 창 없이 띄운 도우미. 이 프로세스에는 보여 줄 창이 없다. */
function installerCommand(args: string[], pin: string | undefined): Promise<number> {
  return runInstaller(args, {
    run: spawnRunner,
    platform: process.platform,
    env: process.env,
    install: install(),
    findTailscale: tailscaleExe,
    exec: cliExec,
    sleep: wait,
    now: () => new Date(),
    portInUse: (port) => portInUse(port),
    provision: provisionDatabase,
    takeTurn: setupTurn,
    openDb: openAppDb,
    waitForHealth: (port, ms, host) => waitForHealth(port, ms, fetch, host),
    answers: publicAnswers,
    desktop: publicDesktop(process.env, process.platform, process.cwd()),
    pin,
    onCrash: (handler) => {
      const last = (e: unknown) => void handler(e).finally(() => process.exit(1));
      process.once("uncaughtException", last);
      process.once("unhandledRejection", last);
    },
  });
}

function serviceDeps(): ServiceDeps {
  return {
    install: install(),
    run: spawnRunner,
    log,
    err: errLog,
    platform: process.platform,
    env: process.env,
    waitForHealth: (port, ms, host) => waitForHealth(port, ms, fetch, host),
    closeFunnel: async (publicPort) => {
      const bin = tailscaleExe();
      return bin ? closeOurFunnel(cliExec(bin), publicPort, fileAddressStore(addressFile(dataLayout().envFile))) : "none";
    },
    lastBackup: async () => {
      const file = dataLayout().envFile;
      if (!fs.existsSync(file)) return null;
      process.loadEnvFile(file);
      const pool = createPool(loadConfig().databaseUrl);
      try {
        const { rows } = await pool.query<{ started_at: Date; ok: boolean | null; reason: string | null }>(
          "SELECT started_at, ok, reason FROM backup_runs WHERE kind = 'nightly' ORDER BY started_at DESC LIMIT 1",
        );
        const r = rows[0];
        if (!r) return "마지막 자동 백업: 아직 없음";
        const at = r.started_at.toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
        return `마지막 자동 백업: ${at} ${r.ok ? "성공" : r.ok === false ? `실패(${r.reason})` : "끝나지 않음"}`;
      } finally {
        await pool.end();
      }
    },
  };
}

/** pg_restore에 넘길 접속 인자(암호 없이). */
/** DB에 접속되는지 잠깐 기다리며 확인한다(PostgreSQL을 다시 켠 직후). */
async function waitForDb(pool: ReturnType<typeof createPool>, tries = 15): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    try {
      await pool.query("SELECT 1");
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  return false;
}

function restoreArgs(databaseUrl: string): string {
  const cs = parseConnectionString(databaseUrl);
  return [`-h ${cs.host ?? "127.0.0.1"}`, `-p ${cs.port ?? "5432"}`, cs.user ? `-U ${cs.user}` : "", `-d ${cs.database ?? ""}`].filter(Boolean).join(" ");
}

function backupTarget(config: Config) {
  return config.backup ? { dir: config.backup.dir, password: config.backup.password } : null;
}

async function decryptBackup(rest: string[]): Promise<number> {
  const [input, outArg] = rest;
  if (!input) {
    console.error("사용법: pos decrypt-backup <백업 파일> [<풀어 낼 파일>]");
    return 2;
  }
  if (!fs.existsSync(input)) {
    console.error(`백업 파일이 없어요: ${input}`);
    return 1;
  }
  const out = outArg ?? input.replace(/\.posbak$/i, "") + ".dump";
  if (fs.existsSync(out)) {
    console.error(`이미 있는 파일이라 덮어쓰지 않아요: ${out}`);
    return 1;
  }
  // 암호는 설정 파일이 아니라 이 명령을 부를 때만 받는다(main이 설정 파일을 읽기 전에 부른다).
  const password = process.env.POS_BACKUP_PASSWORD ?? (await askHidden("백업 암호: "));
  // 인증 태그를 확인하기 전 내용은 본인만 쓰는 임시 폴더 안에 풀고, 다 확인한 뒤에만 이름을 붙인다.
  let dir: string | null = null;
  try {
    dir = createPrivateDir(path.dirname(path.resolve(out)));
    const tmp = path.join(dir, "restore.part");
    await pipeline(fs.createReadStream(input), createDecryptor(password), fs.createWriteStream(tmp, { flags: "wx", mode: 0o600 }));
    sealPrivateFile(tmp);
    publishNoOverwrite(tmp, out);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (err instanceof BackupDecryptError) console.error(err.message);
    else if (err instanceof PrivateFileError) {
      console.error(err.message);
      if (err.detail) console.error(`  자세히: ${err.detail}`);
    }
    else if (code === "EEXIST") console.error(`이미 있는 파일이라 덮어쓰지 않아요: ${out}`);
    else if (code === "ENOENT") console.error(`풀어 낼 폴더가 없어요: ${path.dirname(path.resolve(out))}`);
    else throw err;
    return 1;
  } finally {
    // 확인되지 않은 내용이 남지 않게, 이 명령이 만든 임시 폴더만 지운다.
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`풀었어요: ${out}`);
  console.log("되살리는 순서는 docs/install.md의 '백업 되살리기'를 보세요. 핵심은:");
  console.log(`  pg_restore --single-transaction --exit-on-error --no-owner -d <DB 이름> "${out}"`);
  console.log("  그다음 앱을 켜기 전에 pos after-restore를 꼭 하세요.");
  console.log("풀어 낸 파일에는 고객 정보가 암호 없이 들어 있어요. 다 쓰면 지우세요.");
  return 0;
}

/** import-legacy, verify-legacy. 결과에는 개수·새 DB 번호만 있고 개인정보는 없다. */
async function legacyCommand(
  cmd: "import-legacy" | "verify-legacy",
  rest: string[],
  pool: ReturnType<typeof createPool>,
  dbUrlFromShell: boolean,
  envFile: string,
): Promise<number> {
  const usage = cmd === "import-legacy" ? "사용법: pos import-legacy <내보낸 폴더> [--report <파일>] [--practice | --demo]" : "사용법: pos verify-legacy <내보낸 폴더> [--sample <수>]";
  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options:
        cmd === "import-legacy"
          ? { report: { type: "string" }, practice: { type: "boolean" }, demo: { type: "boolean" } }
          : { sample: { type: "string" } },
    });
  } catch (e) {
    console.error((e as Error).message);
    console.error(usage);
    return 2;
  }
  const values = parsed.values as { report?: string; practice?: boolean; demo?: boolean; sample?: string };
  const { positionals } = parsed;
  const dir = positionals[0];
  if (!dir || positionals.length > 1) {
    console.error(usage);
    return 2;
  }
  if ((await pendingMigrations(pool)).length) {
    console.error("먼저 pos migrate를 실행하세요.");
    return 1;
  }
  const exportDir = path.resolve(dir);
  try {
    if (cmd === "verify-legacy") {
      const sample = values.sample === undefined ? 30 : Number(values.sample);
      if (!Number.isInteger(sample) || sample < 0) {
        console.error("--sample은 0 이상의 정수예요.");
        return 2;
      }
      const checks = await verifyLegacy(pool, exportDir, { sample, now: new Date() });
      for (const c of checks) console.log(`${c.ok ? "맞음" : c.info ? "참고" : "다름"}  ${c.name}  ${c.detail}`);
      const bad = checks.filter((c) => !c.ok && !c.info).length;
      console.log(bad ? `\n다른 항목 ${bad}개. docs/migration.md의 '맞춰 보기'를 보세요.` : "\n모두 맞아요.");
      return bad ? 1 : 0;
    }
    // 가짜 내보내기를 실제 DB에 넣으면 되돌릴 수 없고(백업 되살리기뿐) 실제 이전도 막힌다. 연습할 때만 --practice로.
    checkExportDir(exportDir);
    const fake = isFakeExport(exportDir);
    const demo = isDemoExport(exportDir);
    if (values.practice && values.demo) {
      console.error("--practice와 --demo는 함께 쓰지 않아요.");
      return 2;
    }
    if (values.demo && !demo) {
      console.error("--demo는 pos legacy-fake --demo로 만든 시험용 합성 데이터에만 써요.");
      return 2;
    }
    if (fake && !values.practice && !values.demo) {
      console.error(
        demo
          ? "시험용 합성 데이터예요. 시험 PC의 설치 DB에 넣으려면 --demo를, 연습용 DB에 넣으려면 --practice를 붙이세요."
          : "가짜(연습용) 내보내기예요. 버려도 되는 연습용 DB에 넣을 때만 --practice를 붙이세요.",
      );
      return 1;
    }
    if (!fake && values.practice) {
      console.error("--practice는 pos legacy-fake로 만든 가짜 내보내기에만 써요.");
      return 2;
    }
    if (values.demo) {
      // 시험 설치와 실제 설치는 DB 이름이 같아(빈 실제 서버도 조건이 같다) 설치할 때 켠 시험 설치 표시부터 본다. 보고서 파일을 만들기 전에.
      const notTest = demoInstallProblem({ fromShell: dbUrlFromShell, marked: testInstallMarked(envFile) });
      if (notTest) {
        console.error(notTest);
        return 1;
      }
      // 설치 DB에 넣으면 되돌릴 수 없다(프로그램과 데이터 폴더를 지우고 다시 설치하거나 백업 되살리기). 시험 PC인지 DB 이름을 직접 입력해 확인받는다.
      const { rows } = await pool.query<{ db: string }>("SELECT current_database() AS db");
      const dbName = rows[0]!.db;
      console.error(`DB ${dbName}에 시험용 합성 데이터(가짜 고객·상품·제공 기록)를 넣어요.`);
      console.error("실제 메인 PC라면 여기서 멈추세요. 넣은 뒤에는 이 DB로 실제 이전을 할 수 없고, 지우려면 다시 설치해야 해요(docs/try-on-windows.md).");
      process.stderr.write(`계속하려면 DB 이름(${dbName})을 입력하세요: `);
      const problem = demoConfirmProblem({ dbName, typed: await readLine() });
      if (problem) {
        console.error(problem);
        return 1;
      }
    }
    if (values.practice) {
      // 쓰기 전에(보고서 파일도 만들기 전에) 대상 DB가 버려도 되는 연습용 DB인지 확인한다.
      const { rows } = await pool.query<{ db: string }>("SELECT current_database() AS db");
      const problem = practiceProblem({
        fromShell: dbUrlFromShell,
        dbName: rows[0]!.db,
        installedUrl: installedDatabaseUrl(dataLayout().envFile),
      });
      if (problem) {
        console.error(problem);
        return 1;
      }
    }
    // 보고서 파일을 먼저 만들어 둔다. 옮긴 뒤에 파일을 만들 수 없으면 다시 옮길 수도 없어 보고서를 잃는다.
    const reportFile = path.resolve(values.report ?? "legacy-import-report.json");
    let fd: number;
    try {
      fd = fs.openSync(reportFile, "wx", 0o600);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EEXIST") {
        const empty = fs.statSync(reportFile).size === 0;
        console.error(`보고서 파일이 이미 있어 덮어쓰지 않아요: ${reportFile}`);
        if (empty) {
          console.error(
            "빈 파일이에요. 옮기기가 도중에 멈춘 것이라 DB에 들어갔는지는 이 파일로 알 수 없어요. " +
              `먼저 pos verify-legacy "${exportDir}" 로 DB를 확인하세요. ` +
              "아무것도 들어가지 않았으면 이 파일을 지우고 다시 하세요(이미 들어간 DB에는 넣기가 거부돼요).",
          );
        }
      } else {
        console.error(`보고서 파일을 만들 수 없어요(${code ?? "오류"}): ${reportFile}`);
      }
      return 1;
    }
    let result: Awaited<ReturnType<typeof importLegacy>>;
    try {
      result = await importLegacy(pool, exportDir, new Date());
    } catch (e) {
      fs.closeSync(fd);
      fs.rmSync(reportFile, { force: true });
      throw e;
    }
    const reportText = JSON.stringify(result, null, 2) + "\n";
    let reportSaved = true;
    try {
      fs.writeSync(fd, reportText);
    } catch (e) {
      reportSaved = false;
      console.error(`옮기기는 끝났지만 보고서를 쓰지 못했어요(${(e as NodeJS.ErrnoException).code ?? "오류"}). 아래에 보고서를 그대로 보여 줘요(개인정보 없음).`);
      console.log(reportText);
    } finally {
      fs.closeSync(fd);
    }
    const n = (k: string) => result.counts[k] ?? 0;
    console.log(
      `넣었어요: 고객 ${n("customers")}, 상품 ${n("products")}, 제공 ${n("provisions")}, 방문 ${n("visits.from_visits") + n("visits.from_customer_map") + n("visits.from_provisions")}, ` +
        `예전 계정 ${n("users")}, 승인 요청 ${n("approvals")}(모두 취소됨으로), 기록 ${n("audit_logs.from_customerLogs") + n("audit_logs.from_adminActions")}`,
    );
    const issues = Object.entries(result.issues);
    if (issues.length) {
      console.log("확인할 것(새 DB 번호나 파일 줄 번호는 보고서에):");
      for (const [k, v] of issues) console.log(`  ${issueLine(k, v.count)}`);
    }
    if (result.unknownFiles.length) console.log(`옮기지 않은 모르는 컬렉션: ${result.unknownFiles.join(", ")}`);
    if (reportSaved) console.log(`보고서: ${reportFile} (개수와 번호만 있고 이름·전화 같은 개인정보는 없어요)`);
    console.log("다음: pos verify-legacy로 맞춰 보세요.");
    return 0;
  } catch (e) {
    if (e instanceof LegacyImportError) {
      console.error(e.message);
      return 1;
    }
    throw e;
  }
}

/** create-manager, reset-pin. 설정 파일(관리자만 읽음)이 있어야 하므로 메인 PC의 관리자만 할 수 있다. */
async function managerCommand(cmd: "create-manager" | "reset-pin", rest: string[], pool: ReturnType<typeof createPool>): Promise<number> {
  let values: { name?: string; id?: string } | null = null;
  try {
    values = parseArgs({ args: rest, options: cmd === "create-manager" ? { name: { type: "string" } } : { id: { type: "string" } } }).values;
  } catch {
    // 아래에서 사용법을 보인다.
  }
  if (!values || (cmd === "create-manager" && !values.name?.trim())) {
    console.error(cmd === "create-manager" ? "사용법: pos create-manager --name <이름>" : "사용법: pos reset-pin [--id <번호>]");
    return 2;
  }
  if ((await pendingMigrations(pool)).length) {
    console.error("먼저 pos migrate를 실행하세요.");
    return 1;
  }
  try {
    if (cmd === "create-manager") {
      const pin = (await askHidden("PIN(숫자 6자리): ")).trim();
      if (process.stdin.isTTY && (await askHidden("한 번 더: ")).trim() !== pin) {
        console.error("두 번 넣은 PIN이 달라요. 아무것도 만들지 않았어요.");
        return 1;
      }
      await createManager(pool, values.name!, pin);
      console.log("책임자를 만들었어요. 메인 PC의 화면에서 이름을 고르고 PIN을 넣으세요.");
      return 0;
    }
    const managers = await listManagers(pool);
    if (!managers.length) {
      console.error("사용 중인 책임자가 없어요. pos create-manager로 만드세요.");
      return 1;
    }
    let chosen = values.id?.trim();
    if (!chosen) {
      console.log("사용 중인 책임자:");
      for (const m of managers) console.log(`  ${m.id}  ${m.name}${m.locked ? " (잠김)" : m.hasPin ? "" : " (PIN 없음)"}`);
      const ask = lineAsker();
      if (!ask) {
        console.error("pos reset-pin --id <번호>로 고르세요.");
        return 2;
      }
      chosen = (await ask("임시 PIN을 줄 책임자의 번호: ")).trim();
    }
    const who = managers.find((m) => String(m.id) === chosen);
    if (!who) {
      console.error("그 번호의 책임자가 없어요.");
      return 1;
    }
    const pin = await resetManagerPin(pool, who.id);
    console.log(`${who.name}님의 임시 PIN: ${pin}`);
    console.log("지금만 보여요. 처음 들어가면 자기 PIN으로 바꾸게 돼요.");
    return 0;
  } catch (e) {
    if (!(e instanceof ManagerError)) throw e;
    console.error(e.message);
    return 1;
  }
}

/**
 * pos start가 책임자 화면에 넘기는 업데이트 도구.
 * .exe로 설치한 메인 PC(Windows)에서만 화면에서 업데이트를 띄울 수 있다. 그 밖(개발 PC 등)은 버튼 대신 안내만 보인다.
 */
/** 그 폴더가 있는 디스크의 빈 곳. 모르면 null. */
function freeBytes(dir: string | undefined): number | null {
  if (!dir) return null;
  try {
    const s = fs.statfsSync(dir);
    return s.bavail * s.bsize;
  } catch {
    return null;
  }
}

function updateControl(): UpdateControl {
  const g = install();
  const L = dataLayout();
  const current = appVersion();
  return {
    current,
    mode: process.platform === "win32" && g ? "screen" : "unavailable",
    latest: () => fetchLatestVersion(fetch, process.env.POS_RELEASES_URL?.trim() || DEFAULT_RELEASES_URL),
    readStatus: () => readStatus(L.updates),
    busy: () => updateLocked(L.updates),
    launch: async (to) => {
      if (!g) throw new Error("설치 파일로 깐 메인 PC가 아니에요.");
      // 화면·터미널 공통 잠금을 먼저 잡는다. 띄운 작업(pos update --from-screen)이 넘겨받는다.
      const lock = acquireUpdateLock(L.updates, "screen");
      if (!lock.ok) throw new UpdateBusyError();
      const startedAt = new Date().toISOString();
      if (!writeStatus(L.updates, { state: "queued", from: current, to, startedAt })) {
        lock.release();
        throw new Error("업데이트 상태 파일을 쓰지 못했어요.");
      }
      try {
        // 설치 파일이 node\node.exe를 바꿀 수 있게 업데이트는 사본으로 돈다.
        const runner = copyRunnerNode(g.node, g.updates);
        await launchUpdateTask(spawnRunner, { node: runner, cli: g.cli, workdir: L.dir });
      } catch (e) {
        const message = (e instanceof Error ? e.message : String(e)).slice(0, 300);
        writeStatus(L.updates, { state: "done", from: current, to, startedAt, finishedAt: new Date().toISOString(), ok: false, message });
        lock.release();
        throw e;
      }
    },
  };
}

async function main(argv: string[]): Promise<number> {
  const [cmd = "help", ...rest] = argv;
  // 첫 책임자의 PIN은 읽자마자 환경에서 지운다(이 프로세스가 띄우는 프로그램에 물려주지 않게).
  const setupPin = process.env.POS_SETUP_PIN || undefined;
  delete process.env.POS_SETUP_PIN;
  const major = Number(process.versions.node.split(".")[0]);
  if (!(major >= 22) || typeof process.loadEnvFile !== "function") {
    console.error(`Node.js ${process.versions.node}은(는) 너무 오래됐어요. 22 이상이 필요해요.`);
    return 1;
  }
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    console.log(HELP);
    return 0;
  }
  if (cmd === "version" || cmd === "--version" || cmd === "-v") {
    console.log(appVersion());
    return 0;
  }

  // 설치 마법사(packaging/windows)의 도우미. 사람이 치는 명령이 아니라 안내(HELP)에 넣지 않는다.
  if (cmd === "installer") return installerCommand(rest, setupPin);

  // 처음 설치: 설정 파일을 이 명령이 만든다.
  if (cmd === "setup") return inTurn(() => setupCommand(rest));

  // 메인 PC 준비만 다시 본다. 사람이 답할 창에서만 하고, 아니면 아무것도 바꾸지 않는다.
  if (cmd === "prepare") {
    if (process.platform !== "win32") {
      console.error("pos prepare는 Windows 메인 PC에서 써요.");
      return 2;
    }
    const ask = process.stdout.isTTY ? lineAsker() : null;
    if (!ask) {
      console.error("pos prepare는 물어보면서 하니 창에서 직접 실행하세요. 아무것도 바꾸지 않았어요.");
      return 2;
    }
    if (!(await isElevated(spawnRunner))) {
      console.error("관리자 권한 PowerShell에서 실행하세요(시작 메뉴에서 PowerShell을 오른쪽 클릭 → 관리자 권한으로 실행).");
      return 1;
    }
    const left = await runPrepare(ask);
    return showLeft([...left, ...(await runPublic(ask))]) ? 0 : 1;
  }

  // 다른 PC에서 쓰는 앱 주소를 열고 닫는다. 도는 앱(서비스)이 다시 시작하면서 Funnel을 켜거나 끈다.
  if (cmd === "public-access") {
    const on = rest[0] === "on";
    if (rest.length !== 1 || (!on && rest[0] !== "off")) {
      console.error("사용법: pos public-access on|off");
      return 2;
    }
    if (process.platform !== "win32" || !fs.existsSync(dataLayout().dir)) {
      console.error("pos public-access는 설치한 Windows 메인 PC에서 써요.");
      return 2;
    }
    if (!(await isElevated(spawnRunner))) {
      console.error("관리자 권한 PowerShell에서 실행하세요.");
      return 1;
    }
    const problem = await setPublicAccess(on);
    if (problem) console.error(problem);
    // 닫을 때는 앱이 꺼져 있어도 닫히게 여기서도 바로 끈다.
    const bin = on ? null : tailscaleExe();
    const { envFile } = dataLayout();
    const closed = bin ? await closeOurFunnel(cliExec(bin), publicSettings(readEnvFile(envFile)).publicPort, fileAddressStore(addressFile(envFile))) : "none";
    if (typeof closed === "object") console.error(`${closed.problem} tailscale funnel status로 확인하세요.`);
    // 우리 것이 없는데도 443이 열려 있으면 "닫았어요"로 안심시키지 않는다.
    const rest443 = bin && typeof closed === "string" ? await readFunnelConfig(cliExec(bin)) : null;
    const stillOpen = rest443 !== null && "value" in rest443 && funnelOpen(rest443.value);
    if (stillOpen) {
      console.error("443번에 앱이 켜지 않은 다른 Funnel이 열려 있어 그대로 두었어요. tailscale funnel status로 보고, 쓰지 않는 것이면 tailscale funnel --https=443 off로 끄세요.");
    }
    if (problem) return 1;
    console.log(on ? "열기로 했어요. 앱이 1분 안에 주소를 열어요. 허용이 필요하면 pos prepare가 도와줘요." : `닫았어요. 이제 이 PC에서만 써요(${localUrl(publicSettings(readEnvFile(dataLayout().envFile)).appPort)}).`);
    return typeof closed === "object" || stillOpen ? 1 : 0;
  }

  // 서비스 등록은 설치 폴더의 설정 파일을 직접 본다.
  if (cmd === "service") {
    const sub = rest[0];
    if (sub === "install") return inTurn(() => serviceInstall(serviceDeps()));
    if (sub === "status") return serviceStatus(serviceDeps());
    if (sub === "uninstall") return serviceUninstall(serviceDeps());
    console.error("사용법: pos service install|status|uninstall");
    return 2;
  }

  // 가짜 내보내기는 DB 없이 파일만 만든다.
  if (cmd === "legacy-fake") {
    let parsed;
    try {
      parsed = parseArgs({ args: rest, allowPositionals: true, options: { demo: { type: "boolean" } } });
    } catch {
      parsed = null;
    }
    const dir = parsed?.positionals[0];
    if (!parsed || !dir || parsed.positionals.length > 1) {
      console.error("사용법: pos legacy-fake <폴더> [--demo]");
      return 2;
    }
    const demo = parsed.values.demo === true;
    try {
      if (demo) writeDemoExport(path.resolve(dir), new Date());
      else writeFakeExport(path.resolve(dir));
    } catch (e) {
      if (e instanceof LegacyImportError) {
        console.error(e.message);
        return 1;
      }
      throw e;
    }
    if (demo) {
      console.log(`시험용 합성 데이터를 만들었어요(실제 고객과 무관): ${path.resolve(dir)}`);
      console.log("시험 PC의 설치 DB에 넣으려면: pos import-legacy <폴더> --demo (docs/try-on-windows.md)");
      return 0;
    }
    console.log(`가짜 내보내기를 만들었어요: ${path.resolve(dir)}`);
    console.log("넣을 때는 --practice를 붙이고, 이름이 _practice로 끝나는 연습용 DB를 창에서 $env:DATABASE_URL로 정하세요(설치 설정의 DB에는 넣지 않아요).");
    return 0;
  }

  // 백업 풀기는 DB도 설정 파일도 없이 한다(메인 PC가 망가져 새로 설치한 뒤에도 쓰도록, 암호가 설정 파일에서 오지 않도록).
  if (cmd === "decrypt-backup") return decryptBackup(rest);

  // 설정 파일: POS_ENV_FILE, 없으면 현재 폴더의 .env. 이미 정해진 환경 변수가 우선한다.
  // 연습(--practice)은 설정 파일이 아니라 창에서 직접 정한 DATABASE_URL만 받는다(실제 서버 DB에 가짜 데이터를 넣지 않게).
  const dbUrlFromShell = Boolean(process.env.DATABASE_URL?.trim());
  const envFile = envFilePath();
  if (!loadEnv(envFile)) return 1;

  const config = loadConfig();
  // 백업 암호는 설정에만 두고, 이 프로세스가 띄우는 pg_dump 등에는 물려주지 않는다.
  delete process.env.BACKUP_PASSWORD;

  const pool = createPool(config.databaseUrl);
  try {
    if (cmd === "migrate") {
      const applied = await migrate(pool);
      // 업데이트가 새 버전의 이 명령을 부른다. 예전 버전이 만든 방화벽 규칙은 이때 지운다.
      const g = install();
      if (process.platform === "win32" && g) {
        await dropFirewallRule({ run: spawnRunner, log, err: errLog });
        // 예전 바로가기는 localhost를 연다. 못 고쳐도 앱이 127.0.0.1로 넘겨 주니 업데이트는 그대로 한다.
        try {
          refreshAppLink(publicDesktop(process.env, process.platform, process.cwd()), localUrl(config.port), g.root);
        } catch (e) {
          errLog(`바탕화면 바로가기를 고치지 못했어요: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      console.log(applied.length ? `적용: ${applied.join(", ")}` : "적용할 변경이 없어요.");
      const hint = await managerHint(pool);
      if (hint) console.log(hint);
      return 0;
    }

    if (cmd === "after-restore") {
      if (await listeningOnAny(config.port, appHosts(config.host))) {
        console.error(`앱이 아직 ${config.port}번 포트에서 돌고 있어요. Stop-Service ${APP_SERVICE}로 멈춘 뒤 다시 하세요. 아무것도 바꾸지 않았어요.`);
        return 1;
      }
      const r = await afterRestore(pool, new Date());
      console.log(r.migrated.length ? `DB 구조를 이 버전에 맞췄어요: ${r.migrated.join(", ")}` : "DB 구조는 이 버전과 같아요.");
      console.log(`메인 PC 말고 모든 PC를 중지했어요(${r.stopped}대). 등록 링크와 열린 세션도 끝냈어요.`);
      const hint = await managerHint(pool);
      if (hint) console.log(hint);
      console.log("앱을 켠 뒤 책임자가 관리 → PC에서 쓰는 PC를 재연결하고, 관리 → 직원에서 그만둔 사람을 다시 지워 주세요.");
      return 0;
    }

    if (cmd === "backup") {
      const target = backupTarget(config);
      if (!target) {
        console.error("설정에 백업 폴더(BACKUP_DIR)와 암호(BACKUP_PASSWORD)가 없어요.");
        return 1;
      }
      // 구조를 맞추기 전의 DB도 받을 수 있다(pos migrate 앞에 하는 백업).
      const r = await runBackup(pool, pgDumpSource(config.databaseUrl, config.pgDumpBin), target, "manual", new Date());
      if (!r.ok) {
        console.error(`백업 실패: ${r.message}`);
        return 1;
      }
      console.log(`백업했어요: ${r.file} (${r.size} bytes)`);
      return 0;
    }

    if (cmd === "update") {
      const { values } = parseArgs({
        args: rest,
        options: { check: { type: "boolean" }, yes: { type: "boolean" }, "from-screen": { type: "boolean" }, resume: { type: "boolean" } },
      });
      const g = install();
      const L = dataLayout();
      if (g) pruneRunnerDirs(g.updates, path.dirname(process.execPath));
      // 책임자 화면에서 띄운 업데이트(창이 없는 SYSTEM 작업): 출력은 logs\update-<시각>.log에.
      let out = log;
      let outErr = errLog;
      let logFd: number | null = null;
      let queued: UpdateStatus | null = null;
      if (values["from-screen"]) {
        const q = readStatus(L.updates);
        if (q?.state === "queued") queued = q;
      }
      // 부팅 때 도는 작업이 도중에 꺼진 업데이트를 이어서 한다(update-resume.ts).
      const journal = values.resume && g ? readJournal(g.updates) : null;
      if (values.resume && !journal) {
        console.error("이어서 할 업데이트가 없어요.");
        return 1;
      }
      if (values["from-screen"] || values.resume) {
        try {
          fs.mkdirSync(L.logs, { recursive: true });
          logFd = fs.openSync((values.resume && process.env.POS_RESUME_LOG) || path.join(L.logs, updateLogName(new Date())), "a");
          const fd = logFd;
          const write = (m: string) => {
            try {
              fs.writeSync(fd, `${m}\n`);
            } catch {
              // 기록을 못 써도 업데이트는 그대로.
            }
          };
          out = write;
          outErr = write;
        } catch (e) {
          // 기록 파일을 열지 못해도(디스크 부족·권한) 업데이트와 결과 기록은 그대로 한다.
          errLog(`업데이트 기록 파일을 열지 못했어요: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      const queuedTo = queued?.to;
      let last: UpdateStatus | null = null;
      try {
        const target = backupTarget(config);
        const dump = pgDumpSource(config.databaseUrl, config.pgDumpBin);
        const deps: UpdateDeps = {
          run: spawnRunner,
          log: out,
          err: outErr,
          platform: process.platform,
          currentVersion: appVersion(),
          latestVersion: () => fetchLatestVersion(fetch, process.env.POS_RELEASES_URL?.trim() || DEFAULT_RELEASES_URL),
          ask: values["from-screen"] || values.resume ? null : lineAsker(),
          backup: target ? () => runBackup(pool, dump, target, "update", new Date()) : null,
          port: config.port,
          envFile: path.resolve(envFile),
          restoreArgs: restoreArgs(config.databaseUrl),
          host: config.host,
          waitForHealth: (port, host) => waitForHealth(port, 90_000, fetch, host),
          appListening: (port) => listeningOnAny(port, appHosts(config.host)),
          install: g,
          runningInstallNode: g ? samePath(process.execPath, g.node) : false,
          acquireLock: () => acquireUpdateLock(L.updates, "cli", { adopt: !!values["from-screen"] }),
          dbReady: () => waitForDb(pool),
          restoreDb: target
            ? (file, stoppedAt) => restoreIfNewer(file, stoppedAt, { pool, dump, target, databaseUrl: config.databaseUrl, pgRestoreBin: path.join(g?.pgBin ?? "", exe(process.platform, "pg_restore")), now: () => new Date() })
            : undefined,
          journal: g && process.platform === "win32" ? journalStore(spawnRunner, g.updates) : undefined,
          interrupted: () => {
            const st = readStatus(L.updates);
            return { status: st?.state === "running" ? st : null, journal: g ? readJournal(g.updates) : null };
          },
          freeBytes: () => freeBytes(g?.root),
          // 지금 버전은 깔 때 설치 폴더에 남겨 둔 것을 쓴다(그 버전의 릴리스가 없어져도 되돌릴 수 있게).
          fetchInstaller: async (v, dir) => (v === appVersion() ? keptInstaller(v, dir) : null) ?? downloadInstaller(v, { dir, base: process.env.POS_DOWNLOAD_BASE?.trim() || undefined }),
          onStatus: (st) => {
            last = st;
            if (!writeStatus(L.updates, st)) outErr(`업데이트 상태 파일을 쓰지 못했어요: ${L.updates}`);
          },
        };
        let code: number;
        if (journal) {
          const lock = acquireUpdateLock(L.updates, "cli", { adopt: true });
          if (!lock.ok) {
            outErr("다른 업데이트가 진행 중이라 이어서 하지 않았어요.");
            return 1;
          }
          try {
            code = await resumeUpdate(journal, deps);
          } finally {
            lock.release();
          }
        } else code = await runUpdate({ check: values.check, yes: values.yes, queuedTo }, deps);
        const done = last as UpdateStatus | null;
        if (done?.state === "done" && done.ok && g) pruneInstallers(g.updates, [done.from, done.to]);
        // 실패는 책임자 알림으로도 남긴다(화면에서 띄운 업데이트는 창이 없어서).
        if (done?.state === "done" && done.ok === false) {
          await notify(pool, "update_failed", { from: done.from, to: done.to, at: done.finishedAt ?? new Date().toISOString() }).catch((e: Error) =>
            outErr(`업데이트 실패 알림을 남기지 못했어요: ${e.message}`),
          );
        }
        return code;
      } catch (e) {
        outErr(`업데이트 중 오류가 났어요: ${e instanceof Error ? e.message : String(e)}`);
        return 1;
      } finally {
        if (logFd !== null) fs.closeSync(logFd);
      }
    }

    if (cmd === "import-legacy" || cmd === "verify-legacy") {
      return await legacyCommand(cmd, rest, pool, dbUrlFromShell, envFile);
    }

    if (cmd === "check-manager") {
      const problem = await managerHint(pool);
      if (problem) console.error(problem);
      else console.log("들어갈 수 있는 책임자가 있어요.");
      return problem ? 1 : 0;
    }
    if (cmd === "create-manager" || cmd === "reset-pin") {
      return await managerCommand(cmd, rest, pool);
    }

    if (cmd === "start") {
      const addresses = fileAddressStore(addressFile(envFile));
      // 시작하지 못하면 바깥 포트를 잡지 못한다. 지난번(정전 등)에 켜 둔 Funnel이 그 포트로 이어져 있지 않게 끈다.
      const refuse = async (why?: string) => {
        if (why) console.error(why);
        if (config.publicAccess) await closeOurFunnel(cliExec(defaultTailscaleBin()), config.publicPort, addresses);
        return 1;
      };
      try {
        const newer = await newerDbProblem(pool);
        if (newer) return refuse(newer);
        const pending = await pendingMigrations(pool);
        if (pending.length) return refuse(`적용 안 된 DB 변경이 있어요(${pending.map((m) => m.version).join(", ")}). pos migrate를 먼저 실행하세요.`);
      } catch (e) {
        // DB에 닿지 못해도 시작하지 못하는 것은 같다. 까닭은 부른 쪽이 보인다.
        await refuse();
        throw e;
      }
      const here = install();
      if (here) await settleInterrupted(pool, dataLayout().updates, here.updates, appVersion(), new Date()).catch((e: Error) => console.error("끝나지 않은 업데이트 기록을 닫지 못했어요:", e.message));
      const updates = new UpdateChecker(pool, updateControl());
      const hub = new AccessHub(pool, { log: (m) => console.error(m) });
      // 다른 PC가 여는 주소와 바깥 포트. PUBLIC_ACCESS=on일 때만 연다(public-access.ts).
      const access: PublicAccess = new PublicAccess({
        enabled: config.publicAccess,
        publicPort: config.publicPort,
        localPort: config.port,
        hub,
        exec: (signal) => cliExec(defaultTailscaleBin(), signal),
        listen: async () => {
          const s = await listen(publicServer(createApp({ ...shared, origin: "public" }), hub), config.publicPort, "127.0.0.1");
          if (!s) return null;
          console.log(`다른 PC용 포트: 127.0.0.1:${config.publicPort}`);
          return { close: () => new Promise<void>((done) => s.close(() => done())) };
        },
        store: addresses,
        log: (m) => console.log(m),
      });
      const shared = { pool, hub, updates, webDir: config.webDir ?? defaultWebDir, dump: pgDumpSource(config.databaseUrl, config.pgDumpBin) };
      const listen = (s: http.Server, port: number, host: string) =>
        new Promise<http.Server>((resolve, reject) => {
          s.once("error", reject);
          s.listen(port, host, () => resolve(s));
          // 화면은 몇 초마다 묻는다. 기본(5초)이면 그사이 끊겨 매번 새로 연결하므로 넉넉히 열어 둔다.
          s.keepAliveTimeout = 75_000;
        }).catch((err: NodeJS.ErrnoException) => {
          console.error(`포트를 열지 못했어요(${host}:${port}): ${err.code ?? err.message}`);
          return null;
        });
      // 포트가 이미 쓰이는 등 시작에 실패하면 성공 메시지 없이 오류로 끝낸다(서비스 관리자가 알아채도록).
      const localApp = createApp({ ...shared, origin: "local", publicAddress: () => access.view() });
      const server = await listen(http.createServer(localApp), config.port, config.host);
      // 이미 도는 앱(서비스) 옆에서 또 켠 것이면 그 앱의 주소를 닫지 않는다.
      if (!server) return (await waitForHealth(config.port, 1000, fetch, config.host)) ? 1 : refuse();
      console.log(`POS: ${localUrl(config.port)} (메인 PC에서만 열려요)`);
      // 주소를 열지 못해도 메인 PC에서는 쓸 수 있게 앱은 그대로 돈다.
      if (!config.publicAccess) console.log("다른 PC에서는 열지 않아요(PUBLIC_ACCESS=off). 메인 PC에서만 열려요.");
      access.start();
      const v6 = await listenIpv6(
        () => new Promise((resolve, reject) => {
          const s = localApp.listen(config.port, "::1", (err?: Error) => (err ? reject(err) : resolve(s)));
          s.keepAliveTimeout = 75_000;
        }),
      );
      if (v6.state === "taken") {
        console.error(`주의: 다른 프로그램이 [::1]:${config.port}를 쓰고 있어요. 이 PC에서는 ${localUrl(config.port)}로 열고, localhost로는 열지 마세요.`);
      }
      await syncLocalPortNotice(pool, v6.state === "taken", config.port).catch((e: Error) => console.error("알림을 남기지 못했어요:", e.message));
      // 지울 때가 된 기록·고객, 오래 안 쓴 기기를 알림으로만 알린다(설계 4장).
      // 창구의 지난 날 메모는 여기서 지운다(기록이 아니라서).
      const check = () => {
        clearPastCounter(pool, new Date()).catch((e: Error) => console.error("창구의 지난 날 메모를 지우지 못했어요:", e.message));
        runRetentionChecks(pool, new Date()).catch((e: Error) => console.error("정리 알림 확인 실패:", e.message));
      };
      const first = setTimeout(check, RETENTION_FIRST_MS);
      const every = setInterval(check, RETENTION_EVERY_MS);
      // 매일 밤 자동 백업(설계 5장). 실패하면 책임자 알림.
      const target = backupTarget(config);
      const schedule = target
        ? startBackupSchedule({ pool, dump: pgDumpSource(config.databaseUrl, config.pgDumpBin), target, at: config.backup!.at })
        : null;
      if (!schedule) console.log("매일 밤 자동 백업이 꺼져 있어요(BACKUP_DIR이 없음).");
      // 하루 한 번 새 버전 확인(설계 6장). 자동으로 업데이트하지 않고 책임자 알림만 남긴다.
      const stopUpdateCheck = config.updateCheck ? updates.schedule() : null;
      if (!stopUpdateCheck) console.log("새 버전 확인이 꺼져 있어요(UPDATE_CHECK=off). 책임자 화면의 '지금 확인'은 그대로 돼요.");
      await new Promise<void>((resolve) => {
        const stop = () => {
          clearTimeout(first);
          clearInterval(every);
          stopUpdateCheck?.();
          // 도는 백업을 그만두게 하고(쓰다 만 파일은 지움) 끝난 뒤에 연결을 닫는다.
          const servers = v6.state === "opened" ? [server, v6.server] : [server];
          const local = () => Promise.all(servers.map((s) => new Promise<void>((done) => s.close(() => done()))));
          // Funnel 끄기는 백업이 멈추기를 기다리지 않는다(서비스 관리자가 기다려 주는 시간이 정해져 있다).
          void Promise.allSettled([access.stop(), Promise.resolve(schedule?.stop()).finally(local)]).then(() => resolve());
        };
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      });
      return 0;
    }

    console.error(`모르는 명령: ${cmd}\n\n${HELP}`);
    return 2;
  } finally {
    await pool.end();
  }
}

// 화면에서 띄운 업데이트 작업: 설정 읽기·기록 파일 열기까지 어디서 끝나든, 업데이트가 넘겨받지 못한 queued 기록과
// 화면 잠금이 2시간 남지 않게 실패로 끝낸다(업데이트가 결과를 이미 썼으면 그대로 둔다).
const cliArgs = process.argv.slice(2);
const fromScreen = cliArgs[0] === "update" && cliArgs.includes("--from-screen");
(fromScreen ? withQueuedCleanup(dataLayout().updates, () => main(cliArgs)) : main(cliArgs)).then(
  (code) => process.exit(code),
  (err) => {
    if (err instanceof ConfigError) console.error(`설정 오류: ${err.message}`);
    else console.error(safeError(err));
    process.exit(1);
  },
);

#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parse as parseConnectionString } from "pg-connection-string";
import { createApp } from "./app.js";
import { runBackup, startBackupSchedule } from "./auto-backup.js";
import { BackupDecryptError, createDecryptor, pgDumpSource } from "./backup.js";
import { ConfigError, loadConfig, type Config } from "./config.js";
import { createPool } from "./db.js";
import { normalizeLogin } from "./identity.js";
import { accountKind, createManager, managerPins, registerSharedAccount, setFirstPin } from "./manager.js";
import { migrate, pendingMigrations } from "./migrate.js";
import { serviceInstall, serviceStatus, serviceUninstall, type ServiceDeps } from "./ops/service.js";
import { provisionDatabase, runSetup, setupThenService } from "./ops/setup.js";
import { prepareMainPc, isYes, settle } from "./ops/main-pc.js";
import { finishOffice } from "./ops/office-setup.js";
import { openAppDb } from "./ops/app-db.js";
import { LINK_FILE, writeAppLink } from "./ops/desktop-link.js";
import { runInstaller } from "./ops/installer-steps.js";
import { defaultKitDir, KIT_FILE, parseKitAddress, writeStaffKit } from "./ops/staff-kit.js";
import { downloadInstaller, pruneInstallers } from "./ops/installer-download.js";
import { appHosts, dataLayout, installPaths, listeningOnAny, portInUse, powershell, PROTECT_DIR, spawnRunner, isElevated, readEnvFile, waitForHealth, type InstallPaths } from "./ops/system.js";
import { DEFAULT_RELEASES_URL, fetchLatestVersion, runUpdate, type UpdateStatus } from "./ops/update.js";
import { copyRunnerNode, launchUpdateTask, pruneRunnerDirs, samePath, updateLogName, withQueuedCleanup } from "./ops/update-launch.js";
import { notify } from "./access.js";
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
import { directUrl, startDirectHttps } from "./tailscale/https.js";
import { cliExec, defaultTailscaleBin, findTailscaleExe, readSelf } from "./tailscale/self.js";
import { cliWhoIs, WhoIsUnavailableError } from "./tailscale/whois.js";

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
  setup [--manager <계정>] [--name <이름>] [--backup-dir <폴더>] [--pg-port <번호>] [--port <번호>] [--service] [--test-install]
                                처음 한 번: 데이터 폴더·DB·설정 파일(pos.env)·첫 책임자 계정
                                (--service: 끝나면 이어서 서비스 등록, --test-install: 개발자 확인용 시험 설치로 표시)
  prepare                       메인 PC 준비 확인: 절전 끄기, Tailscale 설치·로그인·Run unattended, MagicDNS·HTTPS 인증서,
                                로그인 만료 끄기. 설치한 PC면 공용 계정과 첫 PIN도(이미 된 것은 건너뜀. setup을 창에서 하면 먼저 물어봄)
  staff-kit [<폴더>] [--url <메인 PC 주소>]
                                직원 PC에서 더블클릭할 준비 파일(직원PC-준비.cmd) 만들기
                                (폴더를 빼면 이 PC의 공용 바탕화면, 주소를 빼면 Tailscale에서 읽음)
  service install|status|uninstall
                                PostgreSQL과 앱을 Windows 서비스로 등록·상태 보기·등록 지우기
  update [--check] [--yes]      새 버전 확인 → 백업 → 새 버전 설치 파일 실행 → 구조 변경 → 다시 시작
  backup                        지금 바로 백업(자동 백업과 같은 폴더·암호)

앱
  start                         API 서버 시작(마이그레이션이 남아 있으면 시작하지 않음)
  migrate                       DB 구조 변경 적용
  create-manager --login <계정> [--name <이름>]
                                책임자 계정 만들기(메인 PC에서). 이미 있으면 책임자·사용으로 바꿈
  whois <tailnet IP>            tailscale whois 결과에서 앱이 쓰는 값 보기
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

/** 정리 알림 확인 간격. 시작 1분 뒤 한 번, 그다음 6시간마다. 무엇도 지우지 않고 알림만 남긴다. */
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

/** 메인 PC 준비 마법사를 돌리고 남은 일을 돌려준다. 예상 못 한 오류가 나도 던지지 않는다(설치를 막지 않게). */
async function runPrepare(ask: (q: string) => Promise<string>, manager?: string): Promise<string[]> {
  try {
    return await prepareMainPc(
      {
        run: spawnRunner,
        log,
        ask,
        findTailscale: tailscaleExe,
        exec: cliExec,
        sleep: wait,
        tempDir: () => {
          const dir = createPrivateDir(os.tmpdir());
          return { dir, remove: () => fs.rmSync(dir, { recursive: true, force: true }) };
        },
      },
      { manager },
    );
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

/** 앱 주소(https://…/)가 답하는지 한 번 본다. */
async function appAnswers(url: string): Promise<boolean> {
  try {
    return (await fetch(`${url}api/health`, { signal: AbortSignal.timeout(5000) })).ok;
  } catch {
    return false;
  }
}

/**
 * 설치가 끝난 PC에서 준비의 마무리(창에서만): 공용 계정, 책임자의 PIN, 앱 주소 확인, 바탕화면 파일. 남은 일을 돌려준다.
 * 아직 pos setup을 하지 않은 PC면 아무것도 하지 않는다. 예상 못 한 오류가 나도 던지지 않는다.
 */
async function runOffice(ask: (q: string) => Promise<string>): Promise<string[]> {
  const L = dataLayout();
  if (!fs.existsSync(L.envFile)) return [];
  const left: string[] = [];
  try {
    const config = loadConfig({ ...readEnvFile(L.envFile) });
    const bin = tailscaleExe();
    const s = bin ? await settle({ sleep: wait }, cliExec(bin), 3) : null;
    const pool = createPool(config.databaseUrl, () => undefined);
    try {
      if (!(await waitForDb(pool, 3)) || (await pendingMigrations(pool)).length) {
        log("");
        log("DB가 준비되지 않아 공용 계정과 책임자의 PIN은 건너뛰었어요. pos service status로 서비스가 켜져 있는지 보세요.");
        left.push("공용 계정과 책임자의 PIN 정하기(서비스가 켜진 뒤 pos prepare)");
      } else {
        left.push(
          ...(await finishOffice(
            {
              log,
              ask,
              askHidden,
              accountKind: (login) => accountKind(pool, login),
              registerShared: (login) => registerSharedAccount(pool, login),
              managers: () => managerPins(pool),
              setPin: (login, pin) => setFirstPin(pool, login, pin),
            },
            s?.state === "Running" ? s.login : "",
          )),
        );
      }
    } finally {
      await pool.end();
    }

    // 앱 서비스가 아직 없거나 인증서를 켜기 전이면 주소를 볼 것이 없다.
    if (!s?.self || !(await waitForHealth(config.port, 3000, fetch, config.host))) return left;
    const url = directUrl(s.self, config.httpsPort);
    if (s.certReady) {
      log("");
      log(`앱이 ${url} 에서 열리는지 보고 있어요. 계정을 바꿨으면 앱이 새 주소로 옮기는 데 1~2분 걸려요…`);
      let open = await appAnswers(url);
      for (const until = Date.now() + 2 * 60_000; !open && Date.now() < until; ) {
        await wait(3000);
        open = await appAnswers(url);
      }
      if (open) log(`   열려요. 주소: ${url}`);
      else {
        log("   아직 열리지 않아요. 몇 분 뒤에도 안 열리면 Restart-Service FoodBankPOS를 하세요.");
        left.push(`앱 주소가 열리는지 보기(${url})`);
      }
    }
    await offerDesktopFiles(ask, url);
  } catch (e) {
    errLog(`준비를 마무리하지 못했어요: ${e instanceof Error ? e.message : String(e)}`);
    left.push("공용 계정과 책임자의 PIN 정하기(pos prepare)");
  }
  return left;
}

/** 바탕화면의 바로가기와 직원 PC 준비 파일이 없거나 다른 주소면, 물어보고 이 주소로 만든다. */
async function offerDesktopFiles(ask: (q: string) => Promise<string>, url: string): Promise<void> {
  const dir = defaultKitDir(process.env, process.platform, process.cwd());
  const has = (name: string, text: string) => {
    try {
      return fs.readFileSync(path.join(dir, name), "utf8").includes(text);
    } catch {
      return false;
    }
  };
  if (has(LINK_FILE, `URL=${url}\r\n`) && has(KIT_FILE, `'${new URL(url).hostname}'`)) return;
  if (!isYes(await ask("\n바탕화면에 앱 바로가기와 직원 PC 준비 파일을 이 주소로 만들까요? (y를 누르고 Enter): "))) return;
  try {
    log(`바로가기를 만들었어요: ${writeAppLink(dir, url)}`);
  } catch (e) {
    errLog(`바로가기를 만들지 못했어요: ${e instanceof Error ? e.message : String(e)}`);
  }
  await makeStaffKit(dir, url, undefined);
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
    // 권한을 막는 PowerShell을 기다리는 동안에도 상태 파일이 새로 써지게 createPrivateDir(동기) 대신 쓴다.
    tempDir: async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-cert-"));
      const remove = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      if ((await powershell(spawnRunner, PROTECT_DIR, { POS_TARGET: dir })).code !== 0) {
        remove();
        throw new Error("임시 폴더를 막지 못함");
      }
      return { dir, remove };
    },
    sleep: wait,
    now: () => new Date(),
    portInUse: (port) => portInUse(port),
    provision: provisionDatabase,
    openDb: openAppDb,
    waitForHealth: (port, ms, host) => waitForHealth(port, ms, fetch, host),
    probe: appAnswers,
    desktop: defaultKitDir(process.env, process.platform, process.cwd()),
    pin,
    onCrash: (handler) => {
      const last = (e: unknown) => void handler(e).finally(() => process.exit(1));
      process.once("uncaughtException", last);
      process.once("unhandledRejection", last);
    },
  });
}

/** 직원 PC 준비 파일을 만들고 다음에 할 일을 알린다. */
async function makeStaffKit(dir: string | undefined, url: string | undefined, httpsPort: string | undefined): Promise<number> {
  let address = url;
  if (address === undefined) {
    const s = await readSelf(cliExec(defaultTailscaleBin()));
    if ("problem" in s) {
      errLog(`이 PC의 주소를 읽지 못했어요: ${s.problem}`);
      errLog("pos prepare로 Tailscale 준비를 먼저 끝내세요.");
      return 1;
    }
    address = `https://${s.self.dnsName}:${httpsPort?.trim() || "443"}/`;
  }
  if (!parseKitAddress(address)) {
    errLog("메인 PC 주소가 올바르지 않아요. 예: --url https://main-pc.example.ts.net/");
    return 2;
  }
  try {
    const file = writeStaffKit(path.resolve(dir ?? defaultKitDir(process.env, process.platform, process.cwd())), address);
    log(`직원 PC 준비 파일을 만들었어요: ${file}`);
    log("USB에 담아 직원 PC로 옮긴 뒤 더블클릭하세요(메일은 .cmd 파일을 막는 곳이 많아요). 비밀값은 들어 있지 않아요.");
    log("그 전에 Tailscale 관리 콘솔 → Machines → 이 PC → Share에서 직원에게 초대를 보내세요(docs/guide/메인PC.md).");
    return 0;
  } catch (e) {
    errLog(`준비 파일을 만들지 못했어요: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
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

/**
 * pos start가 책임자 화면에 넘기는 업데이트 도구.
 * .exe로 설치한 메인 PC(Windows)에서만 화면에서 업데이트를 띄울 수 있다. 그 밖(개발 PC 등)은 버튼 대신 안내만 보인다.
 */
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
  if (cmd === "setup") {
    const { values } = parseArgs({
      args: rest,
      options: {
        manager: { type: "string" },
        name: { type: "string" },
        "backup-dir": { type: "string" },
        "pg-port": { type: "string" },
        port: { type: "string" },
        service: { type: "boolean" },
        // .exe 설치 마법사가 띄운 창: 끝나면 Enter를 누를 때까지 창을 닫지 않는다(백업 암호를 적어 둘 수 있게).
        pause: { type: "boolean" },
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
        manager: values.manager,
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
        prepare: guide
          ? async () => {
              left = await runPrepare(guide, values.manager);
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
            await createManager(pool, m.login, m.name);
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
      // 현장에서 명령을 치지 않아도 되게, 창에서 한 설치는 공용 계정·PIN·바탕화면 파일까지 이어서 한다.
      if (code === 0 && guide) showLeft([...left, ...(await runOffice(guide))]);
    } else if (code === 0 && guide) {
      log("서비스를 등록한 뒤 pos prepare를 하면 공용 계정과 책임자의 PIN도 정할 수 있어요.");
    }
    if (values.pause && process.stdin.isTTY) {
      await lineAsker()!(code === 0 ? "\n다 됐어요. Enter를 누르면 창이 닫혀요. " : "\nEnter를 누르면 창이 닫혀요. ");
    }
    return code;
  }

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
    return showLeft([...left, ...(await runOffice(ask))]) ? 0 : 1;
  }

  // 서비스 등록은 설치 폴더의 설정 파일을 직접 본다.
  if (cmd === "service") {
    const sub = rest[0];
    if (sub === "install") return serviceInstall(serviceDeps());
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

  // 직원 PC 준비 파일은 DB 없이 만든다. 설정 파일에서는 HTTPS 포트만 쓴다.
  if (cmd === "staff-kit") {
    let parsed;
    try {
      parsed = parseArgs({ args: rest, allowPositionals: true, options: { url: { type: "string" } } });
    } catch {
      parsed = null;
    }
    if (!parsed || parsed.positionals.length > 1) {
      console.error("사용법: pos staff-kit [<폴더>] [--url <메인 PC 주소>]");
      return 2;
    }
    return makeStaffKit(parsed.positionals[0], parsed.values.url, process.env.HTTPS_PORT);
  }

  // whois는 DB 없이 Tailscale만 확인한다(처음 설치할 때 .env 없이도 쓰도록).
  if (cmd === "whois") {
    const ip = rest[0];
    if (!ip) {
      console.error("사용법: pos whois <tailnet IP>");
      return 2;
    }
    const bin = defaultTailscaleBin();
    // 설정 파일에서 읽은 비밀값은 쓰지 않으니 지운다(tailscale에도 물려주지 않음).
    delete process.env.BACKUP_PASSWORD;
    const r = await cliWhoIs(bin).lookup(ip);
    console.log(r ? JSON.stringify(r, null, 2) : "tailnet에서 찾지 못했어요.");
    return r ? 0 : 1;
  }

  const config = loadConfig();
  // 백업 암호는 설정에만 두고, 이 프로세스가 띄우는 pg_dump·tailscale 등에는 물려주지 않는다.
  delete process.env.BACKUP_PASSWORD;

  const pool = createPool(config.databaseUrl);
  try {
    if (cmd === "migrate") {
      const applied = await migrate(pool);
      console.log(applied.length ? `적용: ${applied.join(", ")}` : "적용할 변경이 없어요.");
      return 0;
    }

    if (cmd === "backup") {
      const target = backupTarget(config);
      if (!target) {
        console.error("설정에 백업 폴더(BACKUP_DIR)와 암호(BACKUP_PASSWORD)가 없어요.");
        return 1;
      }
      if ((await pendingMigrations(pool)).length) {
        console.error("먼저 pos migrate를 실행하세요.");
        return 1;
      }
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
        options: { check: { type: "boolean" }, yes: { type: "boolean" }, "from-screen": { type: "boolean" } },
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
        try {
          fs.mkdirSync(L.logs, { recursive: true });
          logFd = fs.openSync(path.join(L.logs, updateLogName(new Date())), "a");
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
        const code = await runUpdate(
          { check: values.check, yes: values.yes, queuedTo },
          {
            run: spawnRunner,
            log: out,
            err: outErr,
            platform: process.platform,
            currentVersion: appVersion(),
            latestVersion: () => fetchLatestVersion(fetch, process.env.POS_RELEASES_URL?.trim() || DEFAULT_RELEASES_URL),
            ask: values["from-screen"] ? null : lineAsker(),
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
            fetchInstaller: (v, dir) => downloadInstaller(v, { dir, base: process.env.POS_DOWNLOAD_BASE?.trim() || undefined }),
            onStatus: (st) => {
              last = st;
              if (!writeStatus(L.updates, st)) outErr(`업데이트 상태 파일을 쓰지 못했어요: ${L.updates}`);
            },
          },
        );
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

    if (cmd === "create-manager") {
      const { values } = parseArgs({ args: rest, options: { login: { type: "string" }, name: { type: "string" } } });
      const login = values.login ? normalizeLogin(values.login) : "";
      if (!login) {
        console.error("사용법: pos create-manager --login <Tailscale 로그인 계정> [--name <이름>]");
        return 2;
      }
      if ((await pendingMigrations(pool)).length) {
        console.error("먼저 pos migrate를 실행하세요.");
        return 1;
      }
      const id = await createManager(pool, login, values.name ?? "");
      console.log(`책임자 계정 준비됨(id ${id}). 이 계정으로 접속하면 기기가 자동 등록돼요.`);
      return 0;
    }

    if (cmd === "start") {
      const pending = await pendingMigrations(pool);
      if (pending.length) {
        console.error(`적용 안 된 DB 변경이 있어요(${pending.map((m) => m.version).join(", ")}). pos migrate를 먼저 실행하세요.`);
        return 1;
      }
      const updates = new UpdateChecker(pool, updateControl());
      const app = createApp({
        pool,
        updates,
        whois: cliWhoIs(config.tailscaleBin),
        maxDevicesPerUser: config.maxDevicesPerUser,
        publicHosts: config.publicHosts,
        webDir: config.webDir ?? defaultWebDir,
        dump: pgDumpSource(config.databaseUrl, config.pgDumpBin),
      });
      // 포트가 이미 쓰이는 등 시작에 실패하면 성공 메시지 없이 오류로 끝낸다(서비스 관리자가 알아채도록).
      const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
        const s = app.listen(config.port, config.host, (err?: Error) => (err ? reject(err) : resolve(s)));
      }).catch((err: NodeJS.ErrnoException) => {
        console.error(`API를 시작하지 못했어요(${config.host}:${config.port}): ${err.code ?? err.message}`);
        return null;
      });
      if (!server) return 1;
      console.log(`POS API: http://${config.host}:${config.port} (상태 확인용)`);
      // 메인 PC의 tailnet 주소에 HTTPS를 연다. 127.0.0.1 쪽은 상태 확인용으로만 남는다(그 밖은 403).
      const directHttps = startDirectHttps({
        handler: app,
        exec: cliExec(config.tailscaleBin),
        dir: path.join(dataLayout().dir, "tls"),
        port: config.httpsPort,
        log: (m) => console.error(m),
      });
      // ready는 그만둘 때 말고는 끝나지 않는다(읽기·TLS 오류도 다시 시도). 그래도 예상 못 한 오류로 프로세스가 죽지 않게 적어만 둔다.
      void directHttps.ready.then(
        (self) => {
          if (self) console.log(`주소: ${directUrl(self, config.httpsPort)} (HTTPS, ${self.ip}:${config.httpsPort})`);
        },
        (e: Error) => console.error(`HTTPS를 열지 못했어요: ${e.message}`),
      );
      // 지울 때가 된 기록·고객, 오래 안 쓴 기기를 알림으로만 알린다(설계 4장).
      const check = () => runRetentionChecks(pool, new Date()).catch((e: Error) => console.error("정리 알림 확인 실패:", e.message));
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
          void Promise.all([schedule?.stop(), directHttps.stop()]).finally(() => server.close(() => resolve()));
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
    else if (err instanceof WhoIsUnavailableError) console.error(err.message);
    else console.error(err);
    process.exit(1);
  },
);

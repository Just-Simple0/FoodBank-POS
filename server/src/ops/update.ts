import fs from "node:fs";
import path from "node:path";
import type { BackupResult } from "../auto-backup.js";
import type { LockInfo, LockResult } from "../update-lock.js";
import { APP_SERVICE, PG_SERVICE } from "./service.js";
import {
  childEnv,
  isElevated,
  lockInstall,
  missingApps,
  missingMessage,
  notInstalledMessage,
  serviceState,
  startService,
  stopService,
  type InstallPaths,
  type Runner,
} from "./system.js";

/**
 * `pos update`(설계 6장).
 * 1. 새 버전 확인(GitHub Releases, 공개 저장소라 토큰 없음)
 * 2. 앱 서비스 멈춤(PostgreSQL은 켜 둠) → 3. 업데이트 전 백업(암호화, 자동 백업 폴더에 update 파일, 실패하면 앱을 다시 켬)
 * 4. 새 버전 깔기: 앱을 멈추기 전에 받아 둔 새 버전 설치 파일을 조용히 실행
 * 5. 새 버전의 pos migrate → 6. 서비스 시작, /api/health 확인
 * 4~6이 실패하면 받아 둔 이전 버전 설치 파일로 되돌린다. 새 버전이 DB 구조를 바꾼 뒤라면 이전 버전은 그 DB를 열지 않으므로,
 * 새 버전이 쓰던 DB를 한 번 더 백업해 두고 3번 백업으로 되살린다(update-db.ts). 그것도 안 되면 직접 되살리는 방법을 알려 준다.
 * 4부터 끝날 때까지는 진행 기록과 부팅 때 도는 작업을 두어, 도중에 PC가 꺼져도 다시 켜지면 이어서 끝낸다(update-resume.ts).
 */

export const DEFAULT_RELEASES_URL = "https://api.github.com/repos/Just-Simple0/FoodBank-POS/releases/latest";

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/;

export function parseVersion(v: string): [number, number, number] | null {
  const m = VERSION.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** a가 b보다 새 버전이면 true. 읽을 수 없는 값은 false. */
export function isNewer(a: string, b: string): boolean {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
}

export async function fetchLatestVersion(fetchImpl: typeof fetch, url: string): Promise<string> {
  const r = await fetchImpl(url, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "foodbank-pos-updater" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`새 버전 정보를 읽지 못했어요(HTTP ${r.status}).`);
  const body = (await r.json()) as { tag_name?: unknown; draft?: unknown; prerelease?: unknown };
  const tag = typeof body.tag_name === "string" ? body.tag_name : "";
  const v = parseVersion(tag);
  if (!v || body.draft === true || body.prerelease === true) throw new Error("새 버전 정보가 올바르지 않아요.");
  return v.join(".");
}

/** 설치 파일을 조용히 실행하는 인자. /UPDATER=1이 없으면 설치 파일은 이미 설치된 PC에서 멈춘다(백업 없이 덮어쓰지 않게). */
export const INSTALLER_ARGS = ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/UPDATER=1"];

/** 설치 파일이 이 PC에서 켜지는지만 보는 인자. 표시 파일만 쓰고 아무것도 바꾸지 않고 끝난다(pos.iss의 InitializeSetup). */
export const PROBE_ARGS = ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"];

/** 업데이트에 있어야 하는 설치 디스크의 빈 곳. 새 설치 파일과 되돌릴 설치 파일이 풀릴 만큼. */
export const MIN_FREE_BYTES = 1.5 * 1024 ** 3;

/** .exe 설치 파일 이름. 릴리스에 이 이름과 .sha256이 붙는다. */
export const installerName = (version: string) => `FoodBankPOS-Setup-${version}.exe`;

export interface UpdateOptions {
  check?: boolean;
  yes?: boolean;
  /** 책임자 화면에서 띄운 업데이트의 목표 버전. 바꾸기 전에 끝나도(이미 최신, 권한 없음 등) 결과를 남긴다. */
  queuedTo?: string;
}

/** 업데이트 진행 상황(책임자 화면이 읽는다). 경로·비밀값은 넣지 않는다. */
export interface UpdateStatus {
  /** queued: 책임자 화면에서 눌러 업데이트 작업을 띄움. running: pos update가 바꾸는 중. done: 끝남. */
  state: "queued" | "running" | "done";
  from: string;
  to: string;
  startedAt: string;
  finishedAt?: string;
  ok?: boolean;
  /** 실패했을 때 마지막 오류 한 줄. */
  message?: string;
}

export interface UpdateDeps {
  run: Runner;
  log: (msg: string) => void;
  err: (msg: string) => void;
  platform: NodeJS.Platform;
  currentVersion: string;
  latestVersion: () => Promise<string>;
  ask: ((question: string) => Promise<string>) | null;
  /** 업데이트 전 백업. 설정에 백업 폴더가 없으면 null. */
  backup: (() => Promise<BackupResult>) | null;
  port: number;
  envFile: string;
  /** pg_restore 접속 인자(암호 없이). 예: -h 127.0.0.1 -p 5432 -U pos -d foodbank_pos */
  restoreArgs: string;
  /** 앱이 바인딩하는 주소(설정의 HOST). 상태 확인을 이 주소로 한다. */
  host: string;
  waitForHealth: (port: number, host: string) => Promise<boolean>;
  /** 앱 포트를 누가 듣고 있는지(설정한 HOST와 루프백 모두). 서비스 말고 pos start로 직접 띄운 앱을 찾는다. */
  appListening: (port: number) => Promise<boolean>;
  /** .exe 설치 폴더. 설치 파일로 깐 곳이 아니면 null(확인만 하고 바꾸지 않는다). */
  install: InstallPaths | null;
  /** 그 버전의 설치 파일을 dir(설치 폴더의 updates)에 받아 확인(sha256)한 뒤 경로를 돌려준다. 받지 못하면 예외. */
  fetchInstaller: (version: string, dir: string) => Promise<string>;
  /** 책임자 화면에 보일 실패의 결말 한 줄(없으면 마지막 오류). */
  outcome?: (m: string) => void;
  /** 진행 상황을 남긴다(시작할 때와 끝날 때). */
  onStatus?: (s: UpdateStatus) => void;
  /** 이 프로세스가 설치 폴더의 node.exe로 돌고 있는지. 그러면 설치 파일이 그 파일을 바꿀 수 없다. */
  runningInstallNode?: boolean;
  /** 화면·터미널 공통 업데이트 잠금을 잡는다(받기·서비스 변경 전에). 누가 잡고 있으면 아무것도 바꾸지 않고 그만둔다. */
  acquireLock?: () => LockResult;
  /** DB에 접속되는지(잠깐 기다리며 확인). 되돌린 뒤 DB와 앱을 따로 확인한다. */
  dbReady?: () => Promise<boolean>;
  /** 이전 버전으로 되돌린 뒤, 새 버전이 DB 구조를 바꿔 놓았으면 업데이트 전 백업으로 되살린다(update-db.ts). */
  restoreDb?: (backupFile: string) => Promise<DbRestore>;
  /** 도중에 PC가 꺼지면 다시 켜질 때 이어서 끝내게 해 둔다(update-resume.ts). */
  journal?: UpdateJournalStore;
  /** 설치 폴더가 있는 디스크의 빈 곳(바이트). 모르면 null. */
  freeBytes?: () => number | null;
  now?: () => Date;
}

/** DB 되살리기의 결과. same: 구조가 그대로라 할 것이 없음. kept: 새 버전이 쓰던 DB를 남겨 둔 백업 파일. */
export type DbRestore = { state: "same" } | { state: "restored"; kept: string } | { state: "failed"; message: string };

/** 도중에 꺼졌을 때 이어서 하려고 남기는 기록. 비밀값은 없다. */
export interface UpdateJournal {
  /** install: 새 버전을 까는 중. revert: 이전 버전으로 되돌리는 중. */
  phase: "install" | "revert";
  from: string;
  to: string;
  newSetup: string;
  oldSetup: string;
  backupFile: string;
  /** 업데이트 전에 앱이 돌고 있었는지. 아니면 끝난 뒤에도 켜지 않는다. */
  appWasRunning: boolean;
  startedAt: string;
}

export interface UpdateJournalStore {
  /** 기록을 쓰고(이미 있으면 바꾸고) 부팅 때 도는 작업을 등록한다. 실패하면 이유. */
  save: (j: UpdateJournal) => Promise<string | null>;
  /** 끝났다: 작업과 기록을 치운다. */
  clear: () => Promise<void>;
}

/** 새 버전을 깔고 되돌리는 방법(설치 파일 실행). */
interface Track {
  installing: string;
  /** 새 버전을 깐다(앱은 멈춘 뒤). 성공하면 true. */
  install(): Promise<boolean>;
  /** 이전 버전으로 되돌린다(앱은 멈춘 뒤). 성공하면 true. */
  revert(): Promise<boolean>;
  failed: string;
  midway: (now: string | null) => string;
  notYet: (installed: string | null) => string;
  manualRevert: string;
  /**
   * 새 버전 설치를 실제로 시작했는지. 설치 파일은 시작하면 이전 파일을 먼저 지우므로,
   * 실패했으면 package.json 버전이 그대로여도 이전 설치 파일로 되돌린다.
   */
  installStarted: () => boolean;
}

/** 설치가 실패했거나 버전이 맞지 않을 때 이전 버전으로 되돌려야 하는지. */
function needsRevert(track: Track, now: string | null, current: string): boolean {
  return now !== current || track.installStarted();
}

/**
 * 설치 파일이 pgsql 폴더도 바꾸므로 PostgreSQL 서비스도 그동안 멈춘다(돌던 경우만, 끝나면 다시 켠다).
 * 되돌리기는 이전 버전 설치 파일을 같은 방법으로 실행한다(업데이트 전에 받아 둔다).
 */
function exeTrack(d: UpdateDeps, newSetup: string, oldSetup: string, resumed = false): Track {
  const { run, err } = d;
  let started = resumed;
  // 업데이트 전 PostgreSQL이 돌고 있었는지는 처음 한 번만 본다. 새 버전에서 시작이 실패해 멈춰 있어도,
  // 되돌릴 때 이전 파일로 다시 켜야 하므로.
  let pgWasRunning: boolean | null = resumed ? true : null;
  const runSetup = async (file: string, isNew: boolean) => {
    const pg = await serviceState(run, PG_SERVICE);
    const pgRunningNow = pg !== "Missing" && pg !== "Stopped";
    if (pgWasRunning === null) pgWasRunning = pgRunningNow;
    if (pgRunningNow && !(await stopService(run, PG_SERVICE))) {
      err(`${PG_SERVICE} 서비스를 멈추지 못해 설치 파일을 실행하지 않았어요.`);
      return false;
    }
    if (isNew) started = true;
    const r = await run(file, INSTALLER_ARGS, { inherit: true });
    if (r.notStarted) {
      err(blockedMessage(file));
      // 켜지지도 않았으니 파일은 그대로다.
      if (isNew) started = false;
    } else if (r.code !== 0) err(installerExitMessage(r.code));
    // 7·8은 파일을 바꾸기 전 준비 단계에서 멈춘 것: 이전 설치 파일로 되돌리지 않고 지금 파일로 서비스만 다시 켠다.
    if (isNew && PREPARE_FAILED.has(r.code ?? -1)) started = false;
    if (pgWasRunning && !(await startService(run, PG_SERVICE))) {
      err(`${PG_SERVICE} 서비스를 다시 시작하지 못했어요.`);
      return false;
    }
    return r.code === 0;
  };
  return {
    installing: `새 버전 설치 중(${path.basename(newSetup)})…`,
    install: () => runSetup(newSetup, true),
    revert: () => runSetup(oldSetup, false),
    installStarted: () => started,
    failed: "새 버전 설치 파일을 실행하지 못했어요. 앱은 이전 버전 그대로예요.",
    midway: (now) => `설치 파일이 도중에 실패했어요(지금 ${now ?? "설치 폴더를 읽을 수 없음"}).`,
    notYet: (installed) => `설치 파일을 실행했는데 버전이 바뀌지 않았어요(지금 ${installed ?? "알 수 없음"}).`,
    manualRevert: `Stop-Service ${PG_SERVICE}; & "${oldSetup}" ${INSTALLER_ARGS.join(" ")}; Start-Service ${PG_SERVICE}`,
  };
}

/** 설치 파일을 Windows가 켜 주지 않을 때(서명이 없는 파일이라 스마트 앱 컨트롤이나 백신이 막을 수 있다). */
function blockedMessage(file: string): string {
  return `Windows가 설치 파일(${path.win32.basename(file)})을 켜지 못하게 막았어요. Windows 보안의 스마트 앱 컨트롤이나 백신을 확인하세요.`;
}

/** 설치 파일이 이 PC에서 켜지는지 앱을 멈추기 전에 본다. 켜지면 표시 파일이 생긴다. */
async function canRunSetup(run: Runner, file: string, dir: string): Promise<boolean> {
  const mark = path.join(dir, "probe.txt");
  fs.rmSync(mark, { force: true });
  await run(file, [...PROBE_ARGS, `/PROBE=${mark}`], { timeoutMs: 120_000 });
  const ok = fs.existsSync(mark);
  fs.rmSync(mark, { force: true });
  return ok;
}

/** Inno Setup 종료 코드 중 파일을 바꾸기 전(준비 단계)에 멈춘 것. */
const PREPARE_FAILED = new Set([7, 8]);

/**
 * 설치 파일의 종료 코드 설명(Inno Setup). 7·8은 파일을 바꾸기 전 준비 단계(Visual C++ 런타임 확인·설치)에서 멈춘 것.
 */
export function installerExitMessage(code: number | null): string {
  if (code === 8) return "설치 파일이 준비 단계에서 멈췄어요: Visual C++ 런타임을 깔았지만 Windows를 다시 시작해야 마무리돼요. Windows를 다시 시작한 뒤 다시 업데이트하세요.";
  if (code === 7) return "설치 파일이 준비 단계에서 멈췄어요(Visual C++ 런타임을 확인하거나 깔지 못함). 프로그램 파일은 바꾸지 않았어요. 설치 기록(%TEMP%\\Setup Log*.txt)을 확인하세요.";
  return `설치 파일이 오류 코드 ${code ?? "없음"}로 끝났어요.`;
}

export async function runUpdate(o: UpdateOptions, d: UpdateDeps): Promise<number> {
  if (o.check || !d.acquireLock || d.platform !== "win32") return runUpdateUnlocked(o, d);
  // 화면·터미널 공통 잠금: 받기·백업·서비스 변경보다 먼저 잡는다. 못 잡으면 진행 상황도 쓰지 않는다(진행 중인 쪽 기록을 덮지 않게).
  let lock: LockResult;
  try {
    lock = d.acquireLock();
  } catch (e) {
    d.err(`업데이트 잠금을 잡지 못해 업데이트하지 않았어요: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  if (!lock.ok) {
    d.err(busyMessage(lock.holder));
    return 1;
  }
  try {
    return await runUpdateUnlocked(o, d);
  } finally {
    lock.release();
  }
}

export function busyMessage(holder: LockInfo | null): string {
  const what =
    holder?.owner === "screen"
      ? "책임자 화면에서 띄운 업데이트가 이미 진행 중이에요."
      : holder?.owner === "cli"
        ? `다른 pos update가 이미 진행 중이에요(프로세스 ${holder.pid}).`
        : "다른 업데이트가 진행 중인 것 같아요(잠금 파일을 읽지 못했어요).";
  return `${what} 끝난 뒤 다시 하세요. 아무것도 받거나 바꾸지 않았어요. 진행 중인 업데이트가 없는데도 이 안내가 계속 나오면 Windows를 다시 시작한 뒤 다시 하세요.`;
}

async function runUpdateUnlocked(o: UpdateOptions, d: UpdateDeps): Promise<number> {
  if (o.check || !d.onStatus) return updateInner(o, d, () => undefined);
  // 진행 상황: 실제로 바꾸기 시작한 뒤(started)에만 남긴다. 마지막 오류 한 줄을 결과에 붙인다.
  let lastError = "";
  let outcome = "";
  let started: UpdateStatus | null = null;
  const now = d.now ?? (() => new Date());
  const inner: UpdateDeps = {
    ...d,
    err: (m) => {
      if (m.trim()) lastError = m.trim();
      d.err(m);
    },
    outcome: (m) => {
      outcome = m;
    },
  };
  let code: number;
  try {
    code = await updateInner(o, inner, (from, to) => {
      started = { state: "running", from, to, startedAt: now().toISOString() };
      d.onStatus!(started);
    });
  } catch (e) {
    // 예상하지 못한 예외도 결과(done, 실패)를 남긴 뒤 잠금을 놓는다. 화면이 running·queued 기록만 보고 막히지 않게.
    inner.err(`업데이트 중 오류가 났어요: ${e instanceof Error ? e.message : String(e)}`);
    code = 1;
  }
  const s = started as UpdateStatus | null;
  const end = { state: "done" as const, finishedAt: now().toISOString(), ok: code === 0, ...(code === 0 ? {} : { message: (outcome || lastError).slice(0, 300) }) };
  if (s) d.onStatus({ ...s, ...end });
  // 화면에서 띄웠는데 바꾸기 전에 끝남: 기다리는 표시(queued)가 남지 않게 결과를 남긴다.
  else if (o.queuedTo) d.onStatus({ from: d.currentVersion, to: o.queuedTo, startedAt: now().toISOString(), ...end });
  return code;
}

async function updateInner(o: UpdateOptions, d: UpdateDeps, markStarted: (from: string, to: string) => void): Promise<number> {
  const { run, log, err } = d;
  if (d.platform !== "win32") {
    err("pos update는 Windows 메인 PC에서 써요.");
    return 2;
  }
  if (!parseVersion(d.currentVersion)) {
    err(`지금 버전을 읽지 못했어요(${d.currentVersion}).`);
    return 1;
  }
  let latest: string;
  try {
    latest = await d.latestVersion();
  } catch (e) {
    err((e as Error).message);
    return 1;
  }
  if (!isNewer(latest, d.currentVersion)) {
    log(`이미 최신 버전이에요(${d.currentVersion}).`);
    return 0;
  }
  log(`새 버전이 있어요: ${d.currentVersion} → ${latest}`);
  if (o.check) return 0;

  if (!(await isElevated(run))) {
    err("서비스를 멈추고 다시 띄워야 해서 관리자 권한 PowerShell에서 실행해야 해요.");
    return 1;
  }
  const g = d.install;
  if (!g) {
    err(notInstalledMessage("pos update"));
    return 1;
  }
  const missing = missingApps(g, ["pos", "node"]);
  if (missing.length) {
    err(missingMessage(g, missing));
    return 1;
  }
  if (d.runningInstallNode) {
    err("설치 폴더의 Node로 돌고 있어 업데이트할 수 없어요(설치 파일이 그 파일을 바꿔야 해요). 관리자 권한 PowerShell에서 pos update로 다시 실행하세요.");
    return 1;
  }
  // 새 버전 폴더도 이 권한을 물려받도록, 받기 전에 한 번 더 막아 둔다.
  if (!(await lockInstall(run, g))) {
    err(`${g.root} 폴더를 관리자만 고칠 수 있게 막지 못해 업데이트하지 않았어요.`);
    return 1;
  }
  if (!d.backup) {
    err("설정에 백업 폴더(BACKUP_DIR)가 없어 업데이트 전 백업을 할 수 없어요. pos.env에 정한 뒤 다시 하세요.");
    return 1;
  }
  if (!o.yes) {
    if (!d.ask) {
      err("확인 없이 진행하려면 pos update --yes");
      return 2;
    }
    const a = (await d.ask(`업데이트하는 동안 앱이 잠깐 멈춰요. 진행할까요? (y/N) `)).trim().toLowerCase();
    if (a !== "y" && a !== "yes") {
      log("그만뒀어요.");
      return 1;
    }
  }

  // 앱을 멈추기 전에 새 버전과 지금 버전의 설치 파일을 받아 확인해 둔다(되돌릴 때 쓸 것까지).
  let newSetup: string;
  let oldSetup: string;
  try {
    log("설치 파일 받는 중…");
    newSetup = await d.fetchInstaller(latest, g.updates);
    oldSetup = await d.fetchInstaller(d.currentVersion, g.updates);
  } catch (e) {
    err(`설치 파일을 받지 못해 업데이트하지 않았어요: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  // 여기까지는 앱이 그대로 돈다. 켜지지 않는 설치 파일이나 모자란 디스크로 앱을 멈추지 않는다.
  const free = d.freeBytes?.() ?? null;
  if (free !== null && free < MIN_FREE_BYTES) {
    err(`설치 디스크의 빈 곳이 모자라 업데이트하지 않았어요(${(free / 1024 ** 3).toFixed(1)}GB 남음, 1.5GB 필요).`);
    return 1;
  }
  for (const file of [newSetup, oldSetup]) {
    if (await canRunSetup(run, file, g.updates)) continue;
    err(`${blockedMessage(file)} 업데이트하지 않았고, 앱은 그대로예요.`);
    return 1;
  }
  const track = exeTrack(d, newSetup, oldSetup);
  markStarted(d.currentVersion, latest);

  // 2. 앱 멈춤: 백업 뒤에 들어온 방문·제공이 복구용 백업에서 빠지지 않게, 앱 쓰기를 먼저 막는다(PostgreSQL은 켜 둔다).
  // 원래 돌고 있던 경우에만 멈추고, 끝나거나 실패하면 그때만 다시 켠다(관리자가 일부러 멈춰 둔 앱은 켜지 않는다).
  let wasRunning = false;
  const restart = async () => {
    if (wasRunning && !(await startService(run, APP_SERVICE))) err(`${APP_SERVICE} 서비스를 다시 시작하지 못했어요. Start-Service ${APP_SERVICE}로 시작하세요.`);
  };
  try {
    const before = await serviceState(run, APP_SERVICE);
    wasRunning = before !== "Missing" && before !== "Stopped";
    if (wasRunning && !(await stopService(run, APP_SERVICE))) {
      err(`${APP_SERVICE} 서비스를 멈추지 못해 업데이트하지 않았어요.`);
      return 1;
    }
    // 서비스가 아니라 pos start로 직접 띄운 앱이 같은 DB에 계속 쓰고 있으면 백업 뒤 기록이 빠진다: 시작하지 않는다.
    if (await d.appListening(d.port)) {
      err(`앱이 아직 ${d.port}번 포트에서 돌고 있어요(pos start로 직접 띄운 창 등). 그 창을 닫은 뒤 다시 하세요. 아무것도 바꾸지 않았어요.`);
      await restart();
      return 1;
    }
  } catch (e) {
    // 서비스 상태를 읽거나 포트를 보다 예외: 아무것도 바꾸지 않았으니 원래 앱만 되살린다.
    err(`앱을 멈추는 단계에서 오류가 나 업데이트하지 않았어요: ${e instanceof Error ? e.message : String(e)}`);
    try {
      await restart();
    } catch {
      err(`${APP_SERVICE} 서비스를 다시 시작하지 못했어요. Start-Service ${APP_SERVICE}로 시작하세요.`);
    }
    return 1;
  }
  const s: UpdateState = { backupFile: null, installTried: false };
  const ctx: Ctx = { d, g, track, latest, wasRunning, restart, s, newSetup, oldSetup };
  return await guarded(ctx, () => afterStop(ctx));
}

/** 바꾸는 단계를 돌린다. 예상하지 못한 오류로 끝나도 앱을 되살리고, 끝나면(어떻게 끝나든) 이어서 하기 기록을 치운다. */
async function guarded(ctx: Ctx, body: () => Promise<number>): Promise<number> {
  const { d, g, track, restart, s } = ctx;
  const { err } = d;
  try {
    return await body();
  } catch (e) {
    // 예상하지 못한 오류(DB 연결, PowerShell 실행 등): 버전이 바뀌었으면 되돌리고, 아니면 원래 앱을 다시 켠다.
    err(`업데이트 중 오류가 났어요: ${e instanceof Error ? e.message : String(e)}`);
    try {
      // 새 버전을 깔기 시작한 뒤에는 이전 버전이 확인될 때만 그대로 다시 켠다(앱 폴더가 없거나 깨졌으면 되돌린다).
      if (s.installTried && needsRevert(track, readVersion(g.appDir), d.currentVersion)) await rollback(ctx, s.backupFile!, "업데이트 중 오류가 났어요.");
      else await restart();
    } catch (e2) {
      err(`되돌리는 중에도 오류가 났어요: ${e2 instanceof Error ? e2.message : String(e2)}. Start-Service ${APP_SERVICE}로 앱 상태를 확인하세요.`);
    }
    return 1;
  } finally {
    if (!s.stuck) await d.journal?.clear().catch((e: Error) => d.log(`이어서 하기 기록을 치우지 못했어요: ${e.message}`));
  }
}

/** 새 버전을 깔기 시작했거나 되돌리는 중이라고 남긴다. 남기지 못해도 업데이트는 한다(PC가 꺼지지 않으면 쓰이지 않는다). */
async function note(c: Ctx, phase: UpdateJournal["phase"], backupFile: string) {
  const j = c.d.journal;
  if (!j) return;
  const why = await j
    .save({ phase, from: c.d.currentVersion, to: c.latest, newSetup: c.newSetup, oldSetup: c.oldSetup, backupFile, appWasRunning: c.wasRunning, startedAt: (c.d.now ?? (() => new Date()))().toISOString() })
    .catch((e: Error) => e.message);
  if (why) c.d.log(`도중에 꺼질 때를 위한 기록을 남기지 못했어요: ${why}`);
}

/**
 * 도중에 PC가 꺼졌던 업데이트를 이어서 끝낸다. 부팅 때 도는 작업이 설치 파일을 다시 실행하고 PostgreSQL을 켠 뒤 부른다.
 * 새 버전이 다 깔렸으면 구조 변경부터 이어서 하고, 아니면 이전 버전으로 되돌린다.
 */
export async function resumeUpdate(j: UpdateJournal, deps: UpdateDeps): Promise<number> {
  const g = deps.install;
  if (!g) {
    deps.err(notInstalledMessage("pos update"));
    return 1;
  }
  const status: UpdateStatus = { state: "running", from: j.from, to: j.to, startedAt: j.startedAt };
  let lastError = "";
  let outcome = "";
  const d: UpdateDeps = {
    ...deps,
    currentVersion: j.from,
    err: (m) => {
      if (m.trim()) lastError = m.trim();
      deps.err(m);
    },
    outcome: (m) => {
      outcome = m;
    },
  };
  d.onStatus?.(status);
  d.log(`도중에 멈춘 업데이트를 이어서 해요: ${j.from} → ${j.to}(${j.phase === "install" ? "새 버전" : "되돌리기"}).`);
  const restart = async () => {
    if (j.appWasRunning && !(await startService(d.run, APP_SERVICE))) d.err(`${APP_SERVICE} 서비스를 다시 시작하지 못했어요. Start-Service ${APP_SERVICE}로 시작하세요.`);
  };
  const ctx: Ctx = {
    d,
    g,
    track: exeTrack(d, j.newSetup, j.oldSetup, true),
    latest: j.to,
    wasRunning: j.appWasRunning,
    restart,
    s: { backupFile: j.backupFile, installTried: true },
    newSetup: j.newSetup,
    oldSetup: j.oldSetup,
  };
  const code = await guarded(ctx, async () => {
    if (d.dbReady) await d.dbReady();
    if (j.phase === "install") return await finishNew(ctx, j.backupFile);
    if (readVersion(g.appDir) === j.from) await settleOld(ctx, j.backupFile, "업데이트 도중에 PC가 꺼졌어요.");
    else await rollback(ctx, j.backupFile, "업데이트 도중에 PC가 꺼졌어요.");
    return 1;
  });
  // 이어서 해도 안 되면 켤 때마다 되풀이하지 않는다.
  if (ctx.s.stuck) await d.journal?.clear().catch(() => undefined);
  const finishedAt = (d.now ?? (() => new Date()))().toISOString();
  d.onStatus?.({ ...status, state: "done", finishedAt, ok: code === 0, ...(code === 0 ? {} : { message: (outcome || lastError).slice(0, 300) }) });
  return code;
}

interface UpdateState {
  backupFile: string | null;
  /** 새 버전 받기를 시작했는지. 그 뒤로는 설치 폴더가 이전 버전인지 확인한 뒤에만 다시 켠다. */
  installTried: boolean;
  /** 되돌리지도 못했다. 이어서 하기 기록을 남겨, PC를 다시 켜면 한 번 더 해 본다. */
  stuck?: boolean;
}

interface Ctx {
  d: UpdateDeps;
  g: InstallPaths;
  track: Track;
  latest: string;
  wasRunning: boolean;
  restart: () => Promise<void>;
  s: UpdateState;
  newSetup: string;
  oldSetup: string;
}

/** 앱을 멈춘 뒤의 3~6단계. 실패하면 스스로 되돌리고 1을 돌려준다. 예외는 runUpdate가 받아 앱을 되살린다. */
async function afterStop(c: Ctx): Promise<number> {
  const { d, g, track, restart, s } = c;
  const { log, err } = d;
  const backup = d.backup!;
  // 3. 백업(실패 결과든 예외든 같은 길: 받지 않고 원래 앱을 다시 켠다)
  log("업데이트 전 백업 중…");
  let b: BackupResult;
  try {
    b = await backup();
  } catch (e) {
    b = { ok: false, reason: "dump_failed", message: e instanceof Error ? e.message : String(e) };
  }
  if (!b.ok) {
    err(`업데이트 전 백업에 실패해 업데이트하지 않았어요: ${b.message}`);
    await restart();
    return 1;
  }
  s.backupFile = b.file;
  log(`백업: ${b.file}`);

  // 4. 새 버전
  await note(c, "install", b.file);
  log(track.installing);
  s.installTried = true;
  if (!(await track.install())) {
    const now = readVersion(g.appDir);
    if (needsRevert(track, now, d.currentVersion)) {
      // 도중에 실패해 버전이 바뀌었거나 설치 폴더가 깨졌다(설치 파일은 시작만 해도 이전 파일을 지운다): 그대로 다시 켜지 않고 이전 버전으로 되돌린다.
      err(track.midway(now));
      await rollback(c, b.file, "새 버전을 깔다가 멈췄어요.");
      return 1;
    }
    err(track.failed);
    await restart();
    return 1;
  }
  return await finishNew(c, b.file);
}

/** 새 버전을 깐 뒤의 5~6단계. */
async function finishNew(c: Ctx, backupFile: string): Promise<number> {
  const { d, g, track, latest, wasRunning } = c;
  const { run, log, err } = d;
  const installed = readVersion(g.appDir);
  if (installed !== latest) {
    err(track.notYet(installed));
    await rollback(c, backupFile, "새 버전이 제대로 깔리지 않았어요.");
    return 1;
  }

  // 5. 새 버전의 마이그레이션(새 코드로 돌리려고 따로 띄운다). 화면에서 띄운 업데이트는 창이 없어, 출력을 모아 기록에 남긴다.
  const mig = await run(g.node, [g.cli, "migrate"], { env: childEnv(process.env, { POS_ENV_FILE: d.envFile }) });
  if (mig.stdout.trim()) log(mig.stdout.trim());
  if (mig.stderr.trim()) log(mig.stderr.trim());
  if (mig.code !== 0) {
    err("새 버전의 DB 구조 변경(pos migrate)에 실패했어요.");
    await rollback(c, backupFile, "새 버전에 맞게 DB를 바꾸지 못했어요.");
    return 1;
  }

  // 6. 시작·확인(원래 돌던 앱만)
  if (wasRunning) {
    if (!(await startService(run, APP_SERVICE)) || !(await d.waitForHealth(d.port, d.host))) {
      err("새 버전이 시작되지 않았어요.");
      await rollback(c, backupFile, "새 버전이 켜지지 않았어요.");
      return 1;
    }
  } else {
    log("앱 서비스가 등록돼 있지 않거나 멈춰 있던 상태라 시작하지 않았어요(Start-Service FoodBankPOS 또는 pos service install).");
  }
  log(`업데이트 완료: ${d.currentVersion} → ${latest}`);
  return 0;
}

export function readVersion(appDir: string): string | null {
  try {
    const v = (JSON.parse(fs.readFileSync(path.join(appDir, "server", "package.json"), "utf8")) as { version?: unknown }).version;
    return typeof v === "string" && parseVersion(v) ? v : null;
  } catch {
    return null;
  }
}

/** 이전 버전으로 되돌리고 서비스를 다시 띄운다. why: 책임자 화면에 보일 까닭. */
async function rollback(c: Ctx, backupFile: string, why: string) {
  const { d, g, track } = c;
  const { run, log, err } = d;
  log(`이전 버전 ${d.currentVersion}으로 되돌리는 중…`);
  await note(c, "revert", backupFile);
  const stuck = `${why} 이전 버전으로 되돌리지도 못했어요. 메인 PC의 FoodBankPOS\\logs 폴더에서 업데이트 기록을 확인하세요.`;
  if ((await serviceState(run, APP_SERVICE)) !== "Missing" && !(await stopService(run, APP_SERVICE))) {
    // 돌고 있을지 모르는 프로세스 밑에서 버전을 바꾸지 않는다.
    err(`${APP_SERVICE} 서비스를 멈추지 못해 되돌리지 않았어요. Stop-Service ${APP_SERVICE} 뒤 ${track.manualRevert}, Start-Service ${APP_SERVICE}를 직접 하세요.`);
    showRestore(c, backupFile);
    d.outcome?.(stuck);
    c.s.stuck = true;
    return;
  }
  if (!(await track.revert()) || readVersion(g.appDir) !== d.currentVersion) {
    err(`되돌리지 못했어요. ${track.manualRevert}을(를) 직접 실행하세요.`);
    showRestore(c, backupFile);
    d.outcome?.(stuck);
    c.s.stuck = true;
    return;
  }
  log(`이전 버전 ${d.currentVersion} 파일로 되돌렸어요.`);
  await settleOld(c, backupFile, why);
}

/** 이전 버전의 파일로 되돌린 뒤: DB가 새 구조면 업데이트 전 백업으로 되살리고, 앱을 켜서 확인한다. */
async function settleOld(c: Ctx, backupFile: string, why: string) {
  const { d, wasRunning } = c;
  const { run, log, err } = d;
  // DB와 앱을 따로 확인한다(설치 파일은 PostgreSQL 프로그램도 바꾼다).
  let dbOk = true;
  if (d.dbReady) {
    dbOk = await d.dbReady();
    if (dbOk) log("DB: 접속돼요.");
    else err(`DB에 접속하지 못했어요. Get-Service ${PG_SERVICE}로 PostgreSQL 서비스를 확인하고 Start-Service ${PG_SERVICE}로 시작하세요.`);
  }
  // 이전 버전은 새 버전이 구조를 바꾼 DB를 열지 않는다. 앱을 멈춘 뒤에 받은 백업이라 되살려도 빠지는 기록이 없다.
  if (dbOk && d.restoreDb) {
    const r = await d.restoreDb(backupFile);
    if (r.state === "restored") log(`DB도 업데이트 전 백업으로 되돌렸어요. 새 버전이 바꾼 DB는 ${r.kept}에 남겨 뒀어요.`);
    if (r.state === "failed") {
      dbOk = false;
      err(`DB를 업데이트 전으로 되돌리지 못했어요: ${r.message}`);
    }
  }
  if (wasRunning) {
    if ((await startService(run, APP_SERVICE)) && (await d.waitForHealth(d.port, d.host))) {
      log(`앱: 이전 버전 ${d.currentVersion}으로 다시 돌고 있어요.`);
      d.outcome?.(`${why} 이전 버전으로 되돌렸고, 기록은 그대로예요.`);
      return;
    }
    err(`이전 버전도 시작되지 않았어요. Start-Service ${APP_SERVICE} 뒤 pos service status로 확인하세요.`);
  } else if (dbOk) {
    d.outcome?.(`${why} 이전 버전으로 되돌렸고, 기록은 그대로예요.`);
    return;
  }
  showRestore(c, backupFile);
  d.outcome?.(`${why} 이전 버전으로 되돌렸지만 앱이 켜지지 않아요. 메인 PC의 FoodBankPOS\\logs 폴더에서 업데이트 기록을 확인하세요.`);
}

/** 저절로 되돌리지 못했을 때, 업데이트 전 백업으로 직접 되살리는 순서를 보인다. */
function showRestore({ d, g }: Ctx, backupFile: string) {
  d.err("");
  d.err("앱이 켜지지 않거나 이상하면 업데이트 전 백업으로 되살리세요:");
  for (const line of restoreSteps(backupFile, d.restoreArgs, g.pgBin)) d.err(`  ${line}`);
}

/**
 * 업데이트 전 백업으로 되살리는 순서(안내만). 풀어 낸 파일은 외장 디스크가 아니라 메인 PC의 내 문서에 둔다.
 * PATH에는 pos만 있어 PostgreSQL 도구는 설치 폴더의 전체 경로(pgBin)로 적는다.
 */
export function restoreSteps(backupFile: string, restoreArgs: string, pgBin: string): string[] {
  const dump = "$env:USERPROFILE\\Documents\\foodbank-restore.dump";
  return [
    `1. Stop-Service ${APP_SERVICE}`,
    `2. pos decrypt-backup "${backupFile}" "${dump}"   (암호: 설정 파일의 BACKUP_PASSWORD)`,
    `3. & "${pgBin}\\psql.exe" -v ON_ERROR_STOP=1 ${restoreArgs} -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"`,
    `4. & "${pgBin}\\pg_restore.exe" --single-transaction --exit-on-error --no-owner ${restoreArgs} "${dump}"`,
    "   (3·4에서 암호를 물으면 설정 파일 DATABASE_URL의 암호)",
    "5. pos after-restore   (DB 구조를 맞추고 메인 PC 말고 모든 PC를 중지해요. 실패하면 앱을 켜지도 풀어 낸 파일을 지우지도 마세요)",
    `6. Start-Service ${APP_SERVICE}`,
    `7. 다 되면 ${dump} 파일을 지우세요(고객 정보가 암호 없이 들어 있어요). 책임자가 PC 탭에서 재연결하고, 직원 탭에서 그만둔 사람을 다시 지워 주세요.`,
  ];
}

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
  scoop,
  scoopInstall,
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
 * 4. 새 버전 받기: Scoop 설치는 scoop update pos --global, .exe 설치는 받아 둔 설치 파일을 조용히 실행
 * 5. 새 버전의 pos migrate → 6. 서비스 시작, /api/health 확인
 * 5·6이 실패하면 이전 버전으로 되돌리고(scoop reset pos@이전 또는 이전 버전 설치 파일) 3번 백업으로 되살리는 방법을 알려 준다.
 * DB를 스스로 덮어쓰지 않는다.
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

/** .exe 설치 파일 이름. 릴리스에 이 이름과 .sha256이 붙는다. */
export const installerName = (version: string) => `FoodBankPOS-Setup-${version}.exe`;

export interface UpdateOptions {
  check?: boolean;
  yes?: boolean;
  /** 관리직 화면에서 띄운 업데이트의 목표 버전. 바꾸기 전에 끝나도(이미 최신, 권한 없음 등) 결과를 남긴다. */
  queuedTo?: string;
}

/** 업데이트 진행 상황(관리직 화면이 읽는다). 경로·비밀값은 넣지 않는다. */
export interface UpdateStatus {
  /** queued: 관리직 화면에서 눌러 업데이트 작업을 띄움. running: pos update가 바꾸는 중. done: 끝남. */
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
  /** Scoop 전체 설치 위치를 찾을 환경 변수. */
  env: NodeJS.ProcessEnv;
  envFile: string;
  /** pg_restore 접속 인자(암호 없이). 예: -h 127.0.0.1 -p 5432 -U pos -d foodbank_pos */
  restoreArgs: string;
  /** 앱이 바인딩하는 주소(설정의 HOST). 상태 확인을 이 주소로 한다. */
  host: string;
  waitForHealth: (port: number, host: string) => Promise<boolean>;
  /** 앱 포트를 누가 듣고 있는지(설정한 HOST와 루프백 모두). 서비스 말고 pos start로 직접 띄운 앱을 찾는다. */
  appListening: (port: number) => Promise<boolean>;
  /** 프로그램 위치. 없으면 Scoop 전체 설치. */
  install?: InstallPaths;
  /** .exe 설치: 그 버전의 설치 파일을 받아 확인(sha256)한 뒤 경로를 돌려준다. 받지 못하면 예외. */
  fetchInstaller?: (version: string) => Promise<string>;
  /** 진행 상황을 남긴다(시작할 때와 끝날 때). */
  onStatus?: (s: UpdateStatus) => void;
  /** .exe 설치: 이 프로세스가 설치 폴더의 node.exe로 돌고 있는지. 그러면 설치 파일이 그 파일을 바꿀 수 없다. */
  runningInstallNode?: boolean;
  /** 화면·터미널 공통 업데이트 잠금을 잡는다(받기·서비스 변경 전에). 누가 잡고 있으면 아무것도 바꾸지 않고 그만둔다. */
  acquireLock?: () => LockResult;
  /** DB에 접속되는지(잠깐 기다리며 확인). 되돌린 뒤 DB와 앱을 따로 확인한다. */
  dbReady?: () => Promise<boolean>;
  now?: () => Date;
}

/** 새 버전을 받고 되돌리는 방법(설치 방식마다 다름). */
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
   * 새 버전 설치를 실제로 시작했는지(.exe 설치만). 설치 파일은 시작하면 이전 파일을 먼저 지우므로,
   * 실패했으면 package.json 버전이 그대로여도 이전 설치 파일로 되돌린다. 없으면 버전으로만 판단한다(Scoop).
   */
  installStarted?: () => boolean;
}

/** 설치가 실패했거나 버전이 맞지 않을 때 이전 버전으로 되돌려야 하는지. */
function needsRevert(track: Track, now: string | null, current: string): boolean {
  return now !== current || (track.installStarted?.() ?? false);
}

function scoopTrack(d: UpdateDeps): Track {
  const { run } = d;
  return {
    installing: "새 버전 받는 중(scoop update pos --global)…",
    async install() {
      const buckets = await scoop(run, ["update"], { inherit: true });
      if (buckets.code !== 0) return false;
      return (await scoop(run, ["update", "pos", "--global"], { inherit: true })).code === 0;
    },
    async revert() {
      return (await scoop(run, ["reset", `pos@${d.currentVersion}`], { inherit: true })).code === 0;
    },
    failed: "scoop update에 실패했어요. 앱은 이전 버전 그대로예요.",
    // Scoop이 도중에 실패해 버전이 바뀌었거나, 기존 current를 끊은 뒤 새 버전 설치가 실패해 current가 없다.
    midway: (now) => `scoop update가 도중에 실패했어요(지금 ${now ?? "설치 폴더를 읽을 수 없음"}).`,
    notYet: (installed) => `Scoop이 아직 새 버전을 받지 않았어요(지금 ${installed ?? "알 수 없음"}). 매니페스트가 새 버전을 가리키는지 확인하세요.`,
    manualRevert: `scoop reset pos@${d.currentVersion}`,
  };
}

/**
 * .exe 설치: 설치 파일이 pgsql 폴더도 바꾸므로 PostgreSQL 서비스도 그동안 멈춘다(돌던 경우만, 끝나면 다시 켠다).
 * 되돌리기는 이전 버전 설치 파일을 같은 방법으로 실행한다(업데이트 전에 받아 둔다).
 */
function exeTrack(d: UpdateDeps, newSetup: string, oldSetup: string): Track {
  const { run, err } = d;
  let started = false;
  // 업데이트 전 PostgreSQL이 돌고 있었는지는 처음 한 번만 본다. 새 버전에서 시작이 실패해 멈춰 있어도,
  // 되돌릴 때 이전 파일로 다시 켜야 하므로.
  let pgWasRunning: boolean | null = null;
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
    if (r.code !== 0) err(installerExitMessage(r.code));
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
      ? "관리직 화면에서 띄운 업데이트가 이미 진행 중이에요."
      : holder?.owner === "cli"
        ? `다른 pos update가 이미 진행 중이에요(프로세스 ${holder.pid}).`
        : "다른 업데이트가 진행 중인 것 같아요(잠금 파일을 읽지 못했어요).";
  return `${what} 끝난 뒤 다시 하세요. 아무것도 받거나 바꾸지 않았어요. 진행 중인 업데이트가 없는데도 이 안내가 계속 나오면 Windows를 다시 시작한 뒤 다시 하세요.`;
}

async function runUpdateUnlocked(o: UpdateOptions, d: UpdateDeps): Promise<number> {
  if (o.check || !d.onStatus) return updateInner(o, d, () => undefined);
  // 진행 상황: 실제로 바꾸기 시작한 뒤(started)에만 남긴다. 마지막 오류 한 줄을 결과에 붙인다.
  let lastError = "";
  let started: UpdateStatus | null = null;
  const now = d.now ?? (() => new Date());
  const inner: UpdateDeps = {
    ...d,
    err: (m) => {
      if (m.trim()) lastError = m.trim();
      d.err(m);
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
  const end = { state: "done" as const, finishedAt: now().toISOString(), ok: code === 0, ...(code === 0 ? {} : { message: lastError.slice(0, 300) }) };
  if (s) d.onStatus({ ...s, ...end });
  // 화면에서 띄웠는데 바꾸기 전에 끝남: 기다리는 표시(queued)가 남지 않게 결과를 남긴다.
  else if (o.queuedTo) d.onStatus({ from: d.currentVersion, to: o.queuedTo, startedAt: now().toISOString(), ...end });
  return code;
}

async function updateInner(o: UpdateOptions, d: UpdateDeps, markStarted: (from: string, to: string) => void): Promise<number> {
  const { run, log, err } = d;
  if (d.platform !== "win32") {
    err("pos update는 Windows 서버 PC에서 써요.");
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
  const g = d.install ?? scoopInstall(d.env);
  const missing = missingApps(g, ["pos", "nodejs-lts"]);
  if (missing.length) {
    err(missingMessage(g, missing));
    return 1;
  }
  if (g.kind === "exe" && d.runningInstallNode) {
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

  // .exe 설치: 앱을 멈추기 전에 새 버전과 지금 버전의 설치 파일을 받아 확인해 둔다(되돌릴 때 쓸 것까지).
  let track: Track;
  if (g.kind === "exe") {
    if (!d.fetchInstaller) {
      err("설치 파일을 받을 방법이 없어 업데이트하지 않았어요.");
      return 1;
    }
    let newSetup: string;
    let oldSetup: string;
    try {
      log("설치 파일 받는 중…");
      newSetup = await d.fetchInstaller(latest);
      oldSetup = await d.fetchInstaller(d.currentVersion);
    } catch (e) {
      err(`설치 파일을 받지 못해 업데이트하지 않았어요: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
    track = exeTrack(d, newSetup, oldSetup);
  } else {
    track = scoopTrack(d);
  }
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
  const ctx: Ctx = { d, g, track, latest, wasRunning, restart, s };
  try {
    return await afterStop(ctx);
  } catch (e) {
    // 예상하지 못한 오류(DB 연결, PowerShell 실행 등): 버전이 바뀌었으면 되돌리고, 아니면 원래 앱을 다시 켠다.
    err(`업데이트 중 오류가 났어요: ${e instanceof Error ? e.message : String(e)}`);
    try {
      // 새 버전을 받기 시작한 뒤에는 이전 버전이 확인될 때만 그대로 다시 켠다(current가 없거나 깨졌으면 되돌린다).
      if (s.installTried && needsRevert(track, readVersion(g.appDir), d.currentVersion)) await rollback(ctx, s.backupFile!);
      else await restart();
    } catch (e2) {
      err(`되돌리는 중에도 오류가 났어요: ${e2 instanceof Error ? e2.message : String(e2)}. Start-Service ${APP_SERVICE}로 앱 상태를 확인하세요.`);
    }
    return 1;
  }
}

interface UpdateState {
  backupFile: string | null;
  /** 새 버전 받기를 시작했는지. 그 뒤로는 설치 폴더가 이전 버전인지 확인한 뒤에만 다시 켠다. */
  installTried: boolean;
}

interface Ctx {
  d: UpdateDeps;
  g: InstallPaths;
  track: Track;
  latest: string;
  wasRunning: boolean;
  restart: () => Promise<void>;
  s: UpdateState;
}

/** 앱을 멈춘 뒤의 3~6단계. 실패하면 스스로 되돌리고 1을 돌려준다. 예외는 runUpdate가 받아 앱을 되살린다. */
async function afterStop(c: Ctx): Promise<number> {
  const { d, g, track, latest, wasRunning, restart, s } = c;
  const { run, log, err } = d;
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
  log(track.installing);
  s.installTried = true;
  if (!(await track.install())) {
    const now = readVersion(g.appDir);
    if (needsRevert(track, now, d.currentVersion)) {
      // 도중에 실패해 버전이 바뀌었거나 설치 폴더가 깨졌다(.exe는 시작만 해도 이전 파일을 지운다): 그대로 다시 켜지 않고 이전 버전으로 되돌린다.
      err(track.midway(now));
      await rollback(c, b.file);
      return 1;
    }
    err(track.failed);
    await restart();
    return 1;
  }
  const installed = readVersion(g.appDir);
  if (installed !== latest) {
    err(track.notYet(installed));
    if (needsRevert(track, installed, d.currentVersion)) await rollback(c, b.file);
    else await restart();
    return 1;
  }

  // 5. 새 버전의 마이그레이션(새 코드로 돌리려고 따로 띄운다)
  const mig = await run(g.node, [g.cli, "migrate"], { inherit: true, env: childEnv(process.env, { POS_ENV_FILE: d.envFile }) });
  if (mig.code !== 0) {
    err("새 버전의 DB 구조 변경(pos migrate)에 실패했어요.");
    await rollback(c, b.file);
    return 1;
  }

  // 6. 시작·확인(원래 돌던 앱만)
  if (wasRunning) {
    if (!(await startService(run, APP_SERVICE)) || !(await d.waitForHealth(d.port, d.host))) {
      err("새 버전이 시작되지 않았어요.");
      await rollback(c, b.file);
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

/** 이전 버전으로 되돌리고 서비스를 다시 띄운 뒤, 백업으로 되살리는 방법을 알려 준다. DB는 건드리지 않는다. */
async function rollback(c: Ctx, backupFile: string) {
  const { d, g, track, wasRunning } = c;
  const { run, log, err } = d;
  log(`이전 버전 ${d.currentVersion}으로 되돌리는 중…`);
  if ((await serviceState(run, APP_SERVICE)) !== "Missing" && !(await stopService(run, APP_SERVICE))) {
    // 돌고 있을지 모르는 프로세스 밑에서 버전을 바꾸지 않는다.
    err(`${APP_SERVICE} 서비스를 멈추지 못해 되돌리지 않았어요. Stop-Service ${APP_SERVICE} 뒤 ${track.manualRevert}, Start-Service ${APP_SERVICE}를 직접 하세요.`);
    err("");
    err("앱이 이상하면 업데이트 전 백업으로 되살리세요:");
    for (const line of restoreSteps(backupFile, d.restoreArgs)) err(`  ${line}`);
    err("자동으로 DB를 덮어쓰지 않았어요.");
    return;
  }
  const back = (await track.revert()) && readVersion(g.appDir) === d.currentVersion;
  if (!back) err(`되돌리지 못했어요. ${track.manualRevert}을(를) 직접 실행하세요.`);
  else {
    log(`이전 버전 ${d.currentVersion} 파일로 되돌렸어요.`);
    // DB와 앱을 따로 확인한다(설치 파일은 PostgreSQL 프로그램도 바꾼다).
    if (d.dbReady) {
      if (await d.dbReady()) log("DB: 접속돼요.");
      else err(`DB에 접속하지 못했어요. Get-Service ${PG_SERVICE}로 PostgreSQL 서비스를 확인하고 Start-Service ${PG_SERVICE}로 시작하세요.`);
    }
    if (wasRunning) {
      const ok = (await startService(run, APP_SERVICE)) && (await d.waitForHealth(d.port, d.host));
      if (ok) log(`앱: 이전 버전 ${d.currentVersion}으로 다시 돌고 있어요.`);
      else err(`이전 버전도 시작되지 않았어요. Start-Service ${APP_SERVICE} 뒤 pos service status로 확인하세요.`);
    }
  }
  err("");
  err("DB에 새 버전의 구조 변경이 일부 들어갔을 수 있어요. 앱이 이상하면 업데이트 전 백업으로 되살리세요:");
  for (const line of restoreSteps(backupFile, d.restoreArgs)) err(`  ${line}`);
  err("자동으로 DB를 덮어쓰지 않았어요.");
}

/** 업데이트 전 백업으로 되살리는 순서(안내만). 풀어 낸 파일은 외장 디스크가 아니라 서버 PC의 내 문서에 둔다. */
export function restoreSteps(backupFile: string, restoreArgs: string): string[] {
  const dump = "$env:USERPROFILE\\Documents\\foodbank-restore.dump";
  return [
    `1. Stop-Service ${APP_SERVICE}`,
    `2. pos decrypt-backup "${backupFile}" "${dump}"   (암호: 설정 파일의 BACKUP_PASSWORD)`,
    `3. psql ${restoreArgs} -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"`,
    `4. pg_restore --single-transaction --exit-on-error --no-owner ${restoreArgs} "${dump}"`,
    "   (3·4에서 암호를 물으면 설정 파일 DATABASE_URL의 암호)",
    `5. Start-Service ${APP_SERVICE}`,
    `6. 다 되면 ${dump} 파일을 지우세요(고객 정보가 암호 없이 들어 있어요).`,
  ];
}

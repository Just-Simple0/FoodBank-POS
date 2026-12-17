import fs from "node:fs";
import path from "node:path";
import type { BackupResult } from "../auto-backup.js";
import { APP_SERVICE } from "./service.js";
import {
  childEnv,
  globalApp,
  globalPaths,
  isElevated,
  lockGlobalScoop,
  missingGlobalApps,
  missingGlobalMessage,
  scoop,
  serviceState,
  startService,
  stopService,
  type Runner,
} from "./system.js";

/**
 * `pos update`(설계 6장, Scoop 트랙).
 * 1. 새 버전 확인(GitHub Releases, 공개 저장소라 토큰 없음)
 * 2. 앱 서비스 멈춤(PostgreSQL은 켜 둠) → 3. 업데이트 전 백업(암호화, 자동 백업 폴더에 update 파일, 실패하면 앱을 다시 켬)
 * 4. scoop update pos --global → 5. 새 버전의 pos migrate → 6. 서비스 시작, /api/health 확인
 * 5·6이 실패하면 이전 버전으로 되돌리고(scoop reset pos@이전) 3번 백업으로 되살리는 방법을 알려 준다.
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

export interface UpdateOptions {
  check?: boolean;
  yes?: boolean;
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
}

export async function runUpdate(o: UpdateOptions, d: UpdateDeps): Promise<number> {
  const { run, log, err } = d;
  if (d.platform !== "win32") {
    err("pos update는 Scoop으로 깐 Windows 서버 PC에서 써요.");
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
  const missing = missingGlobalApps(d.env, ["pos", "nodejs-lts"]);
  if (missing.length) {
    err(missingGlobalMessage(d.env, missing));
    return 1;
  }
  const prefix = globalApp(d.env, "pos");
  // 새 버전 폴더도 이 권한을 물려받도록, 받기 전에 한 번 더 막아 둔다.
  if (!(await lockGlobalScoop(run, d.env))) {
    err(`${globalPaths(d.env).root} 폴더를 관리자만 고칠 수 있게 막지 못해 업데이트하지 않았어요.`);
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

  // 2. 앱 멈춤: 백업 뒤에 들어온 방문·제공이 복구용 백업에서 빠지지 않게, 앱 쓰기를 먼저 막는다(PostgreSQL은 켜 둔다).
  // 원래 돌고 있던 경우에만 멈추고, 끝나거나 실패하면 그때만 다시 켠다(관리자가 일부러 멈춰 둔 앱은 켜지 않는다).
  const before = await serviceState(run, APP_SERVICE);
  const wasRunning = before !== "Missing" && before !== "Stopped";
  if (wasRunning && !(await stopService(run, APP_SERVICE))) {
    err(`${APP_SERVICE} 서비스를 멈추지 못해 업데이트하지 않았어요.`);
    return 1;
  }
  const restart = async () => {
    if (wasRunning && !(await startService(run, APP_SERVICE))) err(`${APP_SERVICE} 서비스를 다시 시작하지 못했어요. Start-Service ${APP_SERVICE}로 시작하세요.`);
  };
  // 서비스가 아니라 pos start로 직접 띄운 앱이 같은 DB에 계속 쓰고 있으면 백업 뒤 기록이 빠진다: 시작하지 않는다.
  if (await d.appListening(d.port)) {
    err(`앱이 아직 ${d.port}번 포트에서 돌고 있어요(pos start로 직접 띄운 창 등). 그 창을 닫은 뒤 다시 하세요. 아무것도 바꾸지 않았어요.`);
    await restart();
    return 1;
  }
  const s: UpdateState = { backupFile: null, scoopTried: false };
  try {
    return await afterStop(d, prefix, latest, wasRunning, restart, s);
  } catch (e) {
    // 예상하지 못한 오류(DB 연결, PowerShell 실행 등): 버전이 바뀌었으면 되돌리고, 아니면 원래 앱을 다시 켠다.
    err(`업데이트 중 오류가 났어요: ${e instanceof Error ? e.message : String(e)}`);
    try {
      // Scoop을 부른 뒤에는 이전 버전이 확인될 때만 그대로 다시 켠다(current가 없거나 깨졌으면 되돌린다).
      if (s.scoopTried && readVersion(prefix) !== d.currentVersion) await rollback(d, prefix, s.backupFile!, wasRunning);
      else await restart();
    } catch (e2) {
      err(`되돌리는 중에도 오류가 났어요: ${e2 instanceof Error ? e2.message : String(e2)}. Start-Service ${APP_SERVICE}로 앱 상태를 확인하세요.`);
    }
    return 1;
  }
}

interface UpdateState {
  backupFile: string | null;
  /** scoop update를 불렀는지. 그 뒤로는 current가 이전 버전인지 확인한 뒤에만 다시 켠다. */
  scoopTried: boolean;
}

/** 앱을 멈춘 뒤의 3~6단계. 실패하면 스스로 되돌리고 1을 돌려준다. 예외는 runUpdate가 받아 앱을 되살린다. */
async function afterStop(d: UpdateDeps, prefix: string, latest: string, wasRunning: boolean, restart: () => Promise<void>, s: UpdateState): Promise<number> {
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
  log("새 버전 받는 중(scoop update pos --global)…");
  s.scoopTried = true;
  const upBuckets = await scoop(run, ["update"], { inherit: true });
  const up = upBuckets.code === 0 ? await scoop(run, ["update", "pos", "--global"], { inherit: true }) : upBuckets;
  if (up.code !== 0) {
    const now = readVersion(prefix);
    if (now !== d.currentVersion) {
      // Scoop이 도중에 실패해 버전이 바뀌었거나, 기존 current를 끊은 뒤 새 버전 설치가 실패해 current가 없다:
      // 그대로 다시 켜지 않고 이전 버전으로 되돌린다(scoop reset이 current를 다시 잇는다).
      err(`scoop update가 도중에 실패했어요(지금 ${now ?? "설치 폴더를 읽을 수 없음"}).`);
      await rollback(d, prefix, b.file, wasRunning);
      return 1;
    }
    err("scoop update에 실패했어요. 앱은 이전 버전 그대로예요.");
    await restart();
    return 1;
  }
  const installed = readVersion(prefix);
  if (installed !== latest) {
    err(`Scoop이 아직 ${latest}를 받지 않았어요(지금 ${installed ?? "알 수 없음"}). 매니페스트가 새 버전을 가리키는지 확인하세요.`);
    if (installed !== d.currentVersion) await rollback(d, prefix, b.file, wasRunning);
    else await restart();
    return 1;
  }

  // 5. 새 버전의 마이그레이션(새 코드로 돌리려고 따로 띄운다)
  const newCli = path.join(prefix, "server", "dist", "cli.js");
  const mig = await run(globalPaths(d.env).node, [newCli, "migrate"], { inherit: true, env: childEnv(process.env, { POS_ENV_FILE: d.envFile }) });
  if (mig.code !== 0) {
    err("새 버전의 DB 구조 변경(pos migrate)에 실패했어요.");
    await rollback(d, prefix, b.file, wasRunning);
    return 1;
  }

  // 6. 시작·확인(원래 돌던 앱만)
  if (wasRunning) {
    if (!(await startService(run, APP_SERVICE)) || !(await d.waitForHealth(d.port, d.host))) {
      err("새 버전이 시작되지 않았어요.");
      await rollback(d, prefix, b.file, wasRunning);
      return 1;
    }
  } else {
    log("앱 서비스가 등록돼 있지 않거나 멈춰 있던 상태라 시작하지 않았어요(Start-Service FoodBankPOS 또는 pos service install).");
  }
  log(`업데이트 완료: ${d.currentVersion} → ${latest}`);
  return 0;
}

function readVersion(prefix: string): string | null {
  try {
    const v = (JSON.parse(fs.readFileSync(path.join(prefix, "server", "package.json"), "utf8")) as { version?: unknown }).version;
    return typeof v === "string" && parseVersion(v) ? v : null;
  } catch {
    return null;
  }
}

/** 이전 버전으로 되돌리고 서비스를 다시 띄운 뒤, 백업으로 되살리는 방법을 알려 준다. DB는 건드리지 않는다. */
async function rollback(d: UpdateDeps, prefix: string, backupFile: string, wasRunning: boolean) {
  const { run, log, err } = d;
  log(`이전 버전 ${d.currentVersion}으로 되돌리는 중…`);
  if ((await serviceState(run, APP_SERVICE)) !== "Missing" && !(await stopService(run, APP_SERVICE))) {
    // 돌고 있을지 모르는 프로세스 밑에서 버전을 바꾸지 않는다.
    err(`${APP_SERVICE} 서비스를 멈추지 못해 되돌리지 않았어요. Stop-Service ${APP_SERVICE} 뒤 scoop reset pos@${d.currentVersion}, Start-Service ${APP_SERVICE}를 직접 하세요.`);
    err("");
    err("앱이 이상하면 업데이트 전 백업으로 되살리세요:");
    for (const line of restoreSteps(backupFile, d.restoreArgs)) err(`  ${line}`);
    err("자동으로 DB를 덮어쓰지 않았어요.");
    return;
  }
  const reset = await scoop(run, ["reset", `pos@${d.currentVersion}`], { inherit: true });
  const back = reset.code === 0 && readVersion(prefix) === d.currentVersion;
  if (!back) err(`되돌리지 못했어요. scoop reset pos@${d.currentVersion}을 직접 실행하세요.`);
  else if (wasRunning) {
    const ok = (await startService(run, APP_SERVICE)) && (await d.waitForHealth(d.port, d.host));
    log(ok ? `이전 버전 ${d.currentVersion}으로 다시 돌고 있어요.` : `이전 버전도 시작되지 않았어요.`);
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

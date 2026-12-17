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
  waitForHealth: (port: number) => Promise<boolean>;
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
  const hadService = (await serviceState(run, APP_SERVICE)) !== "Missing";
  if (hadService && !(await stopService(run, APP_SERVICE))) {
    err(`${APP_SERVICE} 서비스를 멈추지 못해 업데이트하지 않았어요.`);
    return 1;
  }
  const restart = async () => {
    if (hadService && !(await startService(run, APP_SERVICE))) err(`${APP_SERVICE} 서비스를 다시 시작하지 못했어요. Start-Service ${APP_SERVICE}로 시작하세요.`);
  };

  // 3. 백업
  log("업데이트 전 백업 중…");
  const b = await d.backup();
  if (!b.ok) {
    err(`업데이트 전 백업에 실패해 업데이트하지 않았어요: ${b.message}`);
    await restart();
    return 1;
  }
  log(`백업: ${b.file}`);

  // 4. 새 버전
  log("새 버전 받는 중(scoop update pos)…");
  const upBuckets = await scoop(run, ["update"], { inherit: true });
  const up = upBuckets.code === 0 ? await scoop(run, ["update", "pos", "--global"], { inherit: true }) : upBuckets;
  if (up.code !== 0) {
    const now = readVersion(prefix);
    if (now && now !== d.currentVersion) {
      // 버전은 바뀌었는데 Scoop이 도중에 실패했다: 새 버전으로 띄우지 않고 되돌린다.
      err(`scoop update가 도중에 실패했어요(지금 ${now}).`);
      await rollback(d, prefix, b.file);
      return 1;
    }
    err("scoop update에 실패했어요. 앱은 이전 버전 그대로예요.");
    await restart();
    return 1;
  }
  const installed = readVersion(prefix);
  if (installed !== latest) {
    err(`Scoop이 아직 ${latest}를 받지 않았어요(지금 ${installed ?? "알 수 없음"}). 매니페스트가 새 버전을 가리키는지 확인하세요.`);
    if (installed && installed !== d.currentVersion) await rollback(d, prefix, b.file);
    else await restart();
    return 1;
  }

  // 5. 새 버전의 마이그레이션(새 코드로 돌리려고 따로 띄운다)
  const newCli = path.join(prefix, "server", "dist", "cli.js");
  const mig = await run(globalPaths(d.env).node, [newCli, "migrate"], { inherit: true, env: childEnv(process.env, { POS_ENV_FILE: d.envFile }) });
  if (mig.code !== 0) {
    err("새 버전의 DB 구조 변경(pos migrate)에 실패했어요.");
    await rollback(d, prefix, b.file);
    return 1;
  }

  // 6. 시작·확인
  if (hadService) {
    if (!(await startService(run, APP_SERVICE)) || !(await d.waitForHealth(d.port))) {
      err("새 버전이 시작되지 않았어요.");
      await rollback(d, prefix, b.file);
      return 1;
    }
  } else {
    log("앱 서비스가 등록돼 있지 않아 시작하지 않았어요(pos service install).");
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
async function rollback(d: UpdateDeps, prefix: string, backupFile: string) {
  const { run, log, err } = d;
  log(`이전 버전 ${d.currentVersion}으로 되돌리는 중…`);
  await stopService(run, APP_SERVICE);
  const reset = await scoop(run, ["reset", `pos@${d.currentVersion}`], { inherit: true });
  const back = reset.code === 0 && readVersion(prefix) === d.currentVersion;
  if (!back) err(`되돌리지 못했어요. scoop reset pos@${d.currentVersion}을 직접 실행하세요.`);
  else if ((await serviceState(run, APP_SERVICE)) !== "Missing") {
    const ok = (await startService(run, APP_SERVICE)) && (await d.waitForHealth(d.port));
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

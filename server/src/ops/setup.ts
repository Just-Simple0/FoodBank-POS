import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { defaultPublicPort, PUBLIC_ACCESS_DEFAULT } from "../config.js";
import { weakPinReason } from "../pin.js";
import { localUrl } from "./public-setup.js";
import {
  dataDirProblem,
  dataLayout,
  exe,
  generateSecret,
  isElevated,
  lockInstall,
  missingApps,
  missingMessage,
  powershell,
  PROTECT_DIR,
  notInstalledMessage,
  renderEnvFile,
  type InstallPaths,
  type Layout,
  type Runner,
  type RunResult,
} from "./system.js";

/**
 * `pos setup`(설계 6장): 메인 PC에 처음 한 번.
 *
 * 0. .exe 설치 폴더를 관리자만 고칠 수 있게 막는다(서비스가 SYSTEM으로 그 프로그램을 돌린다).
 * 1. %ProgramData%\FoodBankPOS를 만들고 관리자·SYSTEM·설치한 사람만 쓰게 막는다(설치한 사람은 끝나면 뺀다).
 * 2. 그 안 pgdata에 PostgreSQL 데이터 폴더를 새로 만든다(127.0.0.1만, 암호 접속). 설치 폴더 밖이라 다시 깔아도 남는다.
 * 3. 앱 전용 계정 pos와 DB foodbank_pos를 만들고, 설정 파일 pos.env를 쓴다.
 * 4. 마이그레이션, 첫 책임자(이름과 PIN). 임시로 띄운 PostgreSQL은 끝나면 멈춘다(서비스 등록은 `pos service install`).
 *
 * 이미 설정 파일이나 데이터 폴더가 있으면 아무것도 바꾸지 않고 멈춘다(지금 데이터를 덮어쓰지 않게).
 */

export const APP_ROLE = "pos";
export const APP_DB = "foodbank_pos";
/**
 * pos setup --service에서 설정(설정 파일·DB·첫 책임자)은 끝났고 서비스 등록만 실패했을 때의 종료 코드.
 * 이때는 pos setup을 다시 할 수 없고(설정 파일이 있으면 거절) pos service install만 하면 된다.
 * .exe 설치 마법사가 이 값으로 다시 할 명령을 고른다.
 */
export const EXIT_SERVICE_PENDING = 3;

/** 설정이 끝났으면(0) 이어서 서비스를 등록한다. 등록만 실패하면(예외로 멈춰도) EXIT_SERVICE_PENDING을 돌려준다. */
export async function setupThenService(setupCode: number, install: () => Promise<number>, err: (m: string) => void): Promise<number> {
  if (setupCode !== 0) return setupCode;
  try {
    if ((await install()) === 0) return 0;
  } catch (e) {
    err(`서비스를 등록하지 못했어요: ${(e as Error).message}`);
  }
  err("서비스 등록이 끝나지 않았어요. 설정은 끝났으니 문제를 고친 뒤 관리자 권한 PowerShell에서 pos service install만 다시 하세요.");
  return EXIT_SERVICE_PENDING;
}

/** 중간에 멈췄을 때 다시 하는 방법을 알리는 줄의 첫머리. 설치 마법사의 도우미는 이 줄 대신 자기 안내를 쓴다. */
export const STOPPED_MIDWAY = "설정이 중간에 멈췄어요.";

/** 시험 설치 표시. pos setup --test-install이 pos.env에 1로 쓰고, demo-data가 본다. */
export const TEST_INSTALL_KEY = "POS_TEST_INSTALL";

export interface SetupOptions {
  /** 첫 책임자의 이름. 없으면 묻는다. */
  name?: string;
  backupDir?: string;
  pgPort?: number;
  appPort?: number;
  /** 첫 책임자의 PIN(본인이 정한 6자리). 없으면 묻고, 물을 창이 없으면 정하지 않는다. 화면이나 기록에 남기지 않는다. */
  managerPin?: string;
  /** 개발자가 직접 확인해 보는 시험 설치. pos.env에 POS_TEST_INSTALL=1을 남겨 시험용 합성 데이터(pos demo-data)를 넣을 수 있게 한다. */
  testInstall?: boolean;
  /** 다른 PC에서도 쓸 수 있게 앱 주소를 열지(pos.env의 PUBLIC_ACCESS). 없으면 config.ts의 기본값. */
  publicAccess?: boolean;
}

export interface SetupDeps {
  run: Runner;
  log: (msg: string) => void;
  err: (msg: string) => void;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** 빠진 값을 묻는다. 터미널이 아니면 null(묻지 않고 멈춤). */
  ask: ((question: string) => Promise<string>) | null;
  /** 화면에 보이지 않게 묻는다(PIN). ask가 있을 때만 쓴다. */
  askHidden?: (question: string) => Promise<string>;
  portInUse: (port: number) => Promise<boolean>;
  /** DB 계정과 DB를 만든다. */
  provision: (superUrl: string, spec: ProvisionSpec) => Promise<void>;
  /** 마이그레이션과 첫 책임자. pin이 null이면 PIN 없이 만든다(나중에 pos reset-pin). */
  prepareApp: (appUrl: string, manager: { name: string; pin: string | null }) => Promise<void>;
  now: () => Date;
  /** 메인 PC 준비 마법사(main-pc.ts). 물어볼 수 있는 창에서만 준다. 못 끝낸 것이 있어도 설정은 이어서 한다. */
  prepare?: () => Promise<void>;
  /** .exe 설치 폴더. 설치 파일로 깐 곳이 아니면 null(아무것도 하지 않고 멈춘다). */
  install: InstallPaths | null;
  /** 자동 백업 암호를 log로 보여 줄지(기본 예). 설치 마법사는 설정 파일에서 읽어 화면에만 보이므로 끈다. */
  showPassword?: boolean;
  /** 만든 비밀값(기록에서 가리도록). */
  onSecrets?: (values: string[]) => void;
  /** 어디까지 했는지(설치 마법사의 진행 막대). folders를 부를 때는 설정 폴더의 권한을 이미 막았다. */
  onStage?: (stage: SetupStage) => void;
}

export type SetupStage = "check" | "folders" | "initdb" | "start" | "database" | "app" | "stop";

export interface ProvisionSpec {
  role: string;
  password: string;
  database: string;
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
const SAFE_SECRET = /^[A-Za-z0-9]{16,}$/;

/** 앱 전용 계정과 DB. 이름·암호는 정해진 글자만 받는다(SQL에 그대로 넣으므로). */
export async function provisionDatabase(superUrl: string, spec: ProvisionSpec): Promise<void> {
  if (!IDENT.test(spec.role) || !IDENT.test(spec.database)) throw new Error("DB 계정·DB 이름이 올바르지 않아요.");
  if (!SAFE_SECRET.test(spec.password)) throw new Error("DB 암호는 영문·숫자 16자 이상이어야 해요.");
  const c = new pg.Client({ connectionString: superUrl });
  await c.connect();
  try {
    // 문이 실패해도 암호가 든 문장이 로그에 남지 않게.
    await c.query("SET log_min_error_statement = panic");
    await c.query("SET log_statement = 'none'");
    await c.query(`CREATE ROLE ${spec.role} LOGIN PASSWORD '${spec.password}'`);
    await c.query(`CREATE DATABASE ${spec.database} OWNER ${spec.role} ENCODING 'UTF8' TEMPLATE template0`);
    // 다른 계정은 이 DB에 붙지 못하게(관리자 계정은 그대로 붙을 수 있다).
    await c.query(`REVOKE ALL ON DATABASE ${spec.database} FROM PUBLIC`);
  } finally {
    await c.end().catch(() => undefined);
  }
}

/** 데이터 폴더에 무엇이든 들어 있는지(있으면 pos setup은 멈춘다). */
export function hasPgdata(L: Layout): boolean {
  return fs.existsSync(L.pgdata) && fs.readdirSync(L.pgdata).length > 0;
}

const isWinAbsolute = (p: string) => path.win32.isAbsolute(p) && /^[A-Za-z]:[\\/]|^\\\\/.test(p);

export async function runSetup(o: SetupOptions, d: SetupDeps): Promise<number> {
  const { run, log, err } = d;
  if (d.platform !== "win32") {
    err("pos setup은 Windows 메인 PC에서 써요. 개발 PC에서는 .env.example을 복사해 .env를 직접 쓰세요.");
    return 2;
  }
  if (!(await isElevated(run))) {
    err("관리자 권한 PowerShell에서 실행하세요(시작 메뉴에서 PowerShell을 오른쪽 클릭 → 관리자 권한으로 실행).");
    return 1;
  }
  const L = dataLayout(d.env);
  const foreign = await dataDirProblem(run, L);
  if (foreign) {
    err(foreign);
    return 1;
  }
  if (fs.existsSync(L.envFile)) {
    err(`이미 설정돼 있어요: ${L.envFile}`);
    err("구조 변경만 적용하려면 pos migrate, 책임자를 더 만들려면 pos create-manager를 쓰세요.");
    return 1;
  }
  if (hasPgdata(L)) {
    err(`데이터 폴더가 이미 있어요: ${L.pgdata}`);
    err("지금 데이터를 덮어쓰지 않으려고 멈췄어요. 이 PC에 쓰던 데이터가 없다는 것을 확인한 경우에만 그 폴더를 치우고 다시 하세요.");
    return 1;
  }

  const weak = o.managerPin === undefined ? null : weakPinReason(o.managerPin);
  if (weak) {
    err(`첫 책임자의 PIN: ${weak}`);
    return 2;
  }
  d.onStage?.("check");
  const pgPort = o.pgPort ?? 5432;
  const appPort = o.appPort ?? 3000;
  for (const [label, port] of [
    ["--pg-port", pgPort],
    ["--port", appPort],
  ] as const) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      err(`${label} 값이 올바르지 않아요.`);
      return 2;
    }
  }
  if (pgPort === appPort) {
    err("--pg-port와 --port는 달라야 해요.");
    return 2;
  }
  if (await d.portInUse(pgPort)) {
    err(`이 PC에서 ${pgPort}번 포트를 이미 쓰고 있어요(다른 PostgreSQL일 수 있어요). --pg-port 5433처럼 다른 번호를 정하세요.`);
    return 1;
  }
  if (await d.portInUse(appPort)) {
    err(`이 PC에서 ${appPort}번 포트를 이미 쓰고 있어요. --port 3010처럼 다른 번호를 정하세요.`);
    return 1;
  }

  // 서비스(SYSTEM)가 쓸 프로그램은 관리자만 고칠 수 있는 설치 폴더에서만.
  const g = d.install;
  if (!g) {
    err(notInstalledMessage("pos setup"));
    return 1;
  }
  const missing = missingApps(g, ["postgresql", "node", "pos"]);
  if (missing.length) {
    err(missingMessage(g, missing));
    return 1;
  }
  const bin = g.pgBin;

  await d.prepare?.();

  // 첫 책임자
  let name = (o.name ?? "").replace(/\s+/g, " ").trim();
  if (!name && d.ask) name = (await d.ask("첫 책임자의 이름: ")).replace(/\s+/g, " ").trim();
  if (!name || name.length > 40) {
    err("첫 책임자의 이름을 정하세요(40자까지): pos setup --name <이름>");
    return 2;
  }
  let pin = o.managerPin ?? null;
  if (pin === null && d.ask && d.askHidden) {
    pin = await askPin(log, d.askHidden);
    if (pin === null) {
      err("PIN을 정하지 못해 멈췄어요. 아무것도 만들지 않았어요.");
      return 2;
    }
  }

  // 백업 폴더
  let backupDir = o.backupDir?.trim() ?? "";
  if (!backupDir && d.ask) {
    backupDir = (await d.ask(`자동 백업 폴더(외장 디스크 권장, 비우면 ${L.backups}): `)).trim();
  }
  if (!backupDir) backupDir = L.backups;
  if (!(process.platform === "win32" ? isWinAbsolute(backupDir) : path.isAbsolute(backupDir))) {
    err(`백업 폴더는 전체 경로로 적으세요. 예: E:\\FoodBankPOS-backup`);
    return 2;
  }

  // 설정 파일에 쓸 수 없는 값(따옴표·# 등이 든 경로)은 아무것도 만들기 전에 거른다.
  const envText = (appUrl: string, backupPassword: string) =>
    renderEnvFile([
      { comment: `FoodBank POS 설정(pos setup, ${d.now().toISOString().slice(0, 10)}). 이 폴더는 관리자 권한과 SYSTEM만 읽을 수 있어요.` },
      { comment: "암호가 들어 있으니 복사해 두거나 다른 곳에 올리지 마세요." },
      { key: "DATABASE_URL", value: appUrl },
      { comment: "앱은 이 PC 안(127.0.0.1:PORT)에만 열어요. 이 주소로 온 요청은 메인 PC로 봐요." },
      { key: "HOST", value: "127.0.0.1" },
      { key: "PORT", value: String(appPort) },
      { comment: "다른 PC에서도 쓸 수 있게 앱 주소를 열지(on 또는 off). Tailscale Funnel이 PUBLIC_PORT로만 넘겨요. 바꾼 뒤에는 서비스를 다시 시작하세요." },
      { key: "PUBLIC_ACCESS", value: (o.publicAccess ?? PUBLIC_ACCESS_DEFAULT) ? "on" : "off" },
      { key: "PUBLIC_PORT", value: String(defaultPublicPort(appPort, pgPort)) },
      { key: "PG_DUMP_BIN", value: path.join(bin, exe(d.platform, "pg_dump")) },
      { comment: "" },
      { comment: "매일 자동 백업. 암호를 잃으면 백업을 풀 수 없어요. 시각(한국 시간)은 관리 화면에서 바꾸면 그쪽을 써요." },
      { key: "BACKUP_DIR", value: backupDir },
      { key: "BACKUP_PASSWORD", value: backupPassword },
      { key: "BACKUP_AT", value: "02:00" },
      ...(o.testInstall
        ? [
            { comment: "" },
            { comment: "시험 설치(pos setup --test-install). 시험용 합성 데이터를 넣을 수 있어요. 실제 메인 PC에는 쓰지 마세요." },
            { key: TEST_INSTALL_KEY, value: "1" },
          ]
        : []),
    ]);
  try {
    envText(`postgres://${APP_ROLE}:x@127.0.0.1:${pgPort}/${APP_DB}`, "placeholder");
  } catch (e) {
    err(`${(e as Error).message} 따옴표·#이 없는 폴더를 쓰세요.`);
    return 2;
  }

  // 1. 폴더와 권한
  if (!(await lockInstall(run, g))) {
    err(`${g.root} 폴더를 관리자만 고칠 수 있게 막지 못했어요. 다시 실행해 보고, 계속 안 되면 폴더 속성 → 보안을 확인하세요.`);
    return 1;
  }
  try {
    // 위에서 본 뒤로 누가 만들었을 수 있다. 우리가 만든 것이 아니면 한 번 더 본다.
    const existed = fs.mkdirSync(L.dir, { recursive: true }) === undefined;
    const late = existed ? await dataDirProblem(run, L) : null;
    if (late) {
      err(late);
      return 1;
    }
  } catch (e) {
    err(`설정 폴더를 만들지 못했어요(${L.dir}): ${(e as Error).message}`);
    return 1;
  }
  const prot = await powershell(run, PROTECT_DIR, { POS_TARGET: L.dir, POS_INCLUDE_ME: "1" });
  if (prot.code !== 0) {
    err(`설정 폴더 권한을 막지 못해 멈췄어요(${L.dir}): ${prot.stderr.trim().split(/\r?\n/)[0] ?? ""}`);
    return 1;
  }
  const superPassword = generateSecret(32);
  const appPassword = generateSecret(32);
  const backupPassword = generateSecret(24);
  d.onSecrets?.([superPassword, appPassword, backupPassword]);
  d.onStage?.("folders");
  const pgCtl = path.join(bin, exe(d.platform, "pg_ctl"));
  // 여기부터는 설치한 계정에 임시 권한이 있다. 중간에 멈춰도 그 권한은 빼고 끝낸다.
  const giveBack = async () => {
    const back = await powershell(run, PROTECT_DIR, { POS_TARGET: L.dir });
    if (back.code !== 0) {
      err(`${L.dir} 폴더에서 설치한 계정의 권한도 빼지 못했어요(남은 설정 파일의 암호가 이 계정에 열려 있어요).`);
      err("폴더 속성 → 보안에서 SYSTEM·Administrators만 남기거나 폴더를 치우세요.");
    }
    return 1;
  };
  try {
    try {
      fs.mkdirSync(L.logs, { recursive: true });
      // 드라이브 맨 위(E:\)는 있어도 Windows의 mkdir이 권한 오류로 끝나므로, 없을 때만 만든다.
      if (!fs.statSync(backupDir, { throwIfNoEntry: false })?.isDirectory()) fs.mkdirSync(backupDir, { recursive: true });
    } catch (e) {
      err(`폴더를 만들지 못했어요: ${(e as Error).message}`);
      err("외장 디스크라면 꽂혀 있는지, 드라이브 글자가 맞는지 확인하세요.");
      return await giveBack();
    }

    // 2. 데이터 폴더. 관리자 계정 암호는 initdb에 파일로만 넘기고 남기지 않는다(앱은 pos 계정만 쓴다).
    d.onStage?.("initdb");
    const pwDir = fs.mkdtempSync(path.join(L.dir, ".setup-"));
    try {
      const pwFile = path.join(pwDir, "pw");
      fs.writeFileSync(pwFile, `${superPassword}\n`, { mode: 0o600, flag: "wx" });
      const init = await run(
        path.join(bin, exe(d.platform, "initdb")),
        ["-D", L.pgdata, "-U", "postgres", "-A", "scram-sha-256", `--pwfile=${pwFile}`, "-E", "UTF8", "--locale=C"],
        { inherit: true },
      );
      if (init.code !== 0) {
        err(`PostgreSQL 데이터 폴더를 만들지 못했어요(initdb). ${lastLine(init) || "위 메시지를 확인하세요."}`);
        return await giveBack();
      }
    } finally {
      fs.rmSync(pwDir, { recursive: true, force: true });
    }
    fs.appendFileSync(path.join(L.pgdata, "postgresql.conf"), `\n# FoodBank POS: 이 PC 안에서만 접속\nlisten_addresses = '127.0.0.1'\nport = ${pgPort}\n# 로그에 넣으려던 값(고객 정보)이 남지 않게\nlog_error_verbosity = terse\n`);

    // 3~4. 임시로 띄워 DB를 준비하고 다시 멈춘다.
    d.onStage?.("start");
    const started = await run(pgCtl, ["start", "-D", L.pgdata, "-w", "-l", path.join(L.logs, "postgresql-setup.log")], { inherit: true });
    if (started.code !== 0) {
      err(`PostgreSQL을 띄우지 못했어요. ${path.join(L.logs, "postgresql-setup.log")}를 확인하세요.`);
      failedHint(err, L, o.testInstall);
      return await giveBack();
    }
    const appUrl = `postgres://${APP_ROLE}:${appPassword}@127.0.0.1:${pgPort}/${APP_DB}`;
    let prepared = false;
    try {
      d.onStage?.("database");
      await d.provision(`postgres://postgres:${superPassword}@127.0.0.1:${pgPort}/postgres`, { role: APP_ROLE, password: appPassword, database: APP_DB });
      const text = envText(appUrl, backupPassword);
      fs.writeFileSync(L.envFile, text, { flag: "wx" });
      d.onStage?.("app");
      await d.prepareApp(appUrl, { name, pin });
      prepared = true;
    } catch (e) {
      err(`DB를 준비하지 못했어요: ${(e as Error).message}`);
      failedHint(err, L, o.testInstall);
    } finally {
      d.onStage?.("stop");
      await run(pgCtl, ["stop", "-D", L.pgdata, "-m", "fast", "-w"], { inherit: true });
    }
    // 권한은 PostgreSQL을 멈춘 뒤에 뺀다.
    if (!prepared) return await giveBack();
  } catch (e) {
    err(`설정을 마치지 못했어요: ${(e as Error).message}`);
    failedHint(err, L, o.testInstall);
    return await giveBack();
  }

  // 설치한 사람의 권한은 initdb·pg_ctl 때문에 넣었던 것이라 뺀다(관리자 권한과 SYSTEM만 남음).
  const relock = await powershell(run, PROTECT_DIR, { POS_TARGET: L.dir });
  // 실패하면 성공으로 끝내지 않는다(설치한 계정이 pos.env의 비밀값과 서비스 파일을 계속 고칠 수 있음).
  // 백업 암호는 그래도 아래에서 보여 준다. pos service install이 등록 전에 다시 막아 보고, 안 되면 등록하지 않는다.
  const relocked = relock.code === 0;

  log("");
  log("설치 준비가 끝났어요.");
  log(`  설정 파일: ${L.envFile}`);
  log(`  데이터 폴더: ${L.pgdata}`);
  log(`  백업 폴더: ${backupDir}${backupDir === L.backups ? " (메인 PC 안이에요. 외장 디스크로 옮기는 것을 권해요)" : ""}`);
  log(`  첫 책임자: ${name}`);
  if (o.testInstall) log("  시험 설치예요. 시험용 합성 데이터를 넣을 수 있어요(docs/try-on-windows.md).");
  log("");
  if (d.showPassword !== false) {
    log("──────────────────────────────────────────────");
    log(`자동 백업 암호: ${backupPassword}`);
    log("종이에 적어 메인 PC와 떨어진 곳에 보관하세요. 메인 PC가 망가지면 이 암호 없이는 백업을 풀 수 없어요.");
    log("──────────────────────────────────────────────");
    log("");
  }
  if (!relocked) {
    err(`${L.dir} 폴더에서 설치한 계정의 권한을 빼지 못했어요(설정 파일의 암호가 이 계정에 열려 있어요).`);
    err("폴더 속성 → 보안에서 SYSTEM·Administrators만 남기거나, pos service install로 다시 막아 보세요. 막지 못하면 서비스를 등록하지 않아요.");
    // 설정은 끝났으므로 다시 할 일은 pos service install뿐이다(pos setup은 설정 파일이 있으면 거절).
    return EXIT_SERVICE_PENDING;
  }
  log("다음 순서:");
  log("  1. pos service install        (이 관리자 PowerShell에서)");
  if (pin === null) log("  2. pos reset-pin              (첫 책임자의 임시 PIN 만들기)");
  log(`  ${pin === null ? 3 : 2}. 이 PC의 브라우저에서 ${localUrl(appPort)} 를 열고 이름을 고른 뒤 PIN을 넣으세요.`);
  return 0;
}

const PIN_TRIES = 3;

/** 첫 책임자의 PIN을 보이지 않게 두 번 묻는다. 몇 번 해도 안 되면 null. */
async function askPin(log: (m: string) => void, ask: (q: string) => Promise<string>): Promise<string | null> {
  log("첫 책임자 본인이 PIN(숫자 6자리)을 정하세요. 넣는 숫자는 화면에 보이지 않아요.");
  for (let i = 0; i < PIN_TRIES; i++) {
    const pin = (await ask("PIN: ")).trim();
    const weak = weakPinReason(pin);
    if (weak) {
      log(`${weak} 다시 정해 주세요.`);
      continue;
    }
    if ((await ask("한 번 더: ")).trim() === pin) return pin;
    log("두 번 넣은 숫자가 달라요. 다시 정해 주세요.");
  }
  return null;
}

/** 모은 출력의 마지막 줄(까닭이 보통 끝에 있다). 창에 바로 보여 준 출력이거나 글자가 깨졌으면(CP949) 빈 글자. */
function lastLine(r: RunResult): string {
  const line = (r.stderr.trim() || r.stdout.trim()).split(/\r?\n/).pop()?.trim() ?? "";
  return line.includes("\ufffd") ? "" : line;
}

function failedHint(err: (m: string) => void, L: Layout, testInstall?: boolean) {
  // 시험 설치는 다시 할 때도 표시를 붙여야 시험용 합성 데이터를 넣을 수 있다.
  const again = testInstall ? "pos setup --test-install" : "pos setup";
  err(`${STOPPED_MIDWAY} 이 PC에 아직 쓰던 데이터가 없다면 ${L.dir} 폴더를 치운 뒤 ${again}을 다시 하세요.`);
}

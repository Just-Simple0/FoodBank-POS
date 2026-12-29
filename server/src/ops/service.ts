import fs from "node:fs";
import path from "node:path";
import {
  dataDirProblem,
  dataLayout,
  FIREWALL_RULE,
  isElevated,
  lockInstall,
  missingApps,
  missingMessage,
  notInstalledMessage,
  powershell,
  PROTECT_DIR,
  readEnvFile,
  removeFirewallRule,
  serviceState,
  startService,
  stopService,
  type InstallPaths,
  type Layout,
  type Runner,
  urlHost,
} from "./system.js";
import { listenProblem } from "../config.js";
import { localUrl, publicSettings } from "./public-setup.js";

/**
 * `pos service install|status|uninstall`(설계 6장). 관리자 권한 PowerShell에서 한 번.
 * - PostgreSQL: `pg_ctl register`로 FoodBankPOS-PostgreSQL 서비스(자동 시작, 실패하면 다시 시작).
 * - 앱: .exe 설치 폴더의 WinSW를 FoodBankPOS.exe로 복사하고 설정 XML을 옆에 둔 FoodBankPOS 서비스.
 *   Node와 앱 경로는 %ProgramFiles%\FoodBankPOS 아래의 고정 경로(업데이트해도 같은 자리, 관리자만 고침).
 * - 방화벽: 앱은 127.0.0.1에만 열어 방화벽을 열 것이 없다. 예전 버전이 만든 규칙이 남아 있으면 지운다.
 * 지우기(uninstall)는 서비스 등록을 지우고, 다른 PC의 앱 주소(Funnel)가 열려 있으면 닫는다. 데이터·설정·백업은 그대로 둔다.
 */

export const PG_SERVICE = "FoodBankPOS-PostgreSQL";
export const APP_SERVICE = "FoodBankPOS";

export interface ServiceDeps {
  run: Runner;
  log: (msg: string) => void;
  err: (msg: string) => void;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  waitForHealth: (port: number, timeoutMs: number | undefined, host: string) => Promise<boolean>;
  /** status에서 마지막 자동 백업 한 줄(DB를 못 읽으면 null). */
  lastBackup?: () => Promise<string | null>;
  /** 지울 때, 우리가 연 Tailscale Funnel이 있으면 닫는다. */
  closeFunnel?: (publicPort: number) => Promise<"off" | "none" | { problem: string }>;
  /** .exe 설치 폴더. 설치 파일로 깐 곳이 아니면 null(등록하지 않는다). */
  install: InstallPaths | null;
}

const xmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/**
 * WinSW 2.x 설정. 멈출 때는 Ctrl+C를 먼저 보내(앱이 도는 백업을 그만두고 연결을 정리하고 끝남) stoptimeout 뒤에 끊는다.
 * stopparentprocessfirst: 앱(node)을 먼저 멈춰, 백업 중인 pg_dump가 먼저 끊겨 실패로 남지 않게.
 */
export function winswXml(o: { node: string; cli: string; envFile: string; workDir: string; logDir: string }): string {
  const e = xmlEscape;
  return `<?xml version="1.0" encoding="UTF-8"?>
<service>
  <id>${APP_SERVICE}</id>
  <name>FoodBank POS</name>
  <description>FoodBank POS 앱. 설정: ${e(o.envFile)}</description>
  <executable>${e(o.node)}</executable>
  <arguments>"${e(o.cli)}" start</arguments>
  <env name="POS_ENV_FILE" value="${e(o.envFile)}"/>
  <workingdirectory>${e(o.workDir)}</workingdirectory>
  <startmode>Automatic</startmode>
  <depend>${PG_SERVICE}</depend>
  <onfailure action="restart" delay="10 sec"/>
  <onfailure action="restart" delay="60 sec"/>
  <resetfailure>1 hour</resetfailure>
  <stoptimeout>30 sec</stoptimeout>
  <stopparentprocessfirst>true</stopparentprocessfirst>
  <logpath>${e(o.logDir)}</logpath>
  <log mode="roll-by-size">
    <sizeThreshold>10240</sizeThreshold>
    <keepFiles>8</keepFiles>
  </log>
</service>
`;
}

async function preflight(d: ServiceDeps): Promise<Layout | null> {
  if (d.platform !== "win32") {
    d.err("pos service는 Windows 메인 PC에서 써요.");
    return null;
  }
  if (!(await isElevated(d.run))) {
    d.err("관리자 권한 PowerShell에서 실행하세요.");
    return null;
  }
  return dataLayout(d.env);
}

/** 설정 파일의 상태 확인 주소(HOST, 보통 127.0.0.1). 상태 확인은 이 주소로 한다. */
function appAddress(L: Layout): { host: string; port: number } {
  const e = readEnvFile(L.envFile);
  const port = Number(e.PORT ?? "3000");
  return { host: e.HOST?.trim() || "127.0.0.1", port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 3000 };
}

/** 예전 버전의 방화벽 규칙이 있으면 지운다. 못 지워도 설치는 그대로 한다(그 규칙은 이제 아무 데도 닿지 않는다). */
export async function dropFirewallRule(d: Pick<ServiceDeps, "run" | "log" | "err">): Promise<void> {
  const fw = await removeFirewallRule(d.run);
  if (fw === "removed") d.log(`지움: 방화벽 규칙 ${FIREWALL_RULE}(이제 쓰지 않아요)`);
  else if (fw === "failed") d.err(`방화벽 규칙(${FIREWALL_RULE})을 지우지 못했어요. Windows 방화벽의 들어오는 규칙에 있으면 지우세요.`);
}

export async function serviceInstall(d: ServiceDeps): Promise<number> {
  const L = await preflight(d);
  if (!L) return 1;
  const { run, log, err } = d;
  const foreign = await dataDirProblem(run, L, { mine: true });
  if (foreign) {
    err(foreign);
    return 1;
  }
  if (!fs.existsSync(L.envFile) || !fs.existsSync(path.join(L.pgdata, "PG_VERSION"))) {
    err("먼저 pos setup을 하세요(설정 파일과 데이터 폴더가 없어요).");
    return 1;
  }
  // 예전 설치의 설정(serve 방식, tailnet IP의 HTTP)이 남아 있으면 앱이 시작하지 못하니 등록 전에 알린다.
  const env = readEnvFile(L.envFile);
  const problem = listenProblem(env);
  if (problem) {
    err(problem);
    return 1;
  }
  const g = d.install;
  if (!g) {
    err(notInstalledMessage("pos service install"));
    return 1;
  }
  const missing: string[] = missingApps(g, ["postgresql", "node", "pos"]);
  const winswSrc = path.join(g.winswDir, "WinSW.exe");
  if (!fs.existsSync(winswSrc)) missing.push("winsw");
  if (missing.length) {
    err(missingMessage(g, missing));
    return 1;
  }
  if (!(await lockInstall(run, g))) {
    err(`${g.root} 폴더를 관리자만 고칠 수 있게 막지 못했어요. 다시 실행해 보고, 계속 안 되면 폴더 속성 → 보안을 확인하세요.`);
    return 1;
  }
  // 설정·서비스 파일 폴더도 다시 SYSTEM·Administrators만 쓰게 막는다(setup이 권한 빼기에 실패했을 수 있음).
  if ((await powershell(run, PROTECT_DIR, { POS_TARGET: L.dir })).code !== 0) {
    err(`${L.dir} 폴더를 SYSTEM·Administrators만 쓸 수 있게 막지 못해 등록하지 않았어요. 폴더 속성 → 보안을 확인하세요.`);
    return 1;
  }
  const pgCtl = path.join(g.pgBin, "pg_ctl.exe");

  // PostgreSQL 서비스
  if ((await serviceState(run, PG_SERVICE)) === "Missing") {
    const reg = await run(pgCtl, ["register", "-N", PG_SERVICE, "-D", L.pgdata, "-S", "auto", "-w"], { inherit: true });
    if (reg.code !== 0) {
      err("PostgreSQL 서비스를 등록하지 못했어요(pg_ctl register).");
      return 1;
    }
    // 비정상으로 끝나면 1분 뒤 다시 시작(하루가 지나면 횟수를 다시 셈). 못 걸어도 등록은 그대로 쓴다.
    const fail = await run("sc.exe", ["failure", PG_SERVICE, "reset=", "86400", "actions=", "restart/60000/restart/60000/restart/60000"]);
    if (fail.code !== 0) log(`${PG_SERVICE}의 다시 시작 설정을 걸지 못했어요(sc failure). 서비스 관리자의 복구 탭에서 정할 수 있어요.`);
    log(`등록: ${PG_SERVICE}`);
  } else {
    log(`이미 등록됨: ${PG_SERVICE}`);
  }
  if (!(await startService(run, PG_SERVICE))) {
    err(`${PG_SERVICE}를 시작하지 못했어요. 이벤트 뷰어 → Windows 로그 → 응용 프로그램에서 PostgreSQL 오류를 확인하세요.`);
    return 1;
  }

  // 앱 서비스
  const svcExe = path.join(L.service, `${APP_SERVICE}.exe`);
  const svcXml = path.join(L.service, `${APP_SERVICE}.xml`);
  const appMissing = (await serviceState(run, APP_SERVICE)) === "Missing";
  fs.mkdirSync(L.service, { recursive: true });
  // WinSW는 관리자 전용 데이터 폴더(service)로 복사해 그 사본을 등록한다.
  if (appMissing || !fs.existsSync(svcExe)) fs.copyFileSync(winswSrc, svcExe);
  // PATH에 다른 Node가 먼저 잡혀 있어도 서비스는 설치 폴더의 Node로 돌린다.
  fs.writeFileSync(svcXml, winswXml({ node: g.node, cli: g.cli, envFile: L.envFile, workDir: L.dir, logDir: L.logs }));
  if (appMissing) {
    const inst = await run(svcExe, ["install"], { inherit: true });
    if (inst.code !== 0) {
      err("앱 서비스를 등록하지 못했어요.");
      return 1;
    }
    log(`등록: ${APP_SERVICE}`);
  } else {
    log(`이미 등록됨: ${APP_SERVICE} (설정을 새로 썼어요. 반영하려면 Restart-Service ${APP_SERVICE})`);
  }
  await dropFirewallRule(d);
  if (!(await startService(run, APP_SERVICE))) {
    err(`${APP_SERVICE}를 시작하지 못했어요. ${L.logs} 폴더의 로그를 확인하세요.`);
    return 1;
  }
  const { host, port } = appAddress(L);
  if (!(await d.waitForHealth(port, undefined, host))) {
    err(`앱이 응답하지 않아요(${urlHost(host)}:${port}). ${L.logs} 폴더의 로그를 확인하세요.`);
    return 1;
  }
  log(`앱이 ${urlHost(host)}:${port}에서 돌고 있어요.`);
  log(`메인 PC에서는 ${localUrl(port)} 로 열어요.`);
  return 0;
}

export async function serviceStatus(d: ServiceDeps): Promise<number> {
  const L = await preflight(d);
  if (!L) return 1;
  const pgState = await serviceState(d.run, PG_SERVICE);
  const appState = await serviceState(d.run, APP_SERVICE);
  d.log(`${PG_SERVICE}: ${pgState}`);
  d.log(`${APP_SERVICE}: ${appState}`);
  let healthy = false;
  if (appState === "Running" && fs.existsSync(L.envFile)) {
    const a = appAddress(L);
    healthy = await d.waitForHealth(a.port, 5000, a.host);
    d.log(`앱 응답: ${healthy ? "정상" : "없음"}`);
  }
  if (d.lastBackup) {
    const line = await d.lastBackup().catch(() => null);
    if (line) d.log(line);
  }
  return pgState === "Running" && appState === "Running" && healthy ? 0 : 1;
}

export async function serviceUninstall(d: ServiceDeps): Promise<number> {
  const L = await preflight(d);
  if (!L) return 1;
  const { run, log, err } = d;
  let ok = true;
  if ((await serviceState(run, APP_SERVICE)) !== "Missing") {
    if (!(await stopService(run, APP_SERVICE))) {
      err(`${APP_SERVICE}를 멈추지 못했어요.`);
      return 1;
    }
    const svcExe = path.join(L.service, `${APP_SERVICE}.exe`);
    const r = fs.existsSync(svcExe) ? await run(svcExe, ["uninstall"], { inherit: true }) : await run("sc.exe", ["delete", APP_SERVICE]);
    if (r.code === 0) log(`지움: ${APP_SERVICE}`);
    else {
      err(`${APP_SERVICE} 등록을 지우지 못했어요.`);
      ok = false;
    }
  }
  if ((await serviceState(run, PG_SERVICE)) !== "Missing") {
    if (!(await stopService(run, PG_SERVICE))) {
      err(`${PG_SERVICE}를 멈추지 못했어요.`);
      return 1;
    }
    const pgCtl = d.install ? path.join(d.install.pgBin, "pg_ctl.exe") : null;
    const r = pgCtl && fs.existsSync(pgCtl) ? await run(pgCtl, ["unregister", "-N", PG_SERVICE], { inherit: true }) : await run("sc.exe", ["delete", PG_SERVICE]);
    if (r.code === 0) log(`지움: ${PG_SERVICE}`);
    else {
      err(`${PG_SERVICE} 등록을 지우지 못했어요.`);
      ok = false;
    }
  }
  await dropFirewallRule(d);
  // 앱이 없는데 주소만 열려 있으면, 나중에 그 포트를 쓰는 다른 프로그램이 인터넷에 이어진다.
  if (d.closeFunnel) {
    let env: Record<string, string> = {};
    try {
      env = readEnvFile(L.envFile);
    } catch {
      // 설정 파일이 없거나 못 읽으면 기본 포트로 본다.
    }
    const r = await d.closeFunnel(publicSettings(env).publicPort);
    if (r === "off") log("닫음: 다른 PC의 앱 주소(Tailscale Funnel)");
    else if (typeof r === "object") log(`Tailscale을 보지 못했어요(${r.problem}). 앱 주소를 열어 두었다면 tailscale funnel status로 보고 끄세요.`);
  }
  log(`데이터·설정·백업은 그대로 두었어요: ${L.dir}`);
  return ok ? 0 : 1;
}

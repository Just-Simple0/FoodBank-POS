import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type { AccountKind } from "../manager.js";
import { normalizeLogin } from "../identity.js";
import type { TailscaleExec } from "../tailscale/self.js";
import { writeAppLink } from "./desktop-link.js";
import { InstallerLog, Redactor, StatusFile, type StatusIo, type StatusValues } from "./installer-status.js";
import {
  currentProfile,
  LEFT_DNS,
  LEFT_EXPIRY,
  LEFT_SLEEP,
  LEFT_SWITCH,
  LEFT_UNATTENDED,
  login,
  OTHER_USER,
  readState,
  settle,
  setUnattended,
  sleepSetting,
  tryCert,
  turnSleepOff,
  type TailscaleState,
  type TempDir,
} from "./main-pc.js";
import { serviceInstall, type ServiceDeps } from "./service.js";
import { EXIT_SERVICE_PENDING, hasPgdata, runSetup, STOPPED_MIDWAY, type SetupDeps, type SetupStage } from "./setup.js";
import { writeStaffKit } from "./staff-kit.js";
import { dataLayout, readEnvFile, windowlessRunner, type Layout, type Runner } from "./system.js";
import { installTailscale, tailscaleInstallProblem } from "./tailscale-install.js";

/**
 * 설치 마법사(packaging/windows)의 도우미: `pos installer <단계> --status <파일> --cancel <파일> [옵션]`.
 * 마법사가 창 없이 띄우고 상태 파일(installer-status.ts)을 타이머로 읽는다. 물어볼 창이 없으므로 묻지 않는다.
 * 사람이 정할 것은 마법사 화면이 미리 받아 옵션으로 넘기고, 첫 책임자의 PIN만 환경 변수로 받는다.
 *
 * - look: 지금 상태만 본다.          - ready: 절전 끄기, Tailscale 설치.
 * - signin: Tailscale 로그인.        - console: 관리 콘솔에서 켤 것이 다 될 때까지 본다.
 * - finish: 처음 설정부터 앱 주소 확인까지. - repair: 다시 설치(데이터가 있는 PC)의 서비스 등록.
 */

export const INSTALLER_STEPS = ["look", "ready", "signin", "console", "finish", "repair"] as const;
export type InstallerStep = (typeof INSTALLER_STEPS)[number];

/** 앱 DB에서 하는 일. 비밀값(PIN)은 여기로만 넘긴다. */
export interface AppDb {
  migrate: () => Promise<string[]>;
  createManager: (login: string, name: string) => Promise<unknown>;
  setFirstPin: (login: string, pin: string) => Promise<"set" | "exists" | "missing">;
  registerShared: (login: string) => Promise<Exclude<AccountKind, "new">>;
  accountKind: (login: string) => Promise<AccountKind>;
  /** 사용 중인 책임자가 있는지. */
  hasManager: () => Promise<boolean>;
  close: () => Promise<void>;
}

export interface InstallerDeps {
  run: Runner;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  install: SetupDeps["install"];
  findTailscale: () => string | null;
  /** signal을 주면 그만둘 때 띄운 tailscale도 끈다. */
  exec: (bin: string, signal?: AbortSignal) => TailscaleExec;
  /** 인증서를 시험 삼아 받을, 관리자와 SYSTEM만 쓰는 임시 폴더. */
  tempDir: () => Promise<TempDir>;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  portInUse: SetupDeps["portInUse"];
  provision: SetupDeps["provision"];
  openDb: (url: string) => AppDb;
  waitForHealth: ServiceDeps["waitForHealth"];
  /** 앱 주소(https://…/)가 답하는지 한 번 본다. */
  probe: (url: string) => Promise<boolean>;
  /** 모든 Windows 계정에서 보이는 바탕화면. */
  desktop: string;
  /** 첫 책임자의 PIN(환경 변수 POS_SETUP_PIN에서 이미 꺼낸 값). */
  pin?: string;
  /** 아무도 잡지 못한 오류로 프로세스가 끝날 때 부를 것을 걸어 둔다(마지막 상태를 남기려고). */
  onCrash?: (handler: (e: unknown) => Promise<void>) => void;
  /** 시험용. */
  statusIo?: StatusIo;
}

/** 취소 파일을 보고 그만둠. */
class Stopped extends Error {}

/** 까닭과 할 일을 알고 끝내는 실패. */
class StepFailed extends Error {
  constructor(
    message: string,
    readonly hint = "",
    readonly values: StatusValues = {},
  ) {
    super(message);
  }
}

interface Options {
  manager?: string;
  name?: string;
  "backup-dir"?: string;
  "pg-port"?: string;
  port?: string;
  "test-install"?: boolean;
  sleep?: boolean;
  tailscale?: boolean;
  switch?: boolean;
}

/** 한 단계가 쓰는 것. run·exec·sleep은 취소하면 바로 Stopped를 던진다. */
interface Ctx {
  d: InstallerDeps;
  o: Options;
  status: StatusFile;
  log: InstallerLog;
  /** 설치 기록을 남길 폴더. 권한을 막은 뒤에만 정한다. */
  logs: string | null;
  redactor: Redactor;
  run: Runner;
  exec: (bin: string) => TailscaleExec;
  sleep: (ms: number) => Promise<void>;
  /** 화면의 지금 하는 일. percent를 빼면 모름(-1). */
  say: (message: string, percent?: number) => void;
}

/** 취소와 마법사가 사라졌는지를 보는 간격. */
const WATCH_MS = 250;
/** 마법사가 강제로 꺼져도 console이 끝없이 돌지 않게. */
const CONSOLE_MAX_MS = 2 * 60 * 60_000;
const CERT_TRIES = 5;
const CERT_RETRY_MS = 30_000;
const ADDRESS_MAX_MS = 3 * 60_000;

const OPEN_ADMIN = "시작 메뉴에서 PowerShell을 오른쪽 클릭 → 관리자 권한으로 실행한 뒤";
const PREPARE_LATER = "관리자 권한 PowerShell에서 pos prepare";

function parse(args: string[]): { step: InstallerStep; status: string; cancel?: string; o: Options } {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      status: { type: "string" },
      cancel: { type: "string" },
      manager: { type: "string" },
      name: { type: "string" },
      "backup-dir": { type: "string" },
      "pg-port": { type: "string" },
      port: { type: "string" },
      "test-install": { type: "boolean" },
      sleep: { type: "boolean" },
      tailscale: { type: "boolean" },
      switch: { type: "boolean" },
    },
  });
  const step = INSTALLER_STEPS.find((s) => s === positionals[0]);
  if (!step || positionals.length !== 1) throw new Error("모르는 설치 단계예요.");
  if (!values.status) throw new Error("--status가 필요해요.");
  const { status, cancel, ...o } = values;
  return { step, status, cancel, o };
}

export async function runInstaller(args: string[], d: InstallerDeps): Promise<number> {
  const redactor = new Redactor();
  redactor.add(d.pin);
  const log = new InstallerLog(redactor.apply, d.now);

  let p: ReturnType<typeof parse>;
  try {
    p = parse(args);
  } catch (e) {
    // 마법사가 기다리지 않게, 상태 파일 자리를 알면 거기에 남긴다.
    const i = args.indexOf("--status");
    const file = i >= 0 ? args[i + 1] : undefined;
    if (file) await new StatusFile(file, redactor.apply, d.statusIo).end("failed", { error: "설치 도우미를 잘못 불렀어요.", hint: "개발자에게 알려 주세요." });
    console.error((e as Error).message);
    return 2;
  }

  const status = new StatusFile(p.status, redactor.apply, d.statusIo);
  const ac = new AbortController();
  // finish와 repair는 도중에 멈추면 반쯤 된 설치가 남으므로 취소를 보지 않는다.
  const cancellable = p.step !== "finish" && p.step !== "repair";
  const watch = () => {
    if (cancellable && ((p.cancel && fs.existsSync(p.cancel)) || !fs.existsSync(path.dirname(p.status)))) ac.abort();
  };
  watch();
  const timer = setInterval(watch, WATCH_MS);

  const guard = <T>(work: () => Promise<T>): Promise<T> => {
    if (ac.signal.aborted) return Promise.reject(new Stopped());
    return new Promise<T>((resolve, reject) => {
      const stop = () => reject(new Stopped());
      ac.signal.addEventListener("abort", stop, { once: true });
      void work()
        .then(resolve, reject)
        .finally(() => ac.signal.removeEventListener("abort", stop));
    });
  };
  const quiet = windowlessRunner(d.run, (cmd, r) => log.add(`${path.win32.basename(cmd)} (코드 ${r.code})\n${r.stdout.slice(-4000)}\n${r.stderr.slice(-4000)}`));
  const c: Ctx = {
    d,
    o: p.o,
    status,
    log,
    logs: null,
    redactor,
    run: (cmd, a, opts) => guard(() => quiet(cmd, a, opts)),
    exec: (bin) => {
      const exec = d.exec(bin, ac.signal);
      return (a, ms) => guard(() => exec(a, ms));
    },
    sleep: (ms) => guard(() => d.sleep(ms)),
    say: (message, percent = -1) => {
      log.add(message);
      status.set({ message, percent });
    },
  };

  const crashed = async (e: unknown) => {
    const why = e instanceof Error ? e.message : String(e);
    log.add(`예상하지 못한 오류: ${e instanceof Error ? (e.stack ?? why) : why}`);
    if (c.logs) log.write(c.logs);
    await status.end("failed", { error: `예상하지 못한 오류가 났어요: ${why}`, hint: "다시 해 보고, 계속 안 되면 이 화면을 찍어 개발자에게 보내세요." });
  };
  d.onCrash?.(crashed);

  await status.start();
  try {
    await STEPS[p.step](c);
    await status.end("done", { percent: 100 });
    return 0;
  } catch (e) {
    if (e instanceof Stopped) {
      await status.end("stopped", { message: "그만뒀어요.", waiting: undefined, authUrl: undefined });
      return 0;
    }
    if (e instanceof StepFailed) {
      log.add(`실패: ${e.message}`);
      await status.end("failed", { ...e.values, error: e.message, hint: e.hint });
    } else await crashed(e);
    return 1;
  } finally {
    clearInterval(timer);
    if (c.logs) log.write(c.logs);
  }
}

const STEPS: Record<InstallerStep, (c: Ctx) => Promise<void>> = { look, ready, signin, console: watchConsole, finish, repair };

// ── 상태 ─────────────────────────────────────────────

/** 앱이 tailnet 주소에 여는 HTTPS 포트. 아직 설정 파일이 없으면 기본값. */
function httpsPort(L: Layout): number {
  try {
    const p = Number(readEnvFile(L.envFile).HTTPS_PORT?.trim() || "443");
    return Number.isInteger(p) && p > 0 && p < 65536 ? p : 443;
  } catch {
    return 443;
  }
}

/** Tailscale 상태에서 마법사에 알릴 사실. 지금 모르는 키는 undefined(파일에서 빠진다). */
function tailscaleFacts(c: Ctx, s: TailscaleState): StatusValues {
  const running = s.state === "Running";
  const port = httpsPort(dataLayout(c.d.env));
  const manager = c.o.manager ? normalizeLogin(c.o.manager) : "";
  const dns = running ? !s.magicDnsOff && !!s.self : undefined;
  return {
    signedIn: s.usedByOther ? "other" : running ? "yes" : "no",
    login: running && s.login ? s.login : undefined,
    same: running && s.login && manager ? (normalizeLogin(s.login) === manager ? "yes" : "no") : undefined,
    host: s.self?.dnsName,
    url: s.self ? `https://${s.self.dnsName}${port === 443 ? "" : `:${port}`}/` : undefined,
    dns: dns === undefined ? undefined : dns ? "on" : "off",
    https: dns === undefined ? undefined : dns && s.certReady ? "on" : "off",
    expiry: running ? (s.keyExpiry ? s.keyExpiry.slice(0, 10) : "off") : undefined,
  };
}

async function facts(c: Ctx, tries = 3): Promise<StatusValues> {
  const sleep = await sleepSetting(c.run);
  const bin = c.d.findTailscale();
  const all: StatusValues = { sleep, tailscale: bin ? "yes" : "no", signedIn: "no", ...(bin ? tailscaleFacts(c, await settle(c, c.exec(bin), tries)) : {}) };
  c.status.set(all);
  return all;
}

// ── look, ready ──────────────────────────────────────

async function look(c: Ctx): Promise<void> {
  c.say("이 PC의 상태를 보고 있어요.");
  await facts(c);
  c.say("다 봤어요.");
}

async function ready(c: Ctx): Promise<void> {
  if (c.o.sleep) {
    c.say("잠들지 않게 바꾸고 있어요.");
    if ((await turnSleepOff(c.run)) !== "off") c.status.set({ sleepProblem: "절전을 끄지 못했어요. 설정 → 시스템 → 전원에서 절전을 '안 함'으로 바꾸세요." });
  }
  if (c.o.tailscale && !c.d.findTailscale()) {
    c.say("Tailscale을 받아 설치하고 있어요. 몇 분 걸려요.");
    const code = await installTailscale(c.run);
    if (code !== 0 || !c.d.findTailscale()) c.status.set({ tailscaleProblem: tailscaleInstallProblem(code) });
  }
  c.say("이 PC의 상태를 다시 보고 있어요.");
  await facts(c, 10);
  c.say(c.status.get("sleepProblem") || c.status.get("tailscaleProblem") ? "하지 못한 것이 있어요." : "준비했어요.");
}

// ── signin ───────────────────────────────────────────

function tailscaleBin(c: Ctx): string {
  const bin = c.d.findTailscale();
  if (!bin) throw new StepFailed("Tailscale이 설치돼 있지 않아요.", "Tailscale을 먼저 설치하세요.", { tailscale: "no" });
  return bin;
}

async function signin(c: Ctx): Promise<void> {
  const bin = tailscaleBin(c);
  const exec = c.exec(bin);
  c.say("Tailscale을 켜고 있어요.");
  let s = await settle(c, exec);
  if (s.usedByOther) throw new StepFailed("이 PC의 다른 Windows 계정이 Tailscale을 쓰고 있어요.", OTHER_USER, { signedIn: "other" });

  let opened = false;
  const open = async (url: string) => {
    opened = true;
    c.status.set({ waiting: "browser", authUrl: url });
    c.say("인터넷 창에서 사무실 공용 계정으로 로그인하고 [Connect]를 누르세요.");
    // 관리자의 브라우저로 여는 대신 explorer에 맡긴다. 끝나기를 기다리지 않는다.
    void c.d.run("explorer.exe", [url]).catch(() => undefined);
  };
  const onState = (now: TailscaleState, first: boolean) => {
    if (now.state !== "NeedsMachineAuth" || !first) return;
    c.status.set({ waiting: "approval" });
    c.say("이 계정은 기기 승인이 필요해요. 관리 콘솔 Machines에서 이 PC를 승인(Approve)하세요.");
  };
  const noWait: StatusValues = { waiting: undefined, authUrl: undefined };
  const running = (x: TailscaleState) => x.state === "Running";
  const before = running(s) ? s.login : "";

  if (before && c.o.switch) {
    const changed = (x: TailscaleState) => running(x) && !!x.login && normalizeLogin(x.login) !== normalizeLogin(before);
    const profile = (await currentProfile(exec)) ?? before;
    c.say("로그인 페이지를 준비하고 있어요.");
    // `tailscale login`은 새 빈 프로필로 먼저 옮긴다. 끝나지 않으면 이 PC가 로그아웃된 채 남으므로 쓰던 계정으로 되돌린다.
    const back = async (): Promise<boolean> => {
      c.status.set(noWait);
      c.say("쓰던 계정으로 되돌리고 있어요.");
      const r = await c.d.exec(bin)(["switch", profile], 15_000).catch(() => null);
      const now = await readState(c.d.exec(bin)).catch(() => null);
      if (now) c.status.set(tailscaleFacts(c, now));
      return r?.code === 0 || now?.state === "Running";
    };
    try {
      s = await login(c, exec, open, { command: "login", done: changed, onState });
    } catch (e) {
      await back();
      throw e;
    }
    if (!changed(s)) {
      if (running(s) && !opened) throw new StepFailed("로그인 페이지를 열지 못했어요.", "잠시 뒤 다시 하세요. 지금 계정은 그대로예요.", { ...noWait, ...tailscaleFacts(c, s) });
      if (running(s)) throw new StepFailed("같은 계정으로 다시 로그인했어요.", "인터넷 창에서 [Use another account]처럼 다른 계정을 고르는 단추를 눌러 사무실 공용 계정으로 로그인하세요.", { ...noWait, ...tailscaleFacts(c, s) });
      const restored = await back();
      throw new StepFailed("로그인이 끝나지 않았어요.", restored ? "쓰던 계정으로 되돌려 뒀어요. 다시 해 보세요." : "로그인 페이지를 다시 열어 로그인하세요.");
    }
  } else if (!before) {
    c.say("로그인 페이지를 준비하고 있어요.");
    s = await login(c, exec, open, { onState });
    if (!running(s)) {
      throw new StepFailed(
        "로그인이 끝나지 않았어요.",
        s.usedByOther ? OTHER_USER : s.state === "NeedsMachineAuth" ? "관리 콘솔 Machines에서 이 PC를 승인(Approve)한 뒤 다시 하세요." : "로그인 페이지를 다시 열어 로그인하세요.",
        { ...noWait, ...tailscaleFacts(c, s) },
      );
    }
  }

  c.status.set({ ...noWait, tailscale: "yes" });
  c.say("로그인됐어요. 연결을 마무리하고 있어요.");
  c.status.set({ unattendedProblem: (await setUnattended(exec)) ?? undefined });
  // 켜는 순간 연결이 잠깐 끊겼다 돌아올 수 있다.
  s = await settle(c, exec);
  c.status.set(tailscaleFacts(c, s));
  c.say("로그인됐어요.");
}

// ── console ──────────────────────────────────────────

async function watchConsole(c: Ctx): Promise<void> {
  const exec = c.exec(tailscaleBin(c));
  const until = c.d.now().getTime() + CONSOLE_MAX_MS;
  let cert = { host: "", state: "" as "" | "trying" | "yes" | "no", tries: 0, nextAt: 0 };
  c.say("관리 콘솔에서 켜면 여기가 저절로 바뀌어요.");
  while (c.d.now().getTime() < until) {
    const s = await readState(exec);
    const f = tailscaleFacts(c, s);
    if (s.self && s.self.dnsName !== cert.host) {
      cert = { host: s.self.dnsName, state: "", tries: 0, nextAt: 0 };
      c.status.set({ certProblem: undefined });
    }
    // 인증서는 뒤에서 받아 본다(1~2분). 그동안에도 화면의 나머지는 계속 바뀐다.
    if (f.https === "on" && (cert.state === "" || cert.state === "no") && cert.tries < CERT_TRIES && c.d.now().getTime() >= cert.nextAt) {
      const mine = cert;
      mine.state = "trying";
      mine.tries++;
      void tryCert(exec, mine.host, c.d.tempDir)
        .catch((e: Error) => (e instanceof Stopped ? "그만뒀어요." : `인증서를 받아 보지 못했어요(${e.message}).`))
        .then((problem) => {
          mine.state = problem ? "no" : "yes";
          mine.nextAt = c.d.now().getTime() + CERT_RETRY_MS;
          if (mine !== cert) return;
          if (problem) c.log.add(problem);
          c.status.set({ certProblem: problem ?? undefined });
        });
    }
    const pages = f.dns === "on" && f.https === "on" && f.expiry === "off";
    // 콘솔에서 할 일이 다 됐는데 인증서만 계속 안 되면 붙잡아 두지 않는다. 앱도 스스로 다시 받아 본다.
    const certOver = cert.state === "yes" || (cert.state === "no" && cert.tries >= CERT_TRIES);
    c.status.set({ ...f, cert: cert.state === "yes" || cert.state === "no" ? cert.state : undefined });
    if (pages && certOver) return c.say(cert.state === "yes" ? "다 됐어요." : "콘솔에서 할 일은 다 됐어요. 인증서는 앱이 다시 받아 볼게요.");
    const message = f.signedIn !== "yes" ? "Tailscale 연결을 기다리고 있어요." : cert.state === "trying" ? "인증서를 받아 보고 있어요. 1~2분 걸려요." : "관리 콘솔에서 켜면 여기가 저절로 바뀌어요.";
    if (c.status.get("message") !== message) c.say(message);
    await c.sleep(3000);
  }
  throw new Stopped();
}

// ── finish, repair ───────────────────────────────────

const STAGE: Record<SetupStage, [number, string]> = {
  check: [5, "설치할 수 있는 PC인지 보고 있어요."],
  folders: [10, "설정 폴더를 만들고 있어요."],
  initdb: [15, "DB를 만들고 있어요. 1분쯤 걸려요."],
  start: [35, "DB를 켜고 있어요."],
  database: [40, "앱이 쓸 DB를 준비하고 있어요."],
  app: [45, "앱의 표와 첫 책임자 계정을 만들고 있어요."],
  stop: [58, "DB를 정리하고 있어요."],
};

/** 오류 줄을 모으면서 기록에도 남긴다. */
function collector(c: Ctx) {
  const errs: string[] = [];
  return {
    errs,
    log: (m: string) => c.log.add(m),
    err: (m: string) => {
      errs.push(m.replace(/\s*\r?\n\s*/g, " "));
      c.log.add(m);
    },
  };
}

/** 설정 파일의 비밀값을 가릴 목록에 더한다. */
function knowSecrets(c: Ctx, env: Record<string, string>): void {
  c.redactor.add(env.BACKUP_PASSWORD);
  try {
    c.redactor.add(decodeURIComponent(new URL(env.DATABASE_URL ?? "").password));
  } catch {
    // 주소를 읽지 못하면 접속 주소 모양으로 가린다.
  }
}

async function finish(c: Ctx): Promise<void> {
  const { d, o } = c;
  const L = dataLayout(d.env);
  const manager = normalizeLogin(o.manager ?? "");
  if (!manager) throw new StepFailed("첫 책임자 계정이 없어요.", "앞 화면에서 첫 책임자의 계정을 적으세요.", { password: "no", service: "no" });
  const test = o["test-install"] ? " --test-install" : "";

  // 이미 설정된 PC(같은 마법사에서 다시 눌렀거나 도우미가 도중에 꺼짐): 설정은 덮어쓰지 않는다.
  if (fs.existsSync(L.envFile)) {
    throw new StepFailed(
      "이 PC에는 설정 파일이 이미 있어 처음 설정을 다시 하지 않았어요.",
      `${OPEN_ADMIN} 아래 명령을 하세요. 그래도 안 되면 개발자에게 알리세요.`,
      { again: "pos service install", password: "yes", service: "no", retry: "no" },
    );
  }

  c.say("이 PC의 Tailscale을 보고 있어요.", 2);
  const left: string[] = [];
  const pcLogin = await readyTailscale(c, left);
  let shared = pcLogin ? "failed" : "none";

  const out = collector(c);
  const hadData = hasPgdata(L);
  const code = await runSetup(
    {
      manager,
      name: o.name ?? "",
      backupDir: o["backup-dir"],
      pgPort: o["pg-port"] ? Number(o["pg-port"]) : undefined,
      appPort: o.port ? Number(o.port) : undefined,
      testInstall: o["test-install"],
      managerPin: d.pin,
    },
    {
      run: c.run,
      log: out.log,
      err: out.err,
      platform: d.platform,
      env: d.env,
      install: d.install,
      ask: null,
      portInUse: d.portInUse,
      provision: d.provision,
      now: d.now,
      showPassword: false,
      onSecrets: (v) => c.redactor.add(...v),
      onStage: (stage) => {
        // 이 폴더의 권한을 막은 뒤에만 기록을 남긴다.
        if (stage === "folders") c.logs = L.logs;
        c.say(STAGE[stage][1], STAGE[stage][0]);
      },
      prepareApp: async (url, m) => {
        const db = d.openDb(url);
        try {
          c.log.add(`DB 구조 적용: ${(await db.migrate()).join(", ")}`);
          await db.createManager(m.login, m.name);
          if (m.pin !== undefined && (await db.setFirstPin(m.login, m.pin)) === "missing") throw new Error("첫 책임자의 PIN을 정하지 못했어요.");
          if (!pcLogin) return;
          c.say("이 PC의 계정을 공용 계정으로 등록하고 있어요.", 55);
          shared = pcLogin === m.login ? "same" : await db.registerShared(pcLogin).then(sharedWord, (e: Error) => (c.log.add(`공용 계정 등록 실패: ${e.message}`), "failed"));
        } finally {
          await db.close();
        }
      },
    },
  );
  if (c.logs) c.log.write(c.logs);

  // EXIT_SERVICE_PENDING: 설정은 끝났고 폴더 권한을 다시 막는 것만 실패했다. 서비스 등록이 등록 전에 다시 막아 본다.
  if (code !== 0 && code !== EXIT_SERVICE_PENDING) {
    const [first = "처음 설정을 마치지 못했어요.", ...rest] = out.errs.filter((m) => !m.startsWith(STOPPED_MIDWAY));
    const again = `pos setup --service${test}`;
    // 처음에 설정도 데이터도 없던 PC면 지금 있는 것은 방금 만들다 만 것뿐이다. 지우지 않고 이름만 바꿔 두어 바로 다시 할 수 있게 한다.
    const clear = !hadData && setAside(L, d.now());
    const hint = clear
      ? [...rest, `고친 뒤 다시 하거나, ${OPEN_ADMIN} 아래 명령을 하세요.`]
      : hadData
        ? rest
        : [...rest, `만들다 만 설정이 남아 있어요. PC를 다시 시작하고 ${L.dir} 폴더의 이름을 FoodBankPOS-old로 바꾼 다음, ${OPEN_ADMIN} 아래 명령을 하세요.`];
    throw new StepFailed(first, hint.join(" "), { again, password: "no", service: "no", shared: undefined, retry: clear ? "yes" : "no" });
  }

  c.status.set({ password: "yes", shared });
  if (d.pin === undefined) left.push(`책임자의 PIN 정하기(${PREPARE_LATER})`);
  c.say("서비스를 등록하고 앱을 켜고 있어요. 1~2분 걸려요.", 62);
  const reg = collector(c);
  if (!(await registerService(c, reg))) throw serviceFailed(reg.errs, L);
  left.push(...reg.errs);
  await wrapUp(c, left, shared);
}

async function repair(c: Ctx): Promise<void> {
  const { d } = c;
  const L = dataLayout(d.env);
  let env: Record<string, string>;
  try {
    env = readEnvFile(L.envFile);
  } catch (e) {
    throw new StepFailed(`설정 파일을 읽지 못했어요(${L.envFile}, ${(e as NodeJS.ErrnoException).code ?? "오류"}).`, "이 화면을 찍어 개발자에게 보내세요.", { password: "no", service: "no" });
  }
  knowSecrets(c, env);
  c.logs = L.logs;
  c.status.set({ password: env.BACKUP_PASSWORD ? "yes" : "no" });
  c.say("이 PC의 Tailscale을 보고 있어요.", 2);
  const left: string[] = [];
  const pcLogin = await readyTailscale(c, left);

  c.say("서비스를 다시 등록하고 앱을 켜고 있어요. 1~2분 걸려요.", 10);
  let reg = collector(c);
  let ok = await registerService(c, reg);
  if (!ok) {
    // DB 구조가 이전 버전이면 앱이 켜지지 않는다. 구조를 맞추고 한 번 더.
    c.say("DB 구조를 이 버전에 맞추고 있어요.", 45);
    const migrated = await withDb(d, env, (db) => db.migrate()).catch((e: Error) => (c.log.add(`DB 구조를 맞추지 못했어요: ${e.message}`), null));
    if (migrated) {
      c.log.add(migrated.length ? `DB 구조 적용: ${migrated.join(", ")}` : "적용할 구조 변경이 없어요.");
      c.say("서비스를 한 번 더 등록하고 있어요.", 55);
      reg = collector(c);
      ok = await registerService(c, reg);
    }
  }
  if (!ok) throw serviceFailed(reg.errs, L);
  left.push(...reg.errs);

  // 쓰던 PC의 계정은 묻지 않고 바꾸지 않는다. 지금 상태만 알린다.
  let shared = "none";
  if (pcLogin) {
    const kind = await withDb(d, env, (db) => db.accountKind(pcLogin)).catch((e: Error) => (c.log.add(`계정을 보지 못했어요: ${e.message}`), null));
    shared = kind === null ? "failed" : kind === "shared" ? "yes" : kind === "manager" ? "same" : "no";
  }
  // 처음 설정이 도중에 꺼진 PC면 책임자가 없을 수 있다. 그러면 아무도 관리 화면에 못 들어간다.
  if (!(await withDb(d, env, (db) => db.hasManager()).catch(() => true))) {
    left.push("첫 책임자 만들기(관리자 권한 PowerShell에서 pos create-manager --login 뒤에 책임자의 계정, 그다음 pos prepare)");
  }
  await wrapUp(c, left, shared);
}

async function withDb<T>(d: InstallerDeps, env: Record<string, string>, fn: (db: AppDb) => Promise<T>): Promise<T> {
  const db = d.openDb(env.DATABASE_URL ?? "");
  try {
    return await fn(db);
  } finally {
    await db.close();
  }
}

/**
 * 만들다 만 설정 파일과 데이터 폴더의 이름을 바꿔 둔다(pos.env.failed-<시각>, pgdata.failed-<시각>). 지우지는 않는다.
 * 치울 것이 없거나 다 치웠으면 true. PostgreSQL이 아직 쓰고 있어 못 바꾸면 false.
 */
function setAside(L: Layout, now: Date): boolean {
  const mark = `.failed-${now.toISOString().replace(/[:.]/g, "-")}`;
  try {
    // 데이터 폴더부터. 이것을 못 옮기면 짝인 설정 파일도 그대로 둔다.
    if (hasPgdata(L)) fs.renameSync(L.pgdata, L.pgdata + mark);
    if (fs.existsSync(L.envFile)) fs.renameSync(L.envFile, L.envFile + mark);
    return true;
  } catch {
    return false;
  }
}

const sharedWord = (k: Exclude<AccountKind, "new">) => (k === "shared" ? "yes" : k === "manager" ? "same" : "failed");

/** 로그인돼 있으면 Run unattended를 켜고 이 PC의 계정을 돌려준다. 아니면 빈 글자. */
async function readyTailscale(c: Ctx, left: string[]): Promise<string> {
  const bin = c.d.findTailscale();
  if (!bin) return "";
  const exec = c.exec(bin);
  let s = await settle(c, exec, 5);
  if (s.state !== "Running") return "";
  const problem = await setUnattended(exec);
  if (problem) {
    c.log.add(problem);
    left.push(LEFT_UNATTENDED);
  } else s = await settle(c, exec, 5);
  return normalizeLogin(s.login);
}

async function registerService(c: Ctx, out: ReturnType<typeof collector>): Promise<boolean> {
  const { d } = c;
  try {
    return (await serviceInstall({ run: c.run, log: out.log, err: out.err, platform: d.platform, env: d.env, install: d.install, waitForHealth: d.waitForHealth })) === 0;
  } catch (e) {
    out.err(`서비스를 등록하지 못했어요: ${(e as Error).message}`);
    return false;
  }
}

/** 설정은 끝났으므로 다시 할 것은 서비스 등록뿐이다. 마지막 줄이 멈춘 까닭이다(앞에는 멈추지 않는 안내가 있을 수 있다). */
function serviceFailed(errs: string[], L: Layout): StepFailed {
  return new StepFailed(
    errs[errs.length - 1] ?? "서비스를 등록하지 못했어요.",
    `설정과 데이터는 그대로 있어요(${L.dir}). ${OPEN_ADMIN} 아래 명령을 하세요. 같은 문제가 또 나오면 이 화면을 찍어 개발자에게 보내세요.`,
    { again: "pos service install", service: "no", retry: "no" },
  );
}

/** 바탕화면 파일, 남은 일, 앱 주소 확인. 여기서 못 한 것은 실패가 아니라 남은 일이다. */
async function wrapUp(c: Ctx, left: string[], shared: string): Promise<void> {
  const { d } = c;
  c.status.set({ service: "yes", shared, open: "no" });
  c.say("바탕화면에 바로가기와 사무실 PC 준비 파일을 만들고 있어요.", 82);
  const f = await facts(c, 5);
  const url = typeof f.url === "string" ? f.url : "";

  if (f.sleep === "on") left.push(LEFT_SLEEP);
  if (f.tailscale === "no") left.push(`Tailscale 설치와 로그인(${PREPARE_LATER})`);
  else if (f.signedIn === "other") left.push(OTHER_USER);
  else if (f.signedIn === "no") left.push(`사무실 공용 계정으로 Tailscale 로그인(${PREPARE_LATER})`);
  else {
    if (shared === "same") left.push(`${LEFT_SWITCH}(지금은 책임자 계정이라 직원 고르기가 안 나와요. 바꾼 뒤 ${PREPARE_LATER})`);
    else if (shared !== "yes") left.push(`이 PC의 계정을 공용 계정으로 정하기(${PREPARE_LATER})`);
    if (f.dns !== "on" || f.https !== "on") left.push(LEFT_DNS);
    if (f.expiry !== "off") left.push(LEFT_EXPIRY);
  }

  if (url) {
    try {
      writeAppLink(d.desktop, url);
    } catch (e) {
      left.push(`바탕화면 바로가기를 만들지 못했어요. ${(e as Error).message}`);
    }
    try {
      c.status.set({ kit: writeStaffKit(d.desktop, url) });
    } catch (e) {
      left.push(`사무실 PC 준비 파일을 만들지 못했어요. ${(e as Error).message}`);
    }
  } else if (f.signedIn === "yes") left.push(`MagicDNS를 켠 뒤 바탕화면 파일 만들기(${PREPARE_LATER})`);

  let open = false;
  if (url && f.dns === "on" && f.https === "on") {
    c.say("앱 주소가 열리는지 보고 있어요. 처음에는 1~2분 걸려요.", 85);
    const start = d.now().getTime();
    for (;;) {
      open = await d.probe(url).catch(() => false);
      const spent = d.now().getTime() - start;
      if (open || spent >= ADDRESS_MAX_MS) break;
      c.status.set({ percent: Math.min(99, 85 + Math.floor((14 * spent) / ADDRESS_MAX_MS)) });
      await c.sleep(3000);
    }
    if (!open) left.push("앱 주소가 아직 답하지 않아요. 몇 분 뒤 바탕화면의 [FoodBank POS]로 열어 보세요.");
  }
  c.status.set({ open: open ? "yes" : "no", left: left.length ? left.map((l) => l.replaceAll("|", "/")).join(" | ") : undefined });
  c.say(left.length ? "설치는 끝났고, 남은 일이 있어요." : "다 됐어요.", 100);
  for (const l of left) c.log.add(`남은 일: ${l}`);
}

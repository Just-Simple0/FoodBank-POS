import path from "node:path";
import { normalizeLogin } from "../identity.js";
import { fetchCert, parseSelf, type TailnetSelf, type TailscaleExec } from "../tailscale/self.js";
import type { Runner } from "./system.js";
import { installTailscale, tailscaleInstallProblem } from "./tailscale-install.js";

/**
 * 메인 PC 준비 마법사(#52). `pos setup`의 앞부분과 `pos prepare`가 부른다. 조각들은 설치 마법사의 도우미(installer-steps.ts)도 쓴다.
 * 절전 끄기, Tailscale 설치·로그인·Run unattended, MagicDNS·HTTPS 인증서, 노드 키 만료를 차례로 보고,
 * 이미 된 것은 건너뛰고 사람이 할 것은 그 페이지를 열어 준 뒤 기다린다.
 *
 * 물어볼 수 있는 창에서만 부른다(조용한 설치·업데이트·CI는 아무것도 묻거나 바꾸지 않는다).
 * 여기서 못 끝낸 것이 있어도 설치는 막지 않는다. 앱은 Tailscale이 준비될 때까지 스스로 다시 본다.
 */

export const DNS_PAGE = "https://login.tailscale.com/admin/dns";
export const MACHINES_PAGE = "https://login.tailscale.com/admin/machines";

export interface MainPcDeps {
  run: Runner;
  log: (msg: string) => void;
  ask: (question: string) => Promise<string>;
  /** 깔린 tailscale.exe. 없으면 null. */
  findTailscale: () => string | null;
  exec: (bin: string) => TailscaleExec;
  sleep: (ms: number) => Promise<void>;
  /** 인증서를 시험 삼아 받을, 본인만 읽는 임시 폴더. */
  tempDir: () => TempDir | Promise<TempDir>;
}

export interface TempDir {
  dir: string;
  remove: () => void;
}

export interface TailscaleState {
  state: string;
  self: TailnetSelf | null;
  login: string;
  authUrl: string;
  /** 노드 키가 만료되는 때. 만료를 껐으면(또는 값이 없으면) 빈 글자. */
  keyExpiry: string;
  magicDnsOff: boolean;
  /** 관리 콘솔에서 HTTPS 인증서를 켜서 이 이름의 인증서를 받을 수 있는지. */
  certReady: boolean;
  usedByOther: boolean;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** `tailscale status --json`에서 마법사가 보는 값. */
export function parseState(raw: unknown): TailscaleState {
  const r = obj(raw);
  const self = obj(r.Self);
  const user = obj(obj(r.User)[String(self.UserID ?? "")]);
  const tailnetSelf = parseSelf(raw);
  const certDomains = Array.isArray(r.CertDomains) ? r.CertDomains.map((d) => str(d).toLowerCase()) : [];
  return {
    state: str(r.BackendState),
    self: tailnetSelf,
    login: str(user.LoginName),
    authUrl: str(r.AuthURL),
    keyExpiry: str(self.KeyExpiry).startsWith("0001-") ? "" : str(self.KeyExpiry),
    magicDnsOff: obj(r.CurrentTailnet).MagicDNSEnabled === false,
    certReady: !!tailnetSelf && certDomains.includes(tailnetSelf.dnsName),
    usedByOther: str(r.BackendState) === "InUseOtherUser",
  };
}

export async function readState(exec: TailscaleExec): Promise<TailscaleState> {
  const r = await exec(["status", "--json", "--peers=false"], 10_000);
  try {
    return parseState(JSON.parse(r.stdout));
  } catch {
    return { ...parseState(null), usedByOther: /already in use/i.test(r.stderr) };
  }
}

/** 네(y)인지. 한글 자판 상태로 누른 ㅛ도 받는다. 그냥 Enter는 아니요. */
export function isYes(answer: string): boolean {
  return /^(y|yes|ㅛ|네|예|응)$/i.test(answer.trim());
}

/** 로그인 화면 주소는 Tailscale 사이트의 것만 연다. */
export function isLoginUrl(u: string): boolean {
  return /^https:\/\/login\.tailscale\.com\/[A-Za-z0-9/_?=&%.-]+$/.test(u);
}

/** powercfg /query 끝의 두 값(전원 연결, 배터리) 가운데 전원 연결 쪽(초). 이름은 표시 언어마다 달라 값의 자리로 읽는다. */
export function parseAcSeconds(text: string): number | null {
  const hex = text.match(/0x[0-9a-f]{8}/gi) ?? [];
  return hex.length >= 2 ? Number.parseInt(hex[hex.length - 2]!, 16) : null;
}

/** 전원에 꽂혀 있을 때 절전이나 최대 절전이 켜져 있는지. 절전 값을 못 읽으면 unknown. */
export async function sleepSetting(run: Runner): Promise<"on" | "off" | "unknown"> {
  let on = false;
  let unknown = false;
  for (const setting of ["STANDBYIDLE", "HIBERNATEIDLE"]) {
    const r = await run("powercfg.exe", ["/query", "SCHEME_CURRENT", "SUB_SLEEP", setting]);
    const sec = r.code === 0 ? parseAcSeconds(r.stdout) : null;
    // 최대 절전이 없는 PC는 값이 없다.
    if (sec === null) unknown ||= setting === "STANDBYIDLE";
    else if (sec !== 0) on = true;
  }
  return on ? "on" : unknown ? "unknown" : "off";
}

/** 전원에 꽂혀 있을 때 잠들지 않게 하고, 바뀐 값을 다시 읽어 돌려준다. */
export async function turnSleepOff(run: Runner): Promise<"on" | "off" | "unknown"> {
  await run("powercfg.exe", ["/change", "standby-timeout-ac", "0"]);
  await run("powercfg.exe", ["/change", "hibernate-timeout-ac", "0"]);
  return sleepSetting(run);
}

/** 인증서를 임시 폴더에 받아 보고 지운다. 받았으면 null, 아니면 까닭. */
export async function tryCert(exec: TailscaleExec, dnsName: string, tempDir: MainPcDeps["tempDir"]): Promise<string | null> {
  const tmp = await tempDir();
  try {
    return await fetchCert(exec, dnsName, path.join(tmp.dir, "cert.pem"), path.join(tmp.dir, "key.pem"));
  } finally {
    tmp.remove();
  }
}

/** Windows에서 로그아웃해도 연결이 남게(Run unattended) 한다. 됐으면 null, 아니면 까닭. */
export async function setUnattended(exec: TailscaleExec): Promise<string | null> {
  const r = await exec(["set", "--unattended=true"], 30_000);
  if (r.code === 0) return null;
  if (/already in use/i.test(r.stderr)) return OTHER_USER;
  return `Run unattended를 켜지 못했어요(${r.stderr.trim().split(/\r?\n/)[0] || `코드 ${r.code}`}). Tailscale 아이콘 → Preferences → Run unattended를 켜세요.`;
}

export const OTHER_USER = "이 PC의 다른 Windows 계정이 Tailscale을 쓰고 있어요. 그 계정에서 Tailscale 아이콘 → Preferences → Run unattended를 켜거나, 거기서 로그아웃한 뒤 다시 하세요.";
/** 이 PC의 Tailscale 계정이 책임자 계정일 때의 경고. */
export const SAME_AS_MANAGER = "이 PC의 Tailscale이 책임자 계정으로 로그인돼 있어요. 이대로면 직원 고르기가 안 나와요. 사무실 계정으로 바꾸세요.";
export const HOW_TO_SWITCH = "화면 오른쪽 아래 Tailscale 아이콘 → 계정 이름 → Add another account에서 사무실 공용 계정으로 로그인하면 돼요.";
export const LEFT_SLEEP = "절전 끄기(설정 → 시스템 → 전원)";
export const LEFT_DNS = "MagicDNS와 HTTPS 인증서 켜기(Tailscale 관리 콘솔 → DNS)";
export const LEFT_EXPIRY = "로그인 만료 끄기(Tailscale 관리 콘솔 → Machines → 이 PC → Disable key expiry)";
export const LEFT_UNATTENDED = "Run unattended 켜기(Tailscale 아이콘 → Preferences)";
export const LEFT_SWITCH = "이 PC의 Tailscale을 사무실 공용 계정으로 바꾸기";

/**
 * 준비를 돌리고, 끝내지 못한 것을 한 줄씩 돌려준다(없으면 빈 목록).
 * manager: 첫 책임자의 계정을 알면. 이 PC의 계정과 같으면 경고한다.
 */
export async function prepareMainPc(d: MainPcDeps, opts: { manager?: string } = {}): Promise<string[]> {
  const left: string[] = [];
  const { log } = d;
  const step = (n: number, title: string) => {
    log("");
    log(`── ${n} / 5  ${title}`);
  };
  /** 관리자의 브라우저로 여는 대신 explorer에 맡긴다. 열리지 않아도 주소를 보고 직접 열 수 있다. */
  const open = async (url: string) => {
    log(`   인터넷 창에서 ${url} 를 열어요. 안 열리면 이 주소를 직접 여세요.`);
    await d.run("explorer.exe", [url]);
  };
  const waiting = "다 했으면 Enter, 나중에 하려면 n을 누르고 Enter: ";
  const later = (a: string) => /^(n|ㅜ|no|아니요)$/i.test(a.trim());

  log("메인 PC 준비를 확인할게요. 이미 된 것은 건너뛰어요.");

  // 1. 절전
  step(1, "절전 끄기");
  // 절전 값을 못 읽으면 켜져 있는 것으로 보고 묻는다.
  if ((await sleepSetting(d.run)) === "off") log("   이미 꺼져 있어요.");
  else {
    log("   이 PC가 잠들면 모든 직원이 프로그램을 못 써요. 화면만 꺼지는 것은 그대로 둬요.");
    if (isYes(await d.ask("   전원에 꽂혀 있을 때 잠들지 않게 할까요? (y를 누르고 Enter): "))) {
      if ((await turnSleepOff(d.run)) !== "off") {
        log("   바꾸지 못했어요. 설정 → 시스템 → 전원에서 절전을 '안 함'으로 바꾸세요.");
        left.push(LEFT_SLEEP);
      } else log("   껐어요.");
    } else left.push(LEFT_SLEEP);
  }

  // 2. Tailscale 설치
  step(2, "Tailscale 설치");
  let bin = d.findTailscale();
  if (bin) log("   이미 설치돼 있어요.");
  else {
    log("   다른 사무실 PC와 안전하게 이어 주는 프로그램이에요. 공식 사이트에서 받아 설치하고, 이용 약관(tailscale.com/terms)에 동의하는 것으로 봐요.");
    if (!isYes(await d.ask("   지금 설치할까요? (y를 누르고 Enter): "))) return [...left, "Tailscale 설치와 그다음 단계"];
    const code = await installTailscale(d.run);
    bin = d.findTailscale();
    if (code !== 0 || !bin) {
      log(`   ${tailscaleInstallProblem(code)}`);
      return [...left, "Tailscale 설치와 그다음 단계"];
    }
    log("   설치했어요.");
  }
  const exec = d.exec(bin);

  // 3. 로그인과 Run unattended
  step(3, "사무실 공용 계정으로 로그인");
  let s = await settle(d, exec);
  if (!s.usedByOther && s.state !== "Running") {
    log("   인터넷 창이 열리면 사무실 공용 계정으로 로그인하고 [Connect]를 누르세요.");
    log("   책임자 개인 계정으로 하면 이 PC를 쓰는 모두가 책임자가 돼요.");
    await d.ask("   준비됐으면 Enter: ");
    s = await login(d, exec, open, {
      onState: (now, first) => {
        if (now.state === "NeedsMachineAuth" && first) log("   이 계정은 기기 승인이 필요해요. 관리 콘솔 Machines에서 이 PC를 승인(Approve)하세요.");
      },
    });
  }
  if (s.state !== "Running") {
    log(s.usedByOther ? `   ${OTHER_USER}` : "   로그인이 끝나지 않았어요. 화면 오른쪽 아래 Tailscale 아이콘에서 로그인한 뒤 다시 하세요.");
    return [...left, "Tailscale 로그인과 그다음 단계"];
  }
  log(`   로그인돼 있어요${s.login ? `: ${s.login}` : ""}. 사무실 공용 계정이 맞는지 보세요.`);
  const same = !!opts.manager && normalizeLogin(s.login) === normalizeLogin(opts.manager);
  if (same) {
    log(`   주의: ${SAME_AS_MANAGER}`);
    log(`   ${HOW_TO_SWITCH}`);
    left.push(LEFT_SWITCH);
  }
  const un = await setUnattended(exec);
  if (un === null) {
    log("   Run unattended를 켰어요. Windows에서 로그아웃하거나 PC를 다시 시작해도 연결이 이어져요.");
    // 켜는 순간 연결이 잠깐 끊겼다 돌아올 수 있다.
    s = await settle(d, exec);
  } else {
    log(`   ${un}`);
    left.push(LEFT_UNATTENDED);
  }

  // 4. MagicDNS와 HTTPS 인증서
  step(4, "주소(MagicDNS)와 HTTPS 인증서");
  const addressProblem = async (): Promise<string | null> => {
    s = await readState(exec);
    if (s.magicDnsOff || !s.self) return "MagicDNS가 꺼져 있어요.";
    log("   인증서를 받아 보고 있어요. 처음에는 1~2분 걸려요…");
    return tryCert(exec, s.self.dnsName, d.tempDir);
  };
  let problem = await addressProblem();
  for (let i = 0; problem && i < 5; i++) {
    log(`   ${problem}`);
    log("   열리는 페이지에서 [Enable MagicDNS]가 보이면 누르고, 맨 아래 HTTPS Certificates의 [Enable HTTPS]를 누르세요.");
    await open(DNS_PAGE);
    if (later(await d.ask(`   ${waiting}`))) break;
    problem = await addressProblem();
  }
  if (problem) left.push(LEFT_DNS);
  else log(`   됐어요. 이 PC의 주소: https://${s.self!.dnsName}/`);

  // 5. 노드 키 만료
  step(5, "로그인 만료 끄기");
  if (!s.keyExpiry) log("   이미 꺼져 있는 것으로 보여요.");
  else {
    log(`   그대로 두면 ${s.keyExpiry.slice(0, 10)}에 로그인이 풀려 모든 직원이 못 써요(기본 180일).`);
    log("   열리는 페이지에서 이 PC 줄의 오른쪽 끝 [⋯] → [Disable key expiry]를 누르세요.");
    let off = false;
    for (let i = 0; !off && i < 3; i++) {
      await open(MACHINES_PAGE);
      if (later(await d.ask(`   ${waiting}`))) break;
      for (let j = 0; !off && j < 5; j++) {
        off = !(await readState(exec)).keyExpiry;
        if (!off) await d.sleep(2000);
      }
      log(off ? "   껐어요." : "   아직 켜져 있어요. 이 PC의 줄이 맞는지 보세요.");
    }
    if (!off) left.push(LEFT_EXPIRY);
  }
  return left;
}

/** 막 켠 직후의 비어 있는 상태가 지나가기를 잠깐(2초씩 tries번) 기다린다. */
export async function settle(d: Pick<MainPcDeps, "sleep">, exec: TailscaleExec, tries = 10): Promise<TailscaleState> {
  let s = await readState(exec);
  for (let i = 0; i < tries && !s.usedByOther && !["Running", "NeedsLogin", "NeedsMachineAuth", "Stopped"].includes(s.state); i++) {
    await d.sleep(2000);
    s = await readState(exec);
  }
  return s;
}

export interface LoginOptions {
  /** up: 지금 프로필에 로그인. login: 새 프로필을 더해 다른 계정으로 로그인(옛 프로필은 목록에 남는다). */
  command?: "up" | "login";
  /** 다 됐는지. 기본은 Running이면 됨. */
  done?: (s: TailscaleState) => boolean;
  /** 상태를 읽을 때마다. first는 그 상태(BackendState)를 처음 봤을 때. */
  onState?: (s: TailscaleState, first: boolean) => void;
}

/** `tailscale up`(또는 login)을 띄워 두고, 로그인 주소가 나오면 열고, 로그인될 때까지(10분) 기다린다. */
export async function login(
  d: Pick<MainPcDeps, "sleep">,
  exec: TailscaleExec,
  open: (url: string) => Promise<void>,
  o: LoginOptions = {},
): Promise<TailscaleState> {
  const command = o.command ?? "up";
  const done = o.done ?? ((s) => s.state === "Running");
  let ended = false;
  const up = (async () => {
    // --unattended로 시작해야 이 명령이 끝난 뒤에도 연결이 남는다. 예전 설정이 있어 거절하면 설정을 바꾸지 않는 up으로 한 번 더.
    const r = await exec([command, "--unattended", "--timeout=10m"], 11 * 60_000);
    if (r.code !== 0 && /non-default flags/i.test(r.stderr)) await exec([command, "--timeout=10m"], 11 * 60_000);
  })()
    .catch(() => undefined)
    .finally(() => {
      ended = true;
    });
  let opened = "";
  const seen = new Set<string>();
  const look = async () => {
    const now = await readState(exec);
    o.onState?.(now, !seen.has(now.state));
    seen.add(now.state);
    return now;
  };
  let s = await look();
  // 2초마다 300번 = 10분. 명령이 먼저 끝났으면(로그인됨, 또는 실패) 조금만 더 본다.
  for (let i = 0, after = 0; i < 300 && after < 5 && !done(s) && !s.usedByOther; i++) {
    if (s.authUrl && s.authUrl !== opened && isLoginUrl(s.authUrl)) {
      opened = s.authUrl;
      await open(s.authUrl);
    }
    await d.sleep(2000);
    if (ended) after++;
    s = await look();
  }
  if (ended) await up;
  return s;
}

/** 지금 쓰는 Tailscale 프로필의 ID(`tailscale switch --list`에서 * 표시가 있는 줄). 모르면 null. */
export async function currentProfile(exec: TailscaleExec): Promise<string | null> {
  const r = await exec(["switch", "--list"], 10_000);
  const row = r.code === 0 ? r.stdout.split(/\r?\n/).find((l) => l.trimEnd().endsWith("*")) : undefined;
  const id = row?.trim().split(/\s+/)[0] ?? "";
  return /^[0-9A-Za-z]+$/.test(id) ? id : null;
}

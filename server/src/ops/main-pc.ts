import path from "node:path";
import { fetchCert, parseSelf, type TailnetSelf, type TailscaleExec } from "../tailscale/self.js";
import type { Runner } from "./system.js";
import { installTailscale, tailscaleInstallProblem } from "./tailscale-install.js";

/**
 * 메인 PC 준비 마법사(#52). `pos setup`의 앞부분과 `pos prepare`가 부른다.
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
  tempDir: () => { dir: string; remove: () => void };
}

interface TailscaleState {
  state: string;
  self: TailnetSelf | null;
  login: string;
  authUrl: string;
  /** 노드 키가 만료되는 때. 만료를 껐으면(또는 값이 없으면) 빈 글자. */
  keyExpiry: string;
  magicDnsOff: boolean;
  usedByOther: boolean;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** `tailscale status --json`에서 마법사가 보는 값. */
export function parseState(raw: unknown): TailscaleState {
  const r = obj(raw);
  const self = obj(r.Self);
  const user = obj(obj(r.User)[String(self.UserID ?? "")]);
  return {
    state: str(r.BackendState),
    self: parseSelf(raw),
    login: str(user.LoginName),
    authUrl: str(r.AuthURL),
    keyExpiry: str(self.KeyExpiry).startsWith("0001-") ? "" : str(self.KeyExpiry),
    magicDnsOff: obj(r.CurrentTailnet).MagicDNSEnabled === false,
    usedByOther: str(r.BackendState) === "InUseOtherUser",
  };
}

async function readState(exec: TailscaleExec): Promise<TailscaleState> {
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
function isLoginUrl(u: string): boolean {
  return /^https:\/\/login\.tailscale\.com\/[A-Za-z0-9/_?=&%.-]+$/.test(u);
}

/** powercfg /query 끝의 두 값(전원 연결, 배터리) 가운데 전원 연결 쪽(초). 이름은 표시 언어마다 달라 값의 자리로 읽는다. */
export function parseAcSeconds(text: string): number | null {
  const hex = text.match(/0x[0-9a-f]{8}/gi) ?? [];
  return hex.length >= 2 ? Number.parseInt(hex[hex.length - 2]!, 16) : null;
}

/** 준비를 돌리고, 끝내지 못한 것을 한 줄씩 돌려준다(없으면 빈 목록). */
export async function prepareMainPc(d: MainPcDeps): Promise<string[]> {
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
  const sleeping = async () => {
    let on = false;
    for (const setting of ["STANDBYIDLE", "HIBERNATEIDLE"]) {
      const r = await d.run("powercfg.exe", ["/query", "SCHEME_CURRENT", "SUB_SLEEP", setting]);
      const sec = r.code === 0 ? parseAcSeconds(r.stdout) : null;
      // 최대 절전이 없는 PC는 값이 없다. 절전 값을 못 읽으면 켜져 있는 것으로 보고 묻는다.
      if (sec === null ? setting === "STANDBYIDLE" : sec !== 0) on = true;
    }
    return on;
  };
  if (!(await sleeping())) log("   이미 꺼져 있어요.");
  else {
    log("   이 PC가 잠들면 모든 직원이 프로그램을 못 써요. 화면만 꺼지는 것은 그대로 둬요.");
    if (isYes(await d.ask("   전원에 꽂혀 있을 때 잠들지 않게 할까요? (y를 누르고 Enter): "))) {
      await d.run("powercfg.exe", ["/change", "standby-timeout-ac", "0"]);
      await d.run("powercfg.exe", ["/change", "hibernate-timeout-ac", "0"]);
      if (await sleeping()) {
        log("   바꾸지 못했어요. 설정 → 시스템 → 전원에서 절전을 '안 함'으로 바꾸세요.");
        left.push("절전 끄기(설정 → 시스템 → 전원)");
      } else log("   껐어요.");
    } else left.push("절전 끄기(설정 → 시스템 → 전원)");
  }

  // 2. Tailscale 설치
  step(2, "Tailscale 설치");
  let bin = d.findTailscale();
  if (bin) log("   이미 설치돼 있어요.");
  else {
    log("   직원 PC와 안전하게 이어 주는 프로그램이에요. 공식 사이트에서 받아 설치하고, 이용 약관(tailscale.com/terms)에 동의하는 것으로 봐요.");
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
    s = await login(d, exec, open);
  }
  const otherUser = "   이 PC의 다른 Windows 계정이 Tailscale을 쓰고 있어요. 그 계정에서 Tailscale 아이콘 → Preferences → Run unattended를 켜거나, 거기서 로그아웃한 뒤 다시 하세요.";
  if (s.state !== "Running") {
    log(s.usedByOther ? otherUser : "   로그인이 끝나지 않았어요. 화면 오른쪽 아래 Tailscale 아이콘에서 로그인한 뒤 다시 하세요.");
    return [...left, "Tailscale 로그인과 그다음 단계"];
  }
  log(`   로그인돼 있어요${s.login ? `: ${s.login}` : ""}. 사무실 공용 계정이 맞는지 보세요.`);
  const un = await exec(["set", "--unattended=true"], 30_000);
  if (un.code === 0) {
    log("   Run unattended를 켰어요. Windows에서 로그아웃하거나 PC를 다시 시작해도 연결이 이어져요.");
    // 켜는 순간 연결이 잠깐 끊겼다 돌아올 수 있다.
    s = await settle(d, exec);
  } else {
    log(/already in use/i.test(un.stderr) ? otherUser : `   Run unattended를 켜지 못했어요(${un.stderr.trim().split(/\r?\n/)[0] || `코드 ${un.code}`}). Tailscale 아이콘 → Preferences → Run unattended를 켜세요.`);
    left.push("Run unattended 켜기(Tailscale 아이콘 → Preferences)");
  }

  // 4. MagicDNS와 HTTPS 인증서
  step(4, "주소(MagicDNS)와 HTTPS 인증서");
  const addressProblem = async (): Promise<string | null> => {
    s = await readState(exec);
    if (s.magicDnsOff || !s.self) return "MagicDNS가 꺼져 있어요.";
    log("   인증서를 받아 보고 있어요. 처음에는 1~2분 걸려요…");
    const tmp = d.tempDir();
    try {
      return await fetchCert(exec, s.self.dnsName, path.join(tmp.dir, "cert.pem"), path.join(tmp.dir, "key.pem"));
    } finally {
      tmp.remove();
    }
  };
  let problem = await addressProblem();
  for (let i = 0; problem && i < 5; i++) {
    log(`   ${problem}`);
    log("   열리는 페이지에서 [Enable MagicDNS]가 보이면 누르고, 맨 아래 HTTPS Certificates의 [Enable HTTPS]를 누르세요.");
    await open(DNS_PAGE);
    if (later(await d.ask(`   ${waiting}`))) break;
    problem = await addressProblem();
  }
  if (problem) left.push("MagicDNS와 HTTPS 인증서 켜기(Tailscale 관리 콘솔 → DNS)");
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
    if (!off) left.push("로그인 만료 끄기(Tailscale 관리 콘솔 → Machines → 이 PC → Disable key expiry)");
  }
  return left;
}

/** 막 켠 직후의 비어 있는 상태가 지나가기를 잠깐 기다린다. */
async function settle(d: MainPcDeps, exec: TailscaleExec): Promise<TailscaleState> {
  let s = await readState(exec);
  for (let i = 0; i < 10 && !s.usedByOther && !["Running", "NeedsLogin", "NeedsMachineAuth", "Stopped"].includes(s.state); i++) {
    await d.sleep(2000);
    s = await readState(exec);
  }
  return s;
}

/** `tailscale up`을 띄워 두고, 로그인 주소가 나오면 열고, 로그인될 때까지(10분) 기다린다. */
async function login(d: MainPcDeps, exec: TailscaleExec, open: (url: string) => Promise<void>): Promise<TailscaleState> {
  let ended = false;
  const up = (async () => {
    // --unattended로 시작해야 이 명령이 끝난 뒤에도 연결이 남는다. 예전 설정이 있어 거절하면 설정을 바꾸지 않는 up으로 한 번 더.
    const r = await exec(["up", "--unattended", "--timeout=10m"], 11 * 60_000);
    if (r.code !== 0 && /non-default flags/i.test(r.stderr)) await exec(["up", "--timeout=10m"], 11 * 60_000);
  })()
    .catch(() => undefined)
    .finally(() => {
      ended = true;
    });
  let opened = "";
  let approval = false;
  let s = await readState(exec);
  // 2초마다 300번 = 10분. up이 먼저 끝났으면(로그인됨, 또는 실패) 조금만 더 본다.
  for (let i = 0, after = 0; i < 300 && after < 5 && s.state !== "Running" && !s.usedByOther; i++) {
    if (s.state === "NeedsMachineAuth" && !approval) {
      d.log("   이 계정은 기기 승인이 필요해요. 관리 콘솔 Machines에서 이 PC를 승인(Approve)하세요.");
      approval = true;
    }
    if (s.authUrl && s.authUrl !== opened && isLoginUrl(s.authUrl)) {
      opened = s.authUrl;
      await open(s.authUrl);
    }
    await d.sleep(2000);
    if (ended) after++;
    s = await readState(exec);
  }
  if (ended) await up;
  return s;
}

import { parseSelf, type TailscaleExec } from "./self.js";

/**
 * Tailscale Funnel: 인터넷에서 이 PC의 https://<이름>.<tailnet>.ts.net 으로 온 요청을 바깥 포트(127.0.0.1)로 넘긴다.
 * 설정은 tailscaled가 Tailscale 계정(프로필)마다 따로 갖고 있고, --bg로 켠 것은 PC를 다시 시작해도 남는다.
 * 여기서는 부르고 읽기만 한다. 언제 켜고 끌지는 public-access.ts가 정한다.
 *
 * 메인 PC 전용 포트(PORT)는 이 파일의 어느 길로도 넘기지 않는다. 남이 그렇게 해 두었으면 알아채기만 한다.
 */

const HTTPS_PORT = 443;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

/** `tailscale status --json`에서 Funnel에 필요한 것. */
export interface FunnelNode {
  /** 이 PC의 이름(main-pc.example.ts.net). 로그인 전이거나 MagicDNS가 꺼져 있으면 null. */
  host: string | null;
  signedIn: boolean;
  /** 관리 콘솔에서 HTTPS 인증서와 Funnel을 허용했는지. 허용 전에 켜는 명령을 부르면 사람이 허용할 때까지 끝나지 않는다. */
  allowed: boolean;
}

export function parseFunnelNode(raw: unknown): FunnelNode {
  const r = obj(raw);
  const self = obj(r.Self);
  const caps = new Set([...Object.keys(obj(self.CapMap)), ...(Array.isArray(self.Capabilities) ? self.Capabilities.map(String) : [])]);
  return { host: parseSelf(raw)?.dnsName ?? null, signedIn: r.BackendState === "Running", allowed: caps.has("https") && caps.has("funnel") };
}

/** 켜 두려는 것. */
export interface FunnelTarget {
  host: string;
  /** Funnel이 넘길 바깥 포트. */
  publicPort: number;
}

/**
 * on: 우리 설정이 켜져 있음, off: 443이 비었거나 우리 것이 꺼져 있음(켜도 됨),
 * conflict: 443을 다른 설정이 쓰고 있음(덮어쓰지 않는다).
 */
export type FunnelUse = "on" | "off" | "conflict";

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|::1|::|)$/i;

/** 넘기는 곳(http://127.0.0.1:3001, localhost:3001, 3001)이 이 PC의 몇 번 포트인지. 다른 PC면 null. */
function loopbackPort(target: unknown): number | null {
  if (typeof target !== "string" || !target) return null;
  if (/^\d+$/.test(target)) return Number(target);
  const m = /^(?:([a-z+]+):\/\/)?(\[[^\]]*\]|[^/:?#]*)(?::(\d+))?(?:[/?#]|$)/i.exec(target);
  if (!m || !LOOPBACK.test(m[2]!.replace(/^\[|\]$/g, ""))) return null;
  return m[3] ? Number(m[3]) : m[1]?.startsWith("https") ? 443 : 80;
}

/** 우리가 켜는 모양 그대로인지: http로 바깥 포트에, 경로 없이. */
function isOurs(handler: unknown, publicPorts: readonly number[]): boolean {
  const proxy = obj(handler).Proxy;
  return typeof proxy === "string" && /^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(proxy) && publicPorts.includes(loopbackPort(proxy)!);
}

const portOf = (hostPort: string) => Number(hostPort.slice(hostPort.lastIndexOf(":") + 1));

/** `tailscale funnel status --json`(serve와 함께 쓰는 설정 전체)에서 443이 어떻게 쓰이는지. */
export function funnelUse(config: unknown, t: FunnelTarget): FunnelUse {
  const c = obj(config);
  // 창에서 돌고 있는 tailscale serve/funnel(--bg 없이)은 저장된 설정보다 먼저 받는다.
  for (const fg of Object.values(obj(c.Foreground))) if (obj(obj(fg).TCP)[HTTPS_PORT] !== undefined) return "conflict";
  const tcp = obj(c.TCP)[HTTPS_PORT];
  if (tcp !== undefined && obj(tcp).HTTPS !== true) return "conflict";
  const key = `${t.host}:${HTTPS_PORT}`;
  // 이미 우리 것이 열려 있으면, 그 뒤에 누가 다른 경로를 더했더라도 쓰던 PC를 끊지 않는다.
  if (tcp !== undefined && hasOurs(config, t.host, [t.publicPort]) && obj(c.AllowFunnel)[key] === true) return "on";
  // 아직 아니면, 443에 남의 것이 하나라도 있을 때는 켜지 않는다. 켜면 그 경로까지 인터넷에 열린다.
  for (const [hostPort, web] of Object.entries(obj(c.Web))) {
    if (portOf(hostPort) !== HTTPS_PORT) continue;
    // 이름이 바뀌기 전의 우리 설정은 남아 있어도 그 이름으로는 아무도 들어오지 못하니 두고 지나간다.
    for (const [mount, h] of Object.entries(obj(obj(web).Handlers))) {
      if (mount !== "/" || !isOurs(h, [t.publicPort])) return "conflict";
    }
  }
  return "off";
}

/** 지금 이름의 443 "/"가 우리 것인지(다른 경로가 함께 있어도 된다). 끌 때 본다. */
function hasOurs(config: unknown, host: string, publicPorts: readonly number[]): boolean {
  return isOurs(obj(obj(obj(obj(config).Web)[`${host}:${HTTPS_PORT}`]).Handlers)["/"], publicPorts);
}

/** 443이 인터넷에 열려 있는지. 누구의 설정이든 본다. */
export function funnelOpen(config: unknown): boolean {
  const c = obj(config);
  return Object.entries(obj(c.AllowFunnel)).some(([hostPort, on]) => on === true && portOf(hostPort) === HTTPS_PORT) || Object.values(obj(c.Foreground)).some(funnelOpen);
}

/** Tailscale의 serve나 Funnel 설정 가운데 하나라도 메인 PC 전용 포트로 넘기는지. 어느 포트, 어느 이름으로 받든 모두 본다. */
export function exposesLocalPort(config: unknown, localPort: number): boolean {
  const c = obj(config);
  const tcp = Object.values(obj(c.TCP)).some((h) => loopbackPort(obj(h).TCPForward) === localPort);
  const web = Object.values(obj(c.Web)).some((w) => Object.values(obj(obj(w).Handlers)).some((h) => loopbackPort(obj(h).Proxy) === localPort));
  return tcp || web || [...Object.values(obj(c.Foreground)), ...Object.values(obj(c.Services))].some((x) => exposesLocalPort(x, localPort));
}

// ── 명령 ─────────────────────────────────────────────

/** 설정만 바꾸는 명령이 끝나기를 기다리는 시간. */
const COMMAND_MS = 30_000;
/** 허용 링크는 바로 나온다. 나온 뒤에는 사람이 허용할 때까지 끝나지 않으므로 이만큼만 기다리고 끈다. */
const CONSENT_MS = 15_000;

const firstLine = (s: string) => s.trim().split(/\r?\n/)[0]!.slice(0, 200);

/** 읽은 JSON이나, 못 읽은 까닭. */
async function readJson(exec: TailscaleExec, args: string[]): Promise<{ value: unknown } | { problem: string }> {
  const r = await exec(args, 10_000);
  if (r.code === 127) return { problem: r.stderr };
  // 읽다 만 것을 빈 설정으로 잘못 알지 않게, 명령이 성공했을 때만 쓴다.
  if (r.code !== 0) return { problem: `tailscale ${args[0]} 실패: ${firstLine(r.stderr) || `코드 ${r.code}`}` };
  try {
    return { value: JSON.parse(r.stdout) };
  } catch {
    return { problem: `tailscale ${args[0]} 결과를 읽지 못했어요.` };
  }
}

export async function readFunnelNode(exec: TailscaleExec): Promise<{ node: FunnelNode } | { problem: string }> {
  const r = await readJson(exec, ["status", "--json", "--peers=false"]);
  return "problem" in r ? r : { node: parseFunnelNode(r.value) };
}

/** serve와 Funnel의 설정. 아무것도 없으면 null이거나 {}. */
export function readFunnelConfig(exec: TailscaleExec): Promise<{ value: unknown } | { problem: string }> {
  return readJson(exec, ["funnel", "status", "--json"]);
}

const turnOnArgs = (publicPort: number) => ["funnel", "--bg", `--https=${HTTPS_PORT}`, `http://127.0.0.1:${publicPort}`];

/** 켠다. 됐는지는 설정을 다시 읽어 봐야 안다(허용이 필요하면 0으로 끝나면서 아무것도 안 하기도 한다). 실패하면 까닭. */
export async function turnFunnelOn(exec: TailscaleExec, publicPort: number): Promise<string | null> {
  const r = await exec(turnOnArgs(publicPort), COMMAND_MS);
  return r.code === 0 ? null : firstLine(r.stderr) || `코드 ${r.code}`;
}

/** 우리가 켠 것(publicPorts 가운데 하나로 넘기는 것)이 있으면 끈다. "/"만 꺼서 다른 경로는 건드리지 않는다. */
export async function turnOurFunnelOff(exec: TailscaleExec, publicPorts: readonly number[]): Promise<"off" | "none" | { problem: string }> {
  const n = await readFunnelNode(exec);
  if ("problem" in n) return n;
  const { host } = n.node;
  if (!host) return "none";
  const before = await readFunnelConfig(exec);
  if ("problem" in before) return before;
  if (!hasOurs(before.value, host, publicPorts)) return "none";
  const r = await exec(["funnel", `--https=${HTTPS_PORT}`, "--set-path=/", "off"], COMMAND_MS);
  const after = await readFunnelConfig(exec);
  if (!("problem" in after) && !hasOurs(after.value, host, publicPorts)) return "off";
  return { problem: `Funnel을 끄지 못했어요(${firstLine(r.stderr) || `코드 ${r.code}`}).` };
}

/** 관리 콘솔에서 Funnel을 허용하는 링크. tailscale이 내는 링크만 쓰고 만들어 내지 않는다. 이미 허용했거나 링크를 못 얻으면 null. */
export async function funnelConsentUrl(exec: TailscaleExec, publicPort: number): Promise<string | null> {
  const n = await readFunnelNode(exec);
  if ("problem" in n || !n.node.signedIn || n.node.allowed) return null;
  const r = await exec(turnOnArgs(publicPort), CONSENT_MS);
  return /https:\/\/login\.tailscale\.com\/[A-Za-z0-9/_?=&%.-]+/.exec(`${r.stdout}\n${r.stderr}`)?.[0] ?? null;
}

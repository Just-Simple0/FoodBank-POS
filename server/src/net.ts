import net from "node:net";

/** '::ffff:100.64.0.1' 같은 IPv4-mapped 주소를 IPv4로 바꾼다. */
export function normalizeIp(raw: string | undefined | null): string {
  let ip = (raw ?? "").trim();
  if (ip.startsWith("[") && ip.endsWith("]")) ip = ip.slice(1, -1);
  const zone = ip.indexOf("%");
  if (zone >= 0) ip = ip.slice(0, zone);
  if (ip.toLowerCase().startsWith("::ffff:") && net.isIPv4(ip.slice(7))) ip = ip.slice(7);
  return ip;
}

export function isLoopback(raw: string): boolean {
  const ip = normalizeIp(raw);
  if (ip === "localhost") return true;
  if (net.isIPv4(ip)) return ip.startsWith("127.");
  return ip === "::1";
}

/** Tailscale이 기기에 주는 주소: IPv4 100.64.0.0/10, IPv6 fd7a:115c:a1e0::/48. */
export function isTailnetIp(raw: string): boolean {
  const ip = normalizeIp(raw);
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 100 && b !== undefined && b >= 64 && b <= 127;
  }
  if (net.isIPv6(ip)) {
    return expandIpv6(ip).startsWith("fd7a:115c:a1e0:");
  }
  return false;
}

function expandIpv6(ip: string): string {
  const [head = "", tail = ""] = ip.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = ip.includes("::") ? (tail ? tail.split(":") : []) : [];
  const fill = ip.includes("::") ? new Array(8 - h.length - t.length).fill("0") : [];
  return [...h, ...fill, ...t].map((g) => g.padStart(4, "0")).join(":");
}

/** Host 헤더에서 이름만(포트와 IPv6 대괄호를 뺌). 모양이 이상하면 빈 글자. */
function hostName(rawHost: string): string {
  const m = /^(\[[0-9a-f:.]+\]|[^:\[\]\s/@?#]+)(?::\d{1,5})?$/i.exec(rawHost.trim());
  return m ? m[1]!.toLowerCase().replace(/^\[|\]$/g, "") : "";
}

/**
 * 메인 PC 안에서 연 주소인지(localhost, 127.0.0.1, [::1]과 포트).
 * DNS 리바인딩(남의 도메인을 127.0.0.1로 돌려 브라우저로 부르는 공격)을 막는다.
 */
export function isLocalHost(rawHost: string | undefined): boolean {
  const host = hostName(rawHost ?? "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

/** 127.0.0.1 말고 이 PC의 다른 이름(localhost, [::1])으로 열었으면 그 포트(":3000", 없으면 빈 글자), 아니면 null. */
export function elsewhereOnThisPc(rawHost: string | undefined): string | null {
  if (!isLocalHost(rawHost) || hostName(rawHost!) === "127.0.0.1") return null;
  return /:\d{1,5}$/.exec(rawHost!.trim().replace(/^\[.*\]/, ""))?.[0] ?? "";
}

/** 정한 앱 주소의 이름과 포트가 그대로인지. 기본 포트는 적어도 되고 빼도 된다. */
export function isPublicHost(rawHost: string | undefined, origin: string): boolean {
  if (!rawHost || !hostName(rawHost)) return false;
  const u = new URL(origin);
  const port = u.port || (u.protocol === "https:" ? "443" : "80");
  const got = rawHost.trim().toLowerCase();
  return got === `${u.hostname}:${port}` || (!u.port && got === u.hostname);
}

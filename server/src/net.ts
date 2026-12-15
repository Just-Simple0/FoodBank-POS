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

/**
 * X-Forwarded-For에서 프록시(Serve)가 마지막에 붙인 주소를 꺼낸다.
 * 앞쪽 항목은 클라이언트가 마음대로 넣을 수 있으므로 믿지 않는다.
 */
export function lastForwardedFor(header: string | string[] | undefined): string | null {
  if (header === undefined) return null;
  const joined = Array.isArray(header) ? header.join(",") : header;
  const parts = joined
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const last = parts.at(-1);
  return last ? normalizeIp(last) : null;
}

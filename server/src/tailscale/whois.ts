import { execFile } from "node:child_process";
import { childEnv } from "../ops/system.js";

/** `tailscale whois --json <ip>`에서 앱이 쓰는 부분. */
export interface WhoIsResult {
  /** 노드 StableID. 기기를 가리키는 값으로 저장한다. */
  nodeId: string;
  /** 기기 이름(tailnet 도메인을 뺀 첫 부분). */
  nodeName: string;
  os: string;
  tags: string[];
  /** Tailscale 로그인 계정(Serve의 Tailscale-User-Login과 같은 값). */
  login: string;
  displayName: string;
}

export interface WhoIs {
  /** 모르는 주소면 null. 조회 자체가 실패하면 예외. */
  lookup(ip: string): Promise<WhoIsResult | null>;
}

export class WhoIsUnavailableError extends Error {}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** whois JSON을 앱이 쓰는 모양으로 바꾼다. 필요한 값이 없으면 null. */
export function parseWhoIs(raw: unknown): WhoIsResult | null {
  if (!raw || typeof raw !== "object") return null;
  const node = (raw as Record<string, unknown>).Node as Record<string, unknown> | undefined;
  const profile = (raw as Record<string, unknown>).UserProfile as Record<string, unknown> | undefined;
  if (!node || !profile) return null;

  const nodeId = str(node.StableID);
  const login = str(profile.LoginName);
  if (!nodeId || !login) return null;

  const hostinfo = (node.Hostinfo ?? {}) as Record<string, unknown>;
  const fqdn = str(node.ComputedName) || str(node.Name);
  const nodeName = fqdn.split(".")[0] || str(hostinfo.Hostname);
  const tags = Array.isArray(node.Tags) ? node.Tags.filter((t): t is string => typeof t === "string") : [];

  return {
    nodeId,
    nodeName,
    os: str(hostinfo.OS),
    tags,
    login,
    displayName: str(profile.DisplayName),
  };
}

interface CacheEntry {
  at: number;
  value: WhoIsResult | null;
}

/** whois가 '그런 주소 없음'으로 끝났는지. */
export function isNoMatch(stderr: string): boolean {
  return /no match|404 not found|peer not found/i.test(stderr);
}

/**
 * tailscale CLI로 조회하는 WhoIs. 같은 주소는 ttlMs 동안 다시 묻지 않는다.
 * Windows에서는 tailscale.exe가 LocalAPI(named pipe)를 대신 불러 준다.
 */
export function cliWhoIs(bin: string, opts: { ttlMs?: number; timeoutMs?: number } = {}): WhoIs {
  const ttlMs = opts.ttlMs ?? 30_000;
  const timeoutMs = opts.timeoutMs ?? 5_000;
  const cache = new Map<string, CacheEntry>();
  const inflight = new Map<string, Promise<WhoIsResult | null>>();

  function run(ip: string): Promise<WhoIsResult | null> {
    return new Promise((resolve, reject) => {
      execFile(bin, ["whois", "--json", ip], { timeout: timeoutMs, windowsHide: true, env: childEnv(process.env) }, (err, stdout, stderr) => {
        if (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "ENOENT") {
            reject(new WhoIsUnavailableError(`tailscale 실행 파일을 찾지 못했어요(${bin}). TAILSCALE_BIN을 확인하세요.`));
            return;
          }
          // tailnet에 없는 주소면 LocalAPI가 404 "no match for IP:port"를 돌려주고 whois가 0이 아닌 코드로 끝난다.
          // 그 밖의 실패(tailscaled가 꺼짐 등)는 '모르는 기기'가 아니라 서버 쪽 문제로 알린다.
          if (isNoMatch(String(stderr))) {
            resolve(null);
            return;
          }
          reject(new WhoIsUnavailableError(`tailscale whois 실패: ${String(stderr).trim() || err.message}`));
          return;
        }
        try {
          resolve(parseWhoIs(JSON.parse(stdout)));
        } catch {
          reject(new WhoIsUnavailableError("tailscale whois 결과를 읽지 못했어요."));
        }
      });
    });
  }

  return {
    async lookup(ip) {
      const hit = cache.get(ip);
      if (hit && Date.now() - hit.at < ttlMs) return hit.value;
      const pending = inflight.get(ip);
      if (pending) return pending;
      const p = run(ip)
        .then((value) => {
          // 모르는 주소는 새로 붙은 기기일 수 있으니 5초만 기억한다.
          cache.set(ip, { at: value ? Date.now() : Date.now() - ttlMs + 5_000, value });
          if (cache.size > 1000) cache.clear();
          return value;
        })
        .finally(() => inflight.delete(ip));
      inflight.set(ip, p);
      return p;
    },
  };
}

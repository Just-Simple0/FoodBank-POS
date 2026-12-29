import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { childEnv } from "../ops/system.js";
import { isTailnetIp } from "../net.js";

/** 이 PC가 tailnet에서 쓰는 주소와 이름(`tailscale status --json`의 Self). */
export interface TailnetSelf {
  /** IPv4 tailnet 주소(100.64.0.0/10). */
  ip: string;
  /** MagicDNS 전체 이름(끝 점 없이). 예: main-pc.example.ts.net */
  dnsName: string;
}

/** tailscale CLI를 부른 결과. 테스트에서 바꿔 끼운다. */
export type TailscaleExec = (args: string[], timeoutMs: number) => Promise<{ code: number; stdout: string; stderr: string }>;

/** Tailscale을 까는 자리(%ProgramFiles%\\Tailscale)의 tailscale.exe. 없으면 null. */
export function findTailscaleExe(env: NodeJS.ProcessEnv = process.env, exists: (file: string) => boolean = fs.existsSync): string | null {
  for (const base of [env.ProgramFiles, env.ProgramW6432]) {
    if (!base) continue;
    const file = path.win32.join(base, "Tailscale", "tailscale.exe");
    if (exists(file)) return file;
  }
  return null;
}

/**
 * 쓸 tailscale 실행 파일. TAILSCALE_BIN이 먼저다.
 * Windows에서는 PATH보다 설치 자리를 먼저 본다: 방금 깐 Tailscale은 PC를 다시 시작하기 전까지 서비스의 PATH에 없을 수 있다.
 */
export function defaultTailscaleBin(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (file: string) => boolean = fs.existsSync,
): string {
  return env.TAILSCALE_BIN?.trim() || (platform === "win32" ? findTailscaleExe(env, exists) : null) || "tailscale";
}

/** signal: 그만두면 띄운 tailscale도 끈다(로그인을 기다리는 up 등). */
export function cliExec(bin: string, signal?: AbortSignal): TailscaleExec {
  return (args, timeoutMs) =>
    new Promise((resolve) => {
      execFile(bin, args, { timeout: timeoutMs, windowsHide: true, env: childEnv(process.env), signal }, (err, stdout, stderr) => {
        const code = err ? (typeof (err as NodeJS.ErrnoException).code === "number" ? Number((err as NodeJS.ErrnoException).code) : 1) : 0;
        const missing = (err as NodeJS.ErrnoException | null)?.code === "ENOENT";
        resolve({ code: missing ? 127 : code, stdout: String(stdout), stderr: missing ? `tailscale 실행 파일을 찾지 못했어요(${bin}).` : String(stderr) });
      });
    });
}

/** status JSON에서 Self의 IPv4 주소와 DNS 이름을 꺼낸다. 로그인 전이거나 값이 없으면 null. */
export function parseSelf(raw: unknown): TailnetSelf | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.BackendState === "string" && r.BackendState !== "Running") return null;
  const self = r.Self as Record<string, unknown> | undefined;
  if (!self) return null;
  const ips = Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs.filter((v): v is string => typeof v === "string") : [];
  const ip = ips.find((v) => !v.includes(":") && isTailnetIp(v));
  const dnsName = typeof self.DNSName === "string" ? self.DNSName.trim().replace(/\.$/, "").toLowerCase() : "";
  // 인증서는 *.ts.net 이름에만 나온다. MagicDNS가 꺼져 있으면 이름이 비어 있다.
  if (!ip || !/^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(dnsName)) return null;
  return { ip, dnsName };
}

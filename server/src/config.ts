import path from "node:path";
import { parse as parseConnectionString } from "pg-connection-string";
import { isLoopback, isTailnetIp } from "./net.js";

export type IdentityMode = "serve" | "direct";

export interface Config {
  databaseUrl: string;
  /** API가 듣는 주소. serve 방식은 127.0.0.1, direct 방식은 서버 PC의 tailnet IP. */
  host: string;
  port: number;
  identityMode: IdentityMode;
  /** tailscale CLI 경로. Windows 기본 설치는 PATH에 tailscale.exe가 들어간다. */
  tailscaleBin: string;
  maxDevicesPerUser: number;
  /** Host 검사에서 추가로 허용할 이름. 예: 서버 PC의 MagicDNS 전체 이름. */
  publicHosts: string[];
  /** 화면 빌드 폴더. 비우면 설치 폴더의 web/dist. */
  webDir?: string;
  /** 백업 내보내기에 쓸 pg_dump 경로. */
  pgDumpBin: string;
}

export class ConfigError extends Error {}

/**
 * DATABASE_URL이 이 PC의 PostgreSQL을 가리키는지 확인.
 * pg가 쓰는 것과 같은 해석기로 읽는다(쿼리의 ?host=가 주소의 호스트보다 우선하는 것까지 같게).
 * 호스트를 비우면 pg가 PGHOST 환경 변수를 따르므로 받지 않는다.
 */
export function isLocalDatabaseUrl(url: string): boolean {
  let parsed: ReturnType<typeof parseConnectionString>;
  try {
    parsed = parseConnectionString(url);
  } catch {
    return false;
  }
  const extra = parsed as Record<string, unknown>;
  if (extra.hostaddr !== undefined) return false;
  const host = (parsed.host ?? "").trim().toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]" || host.startsWith("/");
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL ?? "";
  if (!databaseUrl) throw new ConfigError("DATABASE_URL을 정하세요. 예: postgres://pos:암호@127.0.0.1:5432/pos");
  if (!isLocalDatabaseUrl(databaseUrl)) {
    throw new ConfigError("DATABASE_URL은 이 PC의 PostgreSQL(127.0.0.1)만 가리킬 수 있어요.");
  }

  const modeRaw = (env.IDENTITY_MODE ?? "serve").trim();
  if (modeRaw !== "serve" && modeRaw !== "direct") {
    throw new ConfigError("IDENTITY_MODE는 serve 또는 direct만 쓸 수 있어요.");
  }
  const identityMode: IdentityMode = modeRaw;

  const host = (env.HOST ?? "127.0.0.1").trim();
  if (identityMode === "serve" && !isLoopback(host)) {
    // Serve 신원 헤더는 Serve를 거쳐 온 요청에만 믿을 수 있으므로 밖으로 열면 안 된다.
    throw new ConfigError("IDENTITY_MODE=serve에서는 HOST를 127.0.0.1로 두세요.");
  }
  if (identityMode === "direct" && !isTailnetIp(host)) {
    throw new ConfigError("IDENTITY_MODE=direct에서는 HOST를 서버 PC의 tailnet IP(100.x.y.z)로 두세요.");
  }

  const port = Number(env.PORT ?? "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError("PORT가 올바르지 않아요.");

  const maxDevicesPerUser = Number(env.MAX_DEVICES_PER_USER ?? "3");
  if (!Number.isInteger(maxDevicesPerUser) || maxDevicesPerUser < 1) {
    throw new ConfigError("MAX_DEVICES_PER_USER가 올바르지 않아요.");
  }

  return {
    databaseUrl,
    host,
    port,
    identityMode,
    tailscaleBin: (env.TAILSCALE_BIN ?? "tailscale").trim() || "tailscale",
    pgDumpBin: (env.PG_DUMP_BIN ?? "pg_dump").trim() || "pg_dump",
    maxDevicesPerUser,
    webDir: env.WEB_DIR?.trim() ? path.resolve(env.WEB_DIR.trim()) : undefined,
    publicHosts: (env.PUBLIC_HOST ?? "")
      .split(",")
      .map((h) => h.trim())
      .filter(Boolean),
  };
}

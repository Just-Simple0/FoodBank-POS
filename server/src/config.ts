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
}

export class ConfigError extends Error {}

/** DATABASE_URL이 이 PC(localhost/소켓)를 가리키는지 확인. */
export function isLocalDatabaseUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const host = decodeURIComponent(u.hostname || u.searchParams.get("host") || "");
  return (
    host === "" ||
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]" ||
    host.startsWith("/")
  );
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
    maxDevicesPerUser,
  };
}

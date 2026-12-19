import path from "node:path";
import { parse as parseConnectionString } from "pg-connection-string";
import { MIN_PASSWORD } from "./backup.js";
import { isLoopback, isTailnetIp } from "./net.js";

export type IdentityMode = "serve" | "direct";

export interface Config {
  databaseUrl: string;
  /**
   * API가 듣는 주소. 보통 127.0.0.1(serve 방식은 Serve가, direct 방식은 상태 확인과 운영 도구가 이 주소로 부른다).
   * 예전 direct 설정(HOST가 tailnet IP)만 그 주소에서 HTTP로 듣는다(directHttp).
   */
  host: string;
  port: number;
  /** direct 방식에서 메인 PC의 tailnet 주소에 여는 HTTPS 포트. */
  httpsPort: number;
  /**
   * 예전 direct 설정: HOST가 tailnet IP라 앱이 그 주소에서 HTTP로 바로 듣는다(HTTPS는 열지 않음).
   * 업데이트해도 전처럼 돌게 받아 두고, 시작할 때 HTTPS로 바꾸는 방법을 알린다(docs/install.md).
   */
  directHttp: boolean;
  identityMode: IdentityMode;
  /** tailscale CLI 경로. Windows 기본 설치는 PATH에 tailscale.exe가 들어간다. */
  tailscaleBin: string;
  maxDevicesPerUser: number;
  /** Host 검사에서 추가로 허용할 이름. 예: 메인 PC의 MagicDNS 전체 이름. */
  publicHosts: string[];
  /** 화면 빌드 폴더. 비우면 설치 폴더의 web/dist. */
  webDir?: string;
  /** 백업 내보내기에 쓸 pg_dump 경로. */
  pgDumpBin: string;
  /** 매일 밤 자동 백업. BACKUP_DIR을 비우면 꺼진다. */
  backup: BackupConfig | null;
  /** 하루 한 번 새 버전 확인(관리직 화면 안내). UPDATE_CHECK=off면 끈다(화면의 "지금 확인"은 그대로). */
  updateCheck: boolean;
}

export interface BackupConfig {
  /** 백업 폴더(보통 외장 디스크). 절대 경로. */
  dir: string;
  /** 자동 백업 파일 암호. `pos setup`이 만들어 설정 파일에 넣는다. */
  password: string;
  /** 하루 중 몇 분(한국 시간). */
  at: number;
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
  // serve: Serve 신원 헤더는 Serve를 거쳐 온 요청에만 믿을 수 있다.
  // direct: tailnet 쪽은 앱이 HTTPS로 따로 연다(HTTPS_PORT). 이 주소는 상태 확인용이라 밖에 열 이유가 없다.
  // 다만 예전 direct 설정(HOST가 tailnet IP)은 업데이트 뒤에도 전처럼 그 주소에서 HTTP로 돌게 둔다.
  const directHttp = identityMode === "direct" && isTailnetIp(host);
  if (!isLoopback(host) && !directHttp) {
    throw new ConfigError("HOST는 127.0.0.1로 두세요. direct 방식은 메인 PC의 tailnet 주소에 HTTPS(HTTPS_PORT)를 따로 열어요.");
  }

  const port = Number(env.PORT ?? "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError("PORT가 올바르지 않아요.");
  const httpsPort = Number(env.HTTPS_PORT ?? "443");
  if (!Number.isInteger(httpsPort) || httpsPort < 1 || httpsPort > 65535) throw new ConfigError("HTTPS_PORT가 올바르지 않아요.");

  const maxDevicesPerUser = Number(env.MAX_DEVICES_PER_USER ?? "3");
  if (!Number.isInteger(maxDevicesPerUser) || maxDevicesPerUser < 1) {
    throw new ConfigError("MAX_DEVICES_PER_USER가 올바르지 않아요.");
  }

  const updateRaw = (env.UPDATE_CHECK ?? "on").trim().toLowerCase();
  if (updateRaw !== "on" && updateRaw !== "off") throw new ConfigError("UPDATE_CHECK는 on 또는 off만 쓸 수 있어요.");

  return {
    backup: loadBackupConfig(env),
    updateCheck: updateRaw === "on",
    databaseUrl,
    host,
    port,
    httpsPort,
    directHttp,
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

/** 'HH:MM'(한국 시간)을 하루 중 분으로. 틀린 값이면 null. */
export function parseBackupAt(value: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function loadBackupConfig(env: NodeJS.ProcessEnv): BackupConfig | null {
  const dir = (env.BACKUP_DIR ?? "").trim();
  if (!dir) return null;
  // 상대 경로는 서비스가 어디서 도느냐에 따라 달라지므로 받지 않는다.
  if (!path.isAbsolute(dir) || (process.platform === "win32" && !path.win32.isAbsolute(dir))) {
    throw new ConfigError("BACKUP_DIR은 전체 경로로 적으세요. 예: E:\\FoodBankPOS-backup");
  }
  const password = env.BACKUP_PASSWORD ?? "";
  if (password.length < MIN_PASSWORD) throw new ConfigError(`BACKUP_PASSWORD는 ${MIN_PASSWORD}자 이상이어야 해요(BACKUP_DIR을 정했을 때).`);
  const at = parseBackupAt(env.BACKUP_AT ?? "02:00");
  if (at === null) throw new ConfigError("BACKUP_AT은 한국 시간 HH:MM으로 적으세요. 예: 02:00");
  return { dir: path.resolve(dir), password, at };
}

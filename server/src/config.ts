import path from "node:path";
import { parse as parseConnectionString } from "pg-connection-string";
import { MIN_PASSWORD } from "./backup.js";
import { isLoopback } from "./net.js";
import { defaultTailscaleBin } from "./tailscale/self.js";

export interface Config {
  databaseUrl: string;
  /** 상태 확인용 HTTP 주소(127.0.0.1). 상태 확인과 운영 도구(pos service·update)만 이 주소로 부른다. */
  host: string;
  port: number;
  /** 메인 PC의 tailnet 주소에 여는 HTTPS 포트. 직원 기기와 메인 PC의 브라우저는 모두 이쪽으로 들어온다. */
  httpsPort: number;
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
  /** 하루 한 번 새 버전 확인(책임자 화면 안내). UPDATE_CHECK=off면 끈다(화면의 "지금 확인"은 그대로). */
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

/** 옮기는 방법을 적은 곳(docs/install.md의 절 이름). */
const MOVE_GUIDE = 'docs/install.md의 "예전 설정에서 옮기기"';

/**
 * 듣는 방식 설정이 지금 앱과 맞지 않으면 무엇을 고칠지 알려 주는 안내, 맞으면 null.
 * 앱은 메인 PC의 tailnet 주소에 HTTPS를 직접 열고(HTTPS_PORT), HOST(127.0.0.1)에는 상태 확인만 연다.
 * 예전 설치의 설정 파일에 남은 serve 방식(tailscale serve가 신원 헤더를 넘김)과 예전 direct 설정(HOST에 tailnet IP, HTTP)은 받지 않는다.
 * pos service install도 등록하기 전에 이것으로 설정 파일을 본다.
 */
export function listenProblem(env: NodeJS.ProcessEnv): string | null {
  const mode = env.IDENTITY_MODE?.trim();
  if (mode === "serve") {
    return [
      "예전 serve 방식 설정(IDENTITY_MODE=serve)이 남아 있어요. 이제는 tailscale serve를 쓰지 않고, 앱이 메인 PC의 Tailscale 주소에 HTTPS를 직접 열어요.",
      "관리자 권한 PowerShell에서 차례로 하세요:",
      "  1. 설정 파일(C:\\ProgramData\\FoodBankPOS\\pos.env)을 관리자 권한 메모장으로 열어 IDENTITY_MODE 줄을 지우고 저장",
      "  2. tailscale serve status로 확인한 뒤 tailscale serve --https=443 --set-path=/ off   (POS가 쓰던 경로만 끔. serve reset이나 --set-path 없는 off는 다른 서비스까지 끊어요. 443에 다른 경로가 남으면 pos.env에 HTTPS_PORT=8443처럼 다른 포트를 적으세요)",
      "  3. pos service install     (방화벽 규칙을 만들고 서비스 설정을 새로 씀)",
      "  4. Restart-Service FoodBankPOS",
      `자세한 순서는 ${MOVE_GUIDE}에 있어요.`,
    ].join("\n");
  }
  // 새 설치는 이 줄을 쓰지 않는다. #14부터 pos setup이 쓰던 direct 값만 그대로 받는다.
  if (mode && mode !== "direct") return "IDENTITY_MODE 값이 올바르지 않아요. 이 줄은 지우세요(앱은 Tailscale 주소에 HTTPS로만 열어요).";
  const host = (env.HOST ?? "127.0.0.1").trim();
  if (!isLoopback(host)) {
    return `HOST는 127.0.0.1로 두세요. 앱은 메인 PC의 Tailscale 주소에 HTTPS(HTTPS_PORT)를 따로 열어요. 예전 direct 설정(HOST에 Tailscale 주소)이면 ${MOVE_GUIDE}를 따라 하세요.`;
  }
  return null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL ?? "";
  if (!databaseUrl) throw new ConfigError("DATABASE_URL을 정하세요. 예: postgres://pos:암호@127.0.0.1:5432/pos");
  if (!isLocalDatabaseUrl(databaseUrl)) {
    throw new ConfigError("DATABASE_URL은 이 PC의 PostgreSQL(127.0.0.1)만 가리킬 수 있어요.");
  }

  const listen = listenProblem(env);
  if (listen) throw new ConfigError(listen);
  const host = (env.HOST ?? "127.0.0.1").trim();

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
    tailscaleBin: defaultTailscaleBin(env),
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

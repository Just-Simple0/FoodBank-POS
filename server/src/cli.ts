#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { audit } from "./access.js";
import { createApp } from "./app.js";
import { ConfigError, loadConfig } from "./config.js";
import { createPool, withTx } from "./db.js";
import { migrate, pendingMigrations } from "./migrate.js";
import { cliWhoIs } from "./tailscale/whois.js";

const HELP = `pos <명령>

  start                         API 서버 시작(마이그레이션이 남아 있으면 시작하지 않음)
  migrate                       DB 구조 변경 적용
  create-manager --login <계정> [--name <이름>]
                                첫 관리직 계정 만들기(서버 PC에서). 이미 있으면 관리직·사용으로 바꿈
  whois <tailnet IP>            tailscale whois 결과에서 앱이 쓰는 값 보기
  help                          이 안내

설정은 환경 변수로 받습니다(.env.example 참고).
예정: service install|uninstall|status, backup, update (docs/design.md 6장)`;

async function main(argv: string[]): Promise<number> {
  const [cmd = "help", ...rest] = argv;
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    console.log(HELP);
    return 0;
  }

  // 설정 파일: POS_ENV_FILE, 없으면 현재 폴더의 .env. 이미 정해진 환경 변수가 우선한다.
  const envFile = process.env.POS_ENV_FILE ?? path.resolve(".env");
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
  const config = loadConfig();

  if (cmd === "whois") {
    const ip = rest[0];
    if (!ip) {
      console.error("사용법: pos whois <tailnet IP>");
      return 2;
    }
    const r = await cliWhoIs(config.tailscaleBin).lookup(ip);
    console.log(r ? JSON.stringify(r, null, 2) : "tailnet에서 찾지 못했어요.");
    return r ? 0 : 1;
  }

  const pool = createPool(config.databaseUrl);
  try {
    if (cmd === "migrate") {
      const applied = await migrate(pool);
      console.log(applied.length ? `적용: ${applied.join(", ")}` : "적용할 변경이 없어요.");
      return 0;
    }

    if (cmd === "create-manager") {
      const { values } = parseArgs({ args: rest, options: { login: { type: "string" }, name: { type: "string" } } });
      const login = values.login?.trim();
      if (!login) {
        console.error("사용법: pos create-manager --login <Tailscale 로그인 계정> [--name <이름>]");
        return 2;
      }
      if ((await pendingMigrations(pool)).length) {
        console.error("먼저 pos migrate를 실행하세요.");
        return 1;
      }
      const id = await withTx(pool, async (c) => {
        const { rows } = await c.query<{ id: number }>(
          `INSERT INTO users(tailscale_login, display_name, role, status, approved_at)
           VALUES ($1, $2, 'manager', 'active', now())
           ON CONFLICT (tailscale_login) DO UPDATE
             SET role = 'manager', status = 'active',
                 display_name = COALESCE(NULLIF($2, ''), users.display_name),
                 approved_at = COALESCE(users.approved_at, now())
           RETURNING id`,
          [login, values.name?.trim() ?? ""],
        );
        const userId = rows[0]!.id;
        await audit(c, "manager_created_cli", null, { user_id: userId });
        return userId;
      });
      console.log(`관리직 계정 준비됨(id ${id}). 이 계정으로 접속하면 기기가 자동 등록돼요.`);
      return 0;
    }

    if (cmd === "start") {
      const pending = await pendingMigrations(pool);
      if (pending.length) {
        console.error(`적용 안 된 DB 변경이 있어요(${pending.map((m) => m.version).join(", ")}). pos migrate를 먼저 실행하세요.`);
        return 1;
      }
      const app = createApp({
        pool,
        whois: cliWhoIs(config.tailscaleBin),
        identityMode: config.identityMode,
        maxDevicesPerUser: config.maxDevicesPerUser,
      });
      const server = app.listen(config.port, config.host, () => {
        console.log(`POS API: http://${config.host}:${config.port} (신원 확인: ${config.identityMode})`);
      });
      await new Promise<void>((resolve) => {
        const stop = () => server.close(() => resolve());
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      });
      return 0;
    }

    console.error(`모르는 명령: ${cmd}\n\n${HELP}`);
    return 2;
  } finally {
    await pool.end();
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof ConfigError ? `설정 오류: ${err.message}` : err);
    process.exit(1);
  },
);

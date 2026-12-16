#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { audit } from "./access.js";
import { createApp } from "./app.js";
import { BackupDecryptError, createDecryptor, pgDumpSource } from "./backup.js";
import { ConfigError, loadConfig } from "./config.js";
import { createPool, withTx } from "./db.js";
import { normalizeLogin } from "./identity.js";
import { migrate, pendingMigrations } from "./migrate.js";
import { runRetentionChecks } from "./retention.js";
import { cliWhoIs, WhoIsUnavailableError } from "./tailscale/whois.js";
import { fileURLToPath } from "node:url";

/** server/dist(또는 src)에서 본 web/dist. */
const defaultWebDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist");

const HELP = `pos <명령>

  start                         API 서버 시작(마이그레이션이 남아 있으면 시작하지 않음)
  migrate                       DB 구조 변경 적용
  create-manager --login <계정> [--name <이름>]
                                첫 관리직 계정 만들기(서버 PC에서). 이미 있으면 관리직·사용으로 바꿈
  whois <tailnet IP>            tailscale whois 결과에서 앱이 쓰는 값 보기
  decrypt-backup <백업 파일> [<풀어 낼 파일>]
                                관리 화면에서 내려받은 백업(.posbak)을 암호로 풀어 pg_restore용 파일로 만들기
                                (암호는 물어봄. POS_BACKUP_PASSWORD로도 줄 수 있음)
  help                          이 안내

설정은 환경 변수로 받습니다(.env.example 참고).
예정: service install|uninstall|status, backup, update (docs/design.md 6장)`;

/** 정리 알림 확인 간격. 시작 1분 뒤 한 번, 그다음 6시간마다. 무엇도 지우지 않고 알림만 남긴다. */
const RETENTION_FIRST_MS = 60_000;
const RETENTION_EVERY_MS = 6 * 3600_000;

/** 화면에 보이지 않게 암호를 묻는다(터미널이 아니면 한 줄을 읽는다). */
async function askHidden(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString("utf8").split(/\r?\n/)[0] ?? "";
  }
  process.stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const done = (err?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stdout.write("\n");
      if (err) reject(err);
      else resolve(value);
    };
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n") return done();
        if (c === "\u0003") return done(new Error("취소했어요."));
        if (c === "\u007f" || c === "\b") value = value.slice(0, -1);
        else value += c;
      }
    };
    stdin.on("data", onData);
  });
}

/** 임시 파일을 최종 이름으로. 이미 있는 파일은 덮어쓰지 않는다(링크를 못 거는 곳에서는 확인 뒤 이름 바꾸기). */
function publish(tmp: string, out: string) {
  try {
    fs.linkSync(tmp, out);
    fs.rmSync(tmp, { force: true });
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EEXIST") throw err;
    if (code !== "EPERM" && code !== "ENOTSUP" && code !== "EXDEV" && code !== "EINVAL") throw err;
  }
  if (fs.existsSync(out)) throw Object.assign(new Error("exists"), { code: "EEXIST" });
  fs.renameSync(tmp, out);
}

async function decryptBackup(rest: string[]): Promise<number> {
  const [input, outArg] = rest;
  if (!input) {
    console.error("사용법: pos decrypt-backup <백업 파일> [<풀어 낼 파일>]");
    return 2;
  }
  if (!fs.existsSync(input)) {
    console.error(`백업 파일이 없어요: ${input}`);
    return 1;
  }
  const out = outArg ?? input.replace(/\.posbak$/i, "") + ".dump";
  if (fs.existsSync(out)) {
    console.error(`이미 있는 파일이라 덮어쓰지 않아요: ${out}`);
    return 1;
  }
  // 암호는 설정 파일이 아니라 이 명령을 부를 때만 받는다(main이 설정 파일을 읽기 전에 부른다).
  const password = process.env.POS_BACKUP_PASSWORD ?? (await askHidden("백업 암호: "));
  // 인증 태그를 확인하기 전 내용은 본인만 읽을 수 있는 임시 파일에 쓰고, 다 확인한 뒤에만 이름을 붙인다.
  const tmp = `${out}.${randomBytes(4).toString("hex")}.part`;
  const target = fs.createWriteStream(tmp, { flags: "wx", mode: 0o600 });
  let opened = false;
  target.once("open", () => (opened = true));
  try {
    await pipeline(fs.createReadStream(input), createDecryptor(password), target);
    publish(tmp, out);
  } catch (err) {
    // 확인되지 않은 내용이 남지 않게 지운다. 이 명령이 만든 임시 파일만.
    if (opened) fs.rmSync(tmp, { force: true });
    const code = (err as NodeJS.ErrnoException).code;
    if (err instanceof BackupDecryptError) console.error(err.message);
    else if (code === "EEXIST") console.error(`이미 있는 파일이라 덮어쓰지 않아요: ${out}`);
    else if (code === "ENOENT") console.error(`풀어 낼 폴더가 없어요: ${path.dirname(path.resolve(out))}`);
    else throw err;
    return 1;
  }
  console.log(`풀었어요: ${out}`);
  console.log("되살리기 전에 앱 서비스를 멈추고, 지금 DB도 따로 백업해 두세요. 예:");
  console.log(`  pg_restore --clean --if-exists --no-owner -d <DB 이름> "${out}"`);
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const [cmd = "help", ...rest] = argv;
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    console.log(HELP);
    return 0;
  }

  // 백업 풀기는 DB도 설정 파일도 없이 한다(서버 PC가 망가져 새로 설치한 뒤에도 쓰도록, 암호가 설정 파일에서 오지 않도록).
  if (cmd === "decrypt-backup") return decryptBackup(rest);

  // 설정 파일: POS_ENV_FILE, 없으면 현재 폴더의 .env. 이미 정해진 환경 변수가 우선한다.
  const envFile = process.env.POS_ENV_FILE ?? path.resolve(".env");
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

  // whois는 DB 없이 Tailscale만 확인한다(처음 설치할 때 .env 없이도 쓰도록).
  if (cmd === "whois") {
    const ip = rest[0];
    if (!ip) {
      console.error("사용법: pos whois <tailnet IP>");
      return 2;
    }
    const bin = (process.env.TAILSCALE_BIN ?? "tailscale").trim() || "tailscale";
    const r = await cliWhoIs(bin).lookup(ip);
    console.log(r ? JSON.stringify(r, null, 2) : "tailnet에서 찾지 못했어요.");
    return r ? 0 : 1;
  }

  const config = loadConfig();

  const pool = createPool(config.databaseUrl);
  try {
    if (cmd === "migrate") {
      const applied = await migrate(pool);
      console.log(applied.length ? `적용: ${applied.join(", ")}` : "적용할 변경이 없어요.");
      return 0;
    }

    if (cmd === "create-manager") {
      const { values } = parseArgs({ args: rest, options: { login: { type: "string" }, name: { type: "string" } } });
      const login = values.login ? normalizeLogin(values.login) : "";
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
        publicHosts: config.publicHosts,
        webDir: config.webDir ?? defaultWebDir,
        dump: pgDumpSource(config.databaseUrl, config.pgDumpBin),
      });
      // 포트가 이미 쓰이는 등 시작에 실패하면 성공 메시지 없이 오류로 끝낸다(서비스 관리자가 알아채도록).
      const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
        const s = app.listen(config.port, config.host, (err?: Error) => (err ? reject(err) : resolve(s)));
      }).catch((err: NodeJS.ErrnoException) => {
        console.error(`API를 시작하지 못했어요(${config.host}:${config.port}): ${err.code ?? err.message}`);
        return null;
      });
      if (!server) return 1;
      console.log(`POS API: http://${config.host}:${config.port} (신원 확인: ${config.identityMode})`);
      // 지울 때가 된 기록·고객, 오래 안 쓴 기기를 알림으로만 알린다(설계 4장).
      const check = () => runRetentionChecks(pool, new Date()).catch((e: Error) => console.error("정리 알림 확인 실패:", e.message));
      const first = setTimeout(check, RETENTION_FIRST_MS);
      const every = setInterval(check, RETENTION_EVERY_MS);
      await new Promise<void>((resolve) => {
        const stop = () => {
          clearTimeout(first);
          clearInterval(every);
          server.close(() => resolve());
        };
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
    if (err instanceof ConfigError) console.error(`설정 오류: ${err.message}`);
    else if (err instanceof WhoIsUnavailableError) console.error(err.message);
    else console.error(err);
    process.exit(1);
  },
);

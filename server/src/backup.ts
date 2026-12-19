import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCb, type DecipherGCM, type ScryptOptions } from "node:crypto";
import { Transform, type Readable } from "node:stream";
import { parse as parseConnectionString } from "pg-connection-string";
import { kstStamp } from "./kst.js";

/**
 * 백업 내보내기(설계 5장). pg_dump 전체를 내보낼 때 정한 암호로 암호화한 한 파일로 만든다. 암호는 어디에도 남기지 않는다.
 *
 * 파일 모양(모두 바이트):
 *   'FBPOSBK1'(8) | 판 1(1) | scrypt logN(1) | r(1) | p(1) | salt(16) | iv(12) | 암호문 | 인증 태그(16)
 * 암호화는 AES-256-GCM, 키는 scrypt(암호, salt). 머리 40바이트는 추가 인증 데이터로 넣어 바꿔치기를 막는다.
 * 복원은 메인 PC에서 `pos decrypt-backup`으로 푼 뒤 pg_restore로(앱 화면에 복원 없음).
 */

export const MAGIC = Buffer.from("FBPOSBK1", "ascii");
const VERSION = 1;
const HEADER_LEN = 40;
const TAG_LEN = 16;
const KDF = { logN: 15, r: 8, p: 1 } as const;
export const MIN_PASSWORD = 8;
const MAX_MEM = 256 * 1024 * 1024;

export class BackupDecryptError extends Error {}

function deriveKey(password: string, salt: Buffer, logN: number, r: number, p: number): Promise<Buffer> {
  const opts: ScryptOptions = { N: 2 ** logN, r, p, maxmem: MAX_MEM };
  return new Promise((resolve, reject) =>
    scryptCb(password.normalize("NFC"), salt, 32, opts, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

/**
 * 암호화하는 흐름. beforeEnd가 끝나야 인증 태그를 붙인다: pg_dump가 실패로 끝나면 태그 없이 끊겨
 * 잘린 파일이 온전한 백업처럼 보이지 않는다.
 */
export async function createEncryptor(password: string, beforeEnd: () => Promise<void> = async () => undefined): Promise<Transform> {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const header = Buffer.concat([MAGIC, Buffer.from([VERSION, KDF.logN, KDF.r, KDF.p]), salt, iv]);
  const key = await deriveKey(password, salt, KDF.logN, KDF.r, KDF.p);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(header);
  let started = false;
  const start = (t: Transform) => {
    if (!started) {
      started = true;
      t.push(header);
    }
  };
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      start(this);
      cb(null, cipher.update(chunk));
    },
    flush(cb) {
      start(this);
      beforeEnd().then(() => {
        this.push(cipher.final());
        this.push(cipher.getAuthTag());
        cb();
      }, cb);
    },
  });
}

/** 푸는 흐름. 암호가 틀렸거나 파일이 잘렸으면 끝에서 BackupDecryptError. 실패하면 이미 내보낸 내용은 버려야 한다. */
export function createDecryptor(password: string): Transform {
  let head = Buffer.alloc(0);
  let decipher: DecipherGCM | null = null;
  let tail = Buffer.alloc(0);
  const bad = (msg: string) => new BackupDecryptError(msg);

  const feed = (t: Transform, data: Buffer) => {
    tail = Buffer.concat([tail, data]);
    if (tail.length > TAG_LEN) {
      const body = tail.subarray(0, tail.length - TAG_LEN);
      tail = Buffer.from(tail.subarray(tail.length - TAG_LEN));
      t.push(decipher!.update(body));
    }
  };

  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      if (decipher) {
        feed(this, chunk);
        cb();
        return;
      }
      head = Buffer.concat([head, chunk]);
      if (head.length < HEADER_LEN) {
        cb();
        return;
      }
      const header = head.subarray(0, HEADER_LEN);
      if (!header.subarray(0, 8).equals(MAGIC) || header[8] !== VERSION) {
        cb(bad("이 앱의 백업 파일이 아니에요."));
        return;
      }
      const [logN, r, p] = [header[9]!, header[10]!, header[11]!];
      // 메모리 한도(maxmem)를 넘는 값은 손상된 머리로 본다(128·r·N 바이트를 쓴다).
      if (logN < 10 || logN > 20 || r < 1 || r > 16 || p < 1 || p > 4 || 128 * r * 2 ** logN > MAX_MEM / 2) {
        cb(bad("백업 파일 머리가 손상됐어요."));
        return;
      }
      deriveKey(password, Buffer.from(header.subarray(12, 28)), logN, r, p).then((key) => {
        decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(header.subarray(28, 40)));
        decipher.setAAD(Buffer.from(header));
        feed(this, Buffer.from(head.subarray(HEADER_LEN)));
        cb();
      }, () => cb(bad("백업 파일 머리가 손상됐어요.")));
    },
    flush(cb) {
      if (!decipher || tail.length < TAG_LEN) {
        cb(bad("백업 파일이 잘렸어요."));
        return;
      }
      try {
        decipher.setAuthTag(tail);
        this.push(decipher.final());
        cb();
      } catch {
        cb(bad("암호가 틀렸거나 파일이 손상됐어요."));
      }
    },
  });
}

// ── pg_dump ─────────────────────────────────────────────

export class DumpUnavailableError extends Error {}
export class DumpFailedError extends Error {}

export interface DumpRun {
  stdout: Readable;
  /** 프로세스가 정상으로 끝나면 풀리고, 실패하면 DumpUnavailableError·DumpFailedError로 거절된다. */
  done: Promise<void>;
  kill(): void;
}

export type DumpSource = () => DumpRun;

/** 주소에 TLS 설정이 없을 때 pg가 PGSSLMODE를 읽는 방식(pg 8.23 connection-parameters.js와 같게). */
function pgSslFromEnv(mode: string | undefined): unknown {
  switch (mode) {
    case "prefer":
    case "require":
    case "verify-ca":
    case "verify-full":
      return true;
    case "no-verify":
      return { rejectUnauthorized: false };
    default:
      return false;
  }
}

/**
 * pg의 ssl 값(pg-connection-string 2.14가 만든 것)을 같은 수준의 libpq sslmode로.
 * - 없음·false → disable(pg는 기본으로 TLS를 쓰지 않는다)
 * - rejectUnauthorized=false → require(암호화만, 인증서 확인 없음. libpq prefer는 평문으로 물러날 수 있어 쓰지 않는다)
 * - checkServerIdentity를 끈 것(uselibpqcompat의 verify-ca, 루트 인증서를 준 require) → verify-ca
 * - 나머지(true, 인증서만 준 경우, 기본 해석의 prefer·require·verify-ca·verify-full) → verify-full.
 *   루트 인증서를 주지 않았으면 pg처럼 시스템 인증서 저장소를 쓴다(libpq 16의 sslrootcert=system).
 */
export function libpqTls(ssl: unknown, rootcert: string | undefined): { mode: string; rootcert?: string } {
  if (!ssl) return { mode: "disable" };
  const opts = typeof ssl === "object" ? (ssl as { rejectUnauthorized?: unknown; checkServerIdentity?: unknown }) : {};
  if (opts.rejectUnauthorized === false) return { mode: "require", rootcert };
  if (typeof opts.checkServerIdentity === "function") return { mode: "verify-ca", rootcert };
  return { mode: "verify-full", rootcert: rootcert ?? "system" };
}

/**
 * pg_dump에 넘길 환경 변수. 앱(pg)이 접속하는 것과 같은 DB에만 붙도록 접속 관련 libpq 변수(PG로 시작하는 것)를
 * 모두 지운 뒤, 검증된 DATABASE_URL에서 다시 채운다. 주소에 없는 값은 pg처럼 원래 환경의 같은 변수를 따른다.
 * 호스트는 항상 주소의 것(설정에서 로컬만 허용, hostaddr는 거부)이다. 암호는 명령줄이 아닌 환경 변수로만 넘긴다.
 */
export function pgDumpEnv(databaseUrl: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const cs = parseConnectionString(databaseUrl) as ReturnType<typeof parseConnectionString> & Record<string, unknown>;
  const fromBase = (name: string): string | undefined => {
    // Windows의 환경 변수 이름은 대소문자를 가리지 않는다.
    for (const [k, v] of Object.entries(base)) if (k.toUpperCase() === name && v) return v;
    return undefined;
  };
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) if (!k.toUpperCase().startsWith("PG")) env[k] = v;
  const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
  const set = (name: string, v: string | undefined) => {
    if (v !== undefined) env[name] = v;
  };
  set("PGHOST", str(cs.host));
  set("PGPORT", str(cs.port) ?? fromBase("PGPORT"));
  set("PGUSER", str(cs.user) ?? fromBase("PGUSER"));
  set("PGPASSWORD", str(cs.password) ?? fromBase("PGPASSWORD"));
  set("PGDATABASE", str(cs.database) ?? fromBase("PGDATABASE"));
  set("PGPASSFILE", fromBase("PGPASSFILE"));
  // TLS: 앱(pg)이 실제로 쓰는 설정을 libpq 모드로 옮긴다. 같은 이름이라도 둘의 뜻이 달라(pg는 require도 서버 이름까지
  // 확인한다) 이름을 그대로 넘기지 않는다. 백업 쪽이 앱보다 약하게 접속하는 일은 없게 한다.
  let ssl: unknown = cs.ssl !== undefined ? cs.ssl : pgSslFromEnv(fromBase("PGSSLMODE"));
  // pg 8.23이 주소의 ssl 문자열을 정리하는 것과 같게(connection-parameters.js): "true"는 켜기, "no-verify"는 확인 없이.
  if (ssl === "true") ssl = true;
  if (ssl === "no-verify") ssl = { rejectUnauthorized: false };
  const tls = libpqTls(ssl, str(cs.sslrootcert));
  set("PGSSLMODE", tls.mode);
  set("PGSSLROOTCERT", tls.rootcert);
  set("PGSSLCERT", str(cs.sslcert));
  set("PGSSLKEY", str(cs.sslkey));
  set("PGSSLNEGOTIATION", str(cs.sslnegotiation) ?? fromBase("PGSSLNEGOTIATION"));
  return env;
}

/** DATABASE_URL로 pg_dump를 띄운다. 결과는 pg_restore로 되살리는 custom 형식. */
export function pgDumpSource(databaseUrl: string, bin = "pg_dump"): DumpSource {
  const env = pgDumpEnv(databaseUrl);
  return () => {
    const child = spawn(bin, ["--format=custom", "--no-password"], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < 4000) stderr += d.toString("utf8");
    });
    const done = new Promise<void>((resolve, reject) => {
      child.once("error", (err: NodeJS.ErrnoException) =>
        reject(err.code === "ENOENT" ? new DumpUnavailableError(`pg_dump를 찾지 못했어요(${bin}).`) : new DumpFailedError(err.message)),
      );
      child.once("close", (code, signal) => {
        if (code === 0) resolve();
        else reject(new DumpFailedError(`pg_dump가 실패했어요(${signal ?? code}): ${stderr.trim().slice(-500)}`));
      });
    });
    return { stdout: child.stdout, done, kill: () => child.kill() };
  };
}

/**
 * 백업 파일 이름: foodbank-pos-<종류>-YYYYMMDD-HHmm.posbak(한국 시간). n이 2 이상이면 -n을 붙인다.
 * 종류: 화면에서 내려받은 전체 백업은 backup, 서버가 저장하는 백업은 nightly·update·manual.
 */
export function posbakFileName(kind: string, now: Date, n = 1): string {
  return `foodbank-pos-${kind}-${kstStamp(now)}${n > 1 ? `-${n}` : ""}.posbak`;
}

/** 다운로드 파일 이름: foodbank-pos-backup-YYYYMMDD-HHmm.posbak(한국 시간). */
export function backupFileName(now: Date): string {
  return posbakFileName("backup", now);
}

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { installerName } from "./update.js";

/**
 * .exe 업데이트에 쓸 설치 파일 받기. 공개 저장소의 릴리스에서 설치 파일과 그 .sha256을 받아,
 * 받은 파일의 sha256이 .sha256에 적힌 값과 같을 때만 쓴다(받는 도중 끊기거나 바뀐 파일을 실행하지 않게).
 * 받는 곳은 관리자만 고칠 수 있는 설치 폴더 안(<설치 폴더>\updates). 관리자 권한으로 실행할 파일이라서.
 */

export const DEFAULT_DOWNLOAD_BASE = "https://github.com/Just-Simple0/FoodBank-POS/releases/download";

/** 설치 파일 크기 한도(지금 수십 MB). 이보다 크면 받지 않는다. */
const MAX_BYTES = 1024 * 1024 * 1024;
const VERSION = /^\d+\.\d+\.\d+$/;

export interface DownloadOptions {
  /** 받을 폴더. */
  dir: string;
  /** 릴리스 받기 주소(끝에 /v<버전>/<파일 이름>을 붙인다). https만. */
  base?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** "<sha256>  <파일 이름>" 한 줄에서 값을 읽는다. 이름이 다르면 받지 않는다. */
export function parseSha256File(text: string, expectedName: string): string {
  const m = /^([0-9a-fA-F]{64})\s+\*?(\S+)\s*$/.exec(text.trim().split(/\r?\n/)[0] ?? "");
  if (!m || m[2] !== expectedName) throw new Error("설치 파일의 sha256 정보가 올바르지 않아요.");
  return m[1]!.toLowerCase();
}

function sha256File(file: string): string {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** 깔 때 설치 폴더에 남겨 둔 그 버전의 설치 파일(pos.iss의 KeepSetup). 옆의 .sha256과 맞을 때만. 없거나 다르면 null. */
export function keptInstaller(version: string, dir: string): string | null {
  const name = installerName(version);
  const file = path.join(dir, name);
  try {
    return sha256File(file) === parseSha256File(fs.readFileSync(`${file}.sha256`, "utf8"), name) ? file : null;
  } catch {
    return null;
  }
}

export async function downloadInstaller(version: string, o: DownloadOptions): Promise<string> {
  if (!VERSION.test(version)) throw new Error(`버전이 올바르지 않아요: ${version}`);
  const base = (o.base ?? DEFAULT_DOWNLOAD_BASE).replace(/\/+$/, "");
  if (!/^https:\/\/[^/\s]+\//.test(`${base}/`)) throw new Error("설치 파일 받기 주소는 https여야 해요.");
  const fetchImpl = o.fetchImpl ?? fetch;
  const timeoutMs = o.timeoutMs ?? 10 * 60_000;
  const name = installerName(version);
  const url = `${base}/v${version}/${name}`;

  const shaRes = await fetchImpl(`${url}.sha256`, { headers: { "User-Agent": "foodbank-pos-updater" }, signal: AbortSignal.timeout(30_000) });
  if (!shaRes.ok) throw new Error(`${name}.sha256을 받지 못했어요(HTTP ${shaRes.status}).`);
  const expected = parseSha256File((await shaRes.text()).slice(0, 1000), name);

  fs.mkdirSync(o.dir, { recursive: true });
  const target = path.join(o.dir, name);
  // 전에 받아 둔 같은 파일이 맞으면 그대로 쓴다.
  if (fs.existsSync(target) && sha256File(target) === expected) return target;

  const res = await fetchImpl(url, { headers: { "User-Agent": "foodbank-pos-updater" }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok || !res.body) throw new Error(`${name}을 받지 못했어요(HTTP ${res.status}).`);
  const part = `${target}.part`;
  const hash = createHash("sha256");
  let size = 0;
  const count = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      if (size > MAX_BYTES) {
        cb(new Error(`${name}이 너무 커요.`));
        return;
      }
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream<Uint8Array>), count, fs.createWriteStream(part, { mode: 0o600 }));
    const got = hash.digest("hex");
    if (got !== expected) throw new Error(`${name}의 sha256이 맞지 않아요(받는 도중 바뀌었을 수 있어요).`);
    fs.renameSync(part, target);
  } finally {
    fs.rmSync(part, { force: true });
  }
  return target;
}

/** 업데이트가 끝난 뒤, keep에 없는 버전의 설치 파일(과 받다 만 .part)을 지운다. 데이터가 아니라 받아 둔 설치 파일만. */
export function pruneInstallers(dir: string, keep: string[]): string[] {
  const keepNames = new Set(keep.flatMap((v) => [installerName(v), `${installerName(v)}.sha256`]));
  const removed: string[] = [];
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return removed;
  }
  for (const n of names) {
    if (!/^FoodBankPOS-Setup-\d+\.\d+\.\d+\.exe(\.part|\.sha256)?$/.test(n) || keepNames.has(n)) continue;
    try {
      fs.rmSync(path.join(dir, n), { force: true });
      removed.push(n);
    } catch {
      // 못 지워도 업데이트와 상관없다.
    }
  }
  return removed;
}

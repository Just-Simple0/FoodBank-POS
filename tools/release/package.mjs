// 앱 묶음(zip) 만들기. .exe 설치 파일(installer.mjs)이 이 zip을 풀어 설치 폴더의 app\ 로 넣는다.
//
//   npm run build                       ← 먼저 server/dist, web/dist를 만든다
//   node tools/release/package.mjs      ← release/foodbank-pos-<버전>.zip
//   node tools/release/package.mjs --check
//                                       ← 만든 zip을 임시 폴더에 풀어 `pos version`이 도는지까지 확인
//   node tools/release/package.mjs --stage-dir <폴더>
//                                       ← 만든 zip을 그 폴더에 풀어 둠(.exe 설치 파일 만들 때)
//
// zip 안:
//   pos.cmd                             .exe 설치의 node, 없으면 PATH의 node로 server\dist\cli.js 실행
//   server/package.json, server/dist/, server/migrations/
//   server/node_modules/                서버가 실행 중에 쓰는 패키지만(npm ls --omit=dev 기준, 이 PC에 깔린 그대로)
//   web/dist/                           화면
//   CHANGELOG.md                        버전마다 바뀐 점(앱의 「바뀐 점」이 읽는다)
//   docs/manual/*.pdf                   설명서(앱의 내 정보에서 연다)
//   licenses/npm.txt                    화면과 서버에 들어간 npm 패키지의 라이선스 전문
//
// 같은 입력이면 같은 zip이 나오도록 파일을 이름순으로 넣고 시각을 고정한다. 외부 패키지 없이 node:zlib만 쓴다.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { npmLicensesText, readLicense } from "./licenses.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function fail(msg) {
  console.error(`릴리스 묶음 실패: ${msg}`);
  process.exit(1);
}

/** zip 안 경로(앞에 / 없이, 구분자 /) → 원본 파일 경로 또는 내용 */
const entries = new Map();
function add(zipPath, source) {
  if (entries.has(zipPath)) return;
  entries.set(zipPath, source);
}

/** 폴더를 통째로 넣는다. skipNodeModules면 그 바로 아래 node_modules는 건너뛴다(따로 넣음). */
function addDir(dir, zipDir, { skipNodeModules = false } = {}) {
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    const zp = `${zipDir}/${name}`;
    if (st.isSymbolicLink()) fail(`링크는 넣지 않아요: ${path.relative(root, full)}`);
    if (st.isDirectory()) {
      if (skipNodeModules && name === "node_modules") continue;
      addDir(full, zp);
    } else if (st.isFile()) {
      add(zp, full);
    }
  }
}

/** 작업 공간(server·web)이 실행 중에 쓰는 패키지의 폴더(node_modules 아래 경로). */
function productionPackages(workspace, mustHave) {
  const out = execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["ls", "--omit=dev", "-w", workspace, "--all", "--parseable"], {
    cwd: root,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  const nm = path.join(root, "node_modules");
  const dirs = [];
  for (const line of out.split(/\r?\n/)) {
    const p = line.trim();
    if (!p || path.resolve(p) === root) continue;
    // npm 버전에 따라 작업 공간이 링크(node_modules/…) 대신 실제 폴더로 나올 수 있다. 위에서 따로 넣는다.
    if (path.resolve(p) === path.join(root, workspace)) continue;
    const rel = path.relative(nm, p);
    if (rel.startsWith("..") || path.isAbsolute(rel)) fail(`node_modules 밖의 패키지: ${p}`);
    // 작업 공간 자신(링크)은 빼고 위에서 따로 넣는다.
    if (rel.split(path.sep).join("/") === `@foodbank-pos/${workspace}`) continue;
    dirs.push(rel);
  }
  if (!mustHave.every((n) => dirs.includes(n))) fail(`${workspace} 패키지 목록이 이상해요(npm ci를 먼저 하세요).`);
  return dirs;
}

// 개발용 패키지지만 결과물에 자기 글이 들어가는 것: Tailwind의 기본 스타일, Vite·Rolldown이 끼워 넣는 짧은 코드.
const WEB_BUILD_PACKAGES = ["tailwindcss", "vite", "rolldown"];

// ── zip 쓰기(deflate, UTF-8 이름, 고정 시각) ──────────────────────────────

const DOS_TIME = 0; // 00:00:00
const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01

function writeZip(file, list) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, source] of list) {
    const data = typeof source === "string" ? fs.readFileSync(source) : source;
    const nameBuf = Buffer.from(name, "utf8");
    const comp = zlib.deflateRawSync(data, { level: 9 });
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // 풀 때 필요한 버전 2.0
    local.writeUInt16LE(0x0800, 6); // UTF-8 이름
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(DOS_TIME, 12);
    cd.writeUInt16LE(DOS_DATE, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    // 30 extra, 32 comment, 34 disk, 36 internal attr, 38 external attr = 0
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);

    offset += local.length + nameBuf.length + comp.length;
    if (offset > 0xffffffff) fail("zip이 4GB를 넘어요.");
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(list.length, 8);
  end.writeUInt16LE(list.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  if (list.length > 0xffff) fail("파일이 너무 많아요.");
  fs.writeFileSync(file, Buffer.concat([...chunks, cdBuf, end]));
}

/** 이 스크립트가 쓴 zip만 푼다(확인용). 이름에 .. 이나 절대 경로가 있으면 거절. */
function extractZip(file, dest) {
  const buf = fs.readFileSync(file);
  const endAt = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (endAt < 0) fail("zip 끝을 찾지 못했어요.");
  const count = buf.readUInt16LE(endAt + 10);
  let p = buf.readUInt32LE(endAt + 16);
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) fail("zip 목록이 깨졌어요.");
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localAt = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
    if (name.startsWith("/") || name.split("/").includes("..")) fail(`이상한 이름: ${name}`);
    const lNameLen = buf.readUInt16LE(localAt + 26);
    const lExtraLen = buf.readUInt16LE(localAt + 28);
    const start = localAt + 30 + lNameLen + lExtraLen;
    const data = zlib.inflateRawSync(buf.subarray(start, start + compSize));
    if (zlib.crc32(data) !== crc) fail(`CRC가 맞지 않아요: ${name}`);
    const out = path.join(dest, ...name.split("/"));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
  }
  return count;
}

// ── 묶기 ──────────────────────────────────────────────────────────────

const check = process.argv.includes("--check");
const outIdx = process.argv.indexOf("--out");
const outDir = path.resolve(outIdx > 0 ? process.argv[outIdx + 1] : path.join(root, "release"));
// --stage-dir <폴더>: 만든 zip을 그 폴더(비어 있거나 없어야 함)에 풀어 둔다. .exe 설치 파일이 이 폴더를 app\로 넣는다.
const stageIdx = process.argv.indexOf("--stage-dir");
const stageDir = stageIdx > 0 ? process.argv[stageIdx + 1] : null;
if (stageIdx > 0 && !stageDir) fail("--stage-dir 다음에 폴더를 쓰세요.");

const serverPkg = JSON.parse(fs.readFileSync(path.join(root, "server", "package.json"), "utf8"));
const version = serverPkg.version;
if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`server/package.json의 version이 x.y.z가 아니에요: ${version}`);

for (const need of ["server/dist/cli.js", "web/dist/index.html"]) {
  if (!fs.existsSync(path.join(root, need))) fail(`${need}가 없어요. 먼저 npm run build를 하세요.`);
}

// Node 찾는 순서: .exe 설치의 node\node.exe(<설치 폴더>\app\pos.cmd에서 ..\node) → PATH의 node.
// .exe 설치에서 pos update는 node.exe 사본(<설치 폴더>\updates\run-<난수>\node-runner.exe)으로 돌린다. 설치 파일이 node\node.exe를 바꿀 수 있게.
// 사본은 관리자만 고칠 수 있는 설치 폴더 안에 둔다. 실행마다 새 폴더(mkdir은 이미 있으면 실패)에 복사해, 동시에 친 pos update가
// 서로의 사본을 덮어쓰지 않는다. 같은 초에 뜬 cmd는 %RANDOM%이 같은 순서로 나오므로, 이름이 겹치면 다음 난수로 다시 한다.
// 다섯 번 안에 만들지 못하면(관리자 권한이 없는 등) 그냥 돌리고, 업데이트는 cli가 거절한다.
// 지난 사본 폴더는 cli가 업데이트할 때 치운다(돌고 있는 것은 Windows가 지우지 못하게 막는다).
// 업데이트가 이 파일(pos.cmd)을 바꿔도 cmd가 남은 줄을 다시 읽지 않도록, 실행과 끝내기를 한 줄에 둔다.
// 끝내기는 종료 코드를 숫자로 적는다. 값 없는 exit /b는 PowerShell에서 실패(1·2)도 0으로 돌려줬다(CI에서 확인).
// 같은 줄의 %errorlevel%은 node가 돌기 전에 펼쳐지므로, 실행 때 값을 보는 if errorlevel(그 값 이상)로 나눈다.
// pos가 쓰는 코드는 0·1·2와 3(pos setup --service에서 서비스 등록만 남음)뿐이라 4 이상은 2로,
// 음수(처리하지 않은 예외의 상태 값 등, if errorlevel 0도 거짓)도 2로 돌려준다. 0만 성공이다.
const POS_EXIT = "if errorlevel 4 (exit /b 2) else if errorlevel 3 (exit /b 3) else if errorlevel 2 (exit /b 2) else if errorlevel 1 (exit /b 1) else if errorlevel 0 (exit /b 0) else exit /b 2";
const POS_CMD = [
  "@echo off",
  "setlocal",
  'set "POS_NODE=%~dp0..\\node\\node.exe"',
  'if not exist "%POS_NODE%" set "POS_NODE=node"',
  'if /i "%~1"=="update" if exist "%~dp0..\\install-layout.json" call :runner',
  `"%POS_NODE%" "%~dp0server\\dist\\cli.js" %* & ${POS_EXIT}`,
  ":runner",
  'if not exist "%~dp0..\\updates" mkdir "%~dp0..\\updates" >nul 2>&1',
  "set /a POS_TRY=0",
  ":runner_try",
  "set /a POS_TRY+=1",
  'if %POS_TRY% gtr 5 exit /b 0',
  'set "POS_RUN=%~dp0..\\updates\\run-%RANDOM%%RANDOM%%RANDOM%"',
  'mkdir "%POS_RUN%" >nul 2>&1 || goto runner_try',
  'copy /b "%POS_NODE%" "%POS_RUN%\\node-runner.exe" >nul 2>&1 && set "POS_NODE=%POS_RUN%\\node-runner.exe"',
  "exit /b 0",
  "",
].join("\r\n");
add("pos.cmd", Buffer.from(POS_CMD, "utf8"));
add("server/package.json", path.join(root, "server", "package.json"));
add("CHANGELOG.md", path.join(root, "CHANGELOG.md"));
for (const name of ["staff.pdf", "manager.pdf"]) add(`docs/manual/${name}`, path.join(root, "docs", "manual", name));
addDir(path.join(root, "server", "dist"), "server/dist");
addDir(path.join(root, "server", "migrations"), "server/migrations");
const serverPackages = productionPackages("server", ["express", "pg"]);
for (const rel of serverPackages) {
  addDir(path.join(root, "node_modules", rel), `server/node_modules/${rel.split(path.sep).join("/")}`, { skipNodeModules: true });
}
addDir(path.join(root, "web", "dist"), "web/dist");
// 타입 선언(@types)은 결과물에 들어가지 않는다.
const webPackages = productionPackages("web", ["react", "react-dom"]).filter((rel) => !rel.split(path.sep).includes("@types"));
try {
  const licensed = [...serverPackages, ...webPackages, ...WEB_BUILD_PACKAGES].map((rel) => readLicense(path.join(root, "node_modules", rel)));
  add("licenses/npm.txt", Buffer.from(`\uFEFF${npmLicensesText(licensed)}`, "utf8"));
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
}

// 실수로 비밀이나 데이터가 섞이지 않았는지(설정 파일·백업·소스맵의 원본 경로 등).
for (const name of entries.keys()) {
  if (/(^|\/)\.env(\.|$)|\.posbak$|\.dump$|\.pem$|\.key$/i.test(name)) fail(`넣으면 안 되는 파일: ${name}`);
}

fs.mkdirSync(outDir, { recursive: true });
const zipFile = path.join(outDir, `foodbank-pos-${version}.zip`);
const list = [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
writeZip(zipFile, list);
// 같은 입력이면 같은 값이 나온다(묶음을 다시 만들어 맞춰 볼 때).
const sha256 = createHash("sha256").update(fs.readFileSync(zipFile)).digest("hex");
console.log(`${path.relative(root, zipFile)}  ${list.length}개 파일, ${fs.statSync(zipFile).size} bytes`);
console.log(`sha256 ${sha256}`);

if (stageDir) {
  const dest = path.resolve(stageDir);
  if (fs.existsSync(dest) && fs.readdirSync(dest).length) fail(`--stage-dir 폴더가 비어 있지 않아요: ${dest}`);
  fs.mkdirSync(dest, { recursive: true });
  const n = extractZip(zipFile, dest);
  console.log(`풀어 둠: ${dest} (${n}개 파일)`);
}

if (check) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-release-"));
  try {
    const n = extractZip(zipFile, tmp);
    if (n !== list.length) fail(`푼 파일 수가 달라요: ${n} / ${list.length}`);
    // 저장소 밖(설치 폴더처럼)에서 돌려, 저장소의 node_modules에 기대지 않는지 본다.
    const env = { ...process.env, NODE_PATH: "" };
    delete env.DATABASE_URL;
    delete env.POS_ENV_FILE;
    const got = execFileSync(process.execPath, [path.join(tmp, "server", "dist", "cli.js"), "version"], { cwd: tmp, env, encoding: "utf8" }).trim();
    if (got !== version) fail(`풀어 돌린 pos version이 ${version}이 아니에요: ${got}`);
    // 서버가 쓰는 패키지를 실제로 불러 본다.
    execFileSync(process.execPath, ["--input-type=module", "-e", 'await import("express"); await import("pg"); await import("zod"); await import("pg-connection-string");'], {
      cwd: path.join(tmp, "server", "dist"),
      env,
    });
    for (const need of ["server/migrations/001_init.sql", "web/dist/index.html", "web/dist/licenses/asta-sans-OFL.txt", "licenses/npm.txt", "CHANGELOG.md", "docs/manual/staff.pdf", "docs/manual/manager.pdf", "pos.cmd"]) {
      if (!fs.existsSync(path.join(tmp, ...need.split("/")))) fail(`풀어 보니 ${need}가 없어요.`);
    }
    // 사무실 PC는 인터넷이 없을 수 있어 글꼴 파일이 묶음 안에 있어야 한다(화면은 글꼴을 밖에서 받지 않는다).
    const fonts = fs.readdirSync(path.join(tmp, "web", "dist", "assets")).filter((n) => n.endsWith(".woff2"));
    if (fonts.length === 0) fail("풀어 보니 글꼴 파일(web/dist/assets/*.woff2)이 없어요.");
    console.log(`확인: 풀어서 pos version = ${got}, 서버 패키지 불러오기 됨, 글꼴 파일 ${fonts.length}개`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

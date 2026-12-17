// installer.mjs의 순수 함수 시험(Windows 없이 돈다). node --test tools/release/installer.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkSha256, checkSigner, fileNameOf, parseDn, isccCandidates, keepPgPath, parseDeps, peLinkerVersion, requiredVcMinor, vcMinorOf, windowsPowerShellEnv, sha256File, sha256Line, thirdPartyText } from "./installer.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const depsText = fs.readFileSync(path.join(root, "packaging", "windows", "deps.json"), "utf8");
const HASH = "a".repeat(64);

test("저장소의 deps.json이 모양 확인을 통과한다", () => {
  const d = parseDeps(depsText);
  assert.match(d.postgresql.version, /^16\./);
  assert.match(d.node.sha256, /^[0-9a-f]{64}$/);
  // 릴리스 빌드(--require-pinned)가 멈추지 않게 받는 파일은 모두 sha256을 적어 둔다.
  for (const key of ["node", "postgresql", "winsw"]) assert.match(d[key].sha256, /^[0-9a-f]{64}$/, key);
  assert.equal(d.vcredist.signer, "Microsoft Corporation");
});

test("deps.json: 이상한 값은 거절한다", () => {
  const good = JSON.parse(depsText);
  const bad = (change, msg) => {
    const d = structuredClone(good);
    change(d);
    assert.throws(() => parseDeps(JSON.stringify(d)), msg);
  };
  bad((d) => (d.postgresql.version = "17.2"), /16\.x만/);
  bad((d) => (d.node.url = d.node.url.replace("https://", "http://")), /https/);
  bad((d) => (d.node.sha256 = "ABC"), /sha256/);
  bad((d) => (d.winsw.url = "https://example.com/WinSW-x64.zip"), /버전|\.exe/);
  bad((d) => (d.node.url = "https://example.com/node-v22.24.0-linux-x64.tar.xz"), /win-x64/);
  bad((d) => delete d.winsw, /winsw가 없어요/);
  bad((d) => (d.postgresql.license = ""), /license/);
  bad((d) => delete d.vcredist, /vcredist가 없어요/);
  bad((d) => (d.vcredist.url = "https://example.com/vc_redist.x86.exe"), /vc_redist\.x64\.exe/);
  bad((d) => (d.vcredist.url = "http://aka.ms/vs/17/release/vc_redist.x64.exe"), /https/);
  bad((d) => (d.vcredist.signer = ""), /signer/);
  bad((d) => (d.vcredist.version = "14.40"), /주 버전/);
});

test("Visual C++ 런타임 설치 파일은 Microsoft의 유효한 서명만 받는다", () => {
  const ms = "CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US";
  assert.equal(checkSigner(`Valid|${ms}\r\n`, "Microsoft Corporation"), "ok");
  assert.match(checkSigner(`HashMismatch|${ms}`, "Microsoft Corporation"), /유효하지 않아요\(HashMismatch\)/);
  assert.match(checkSigner("NotSigned|", "Microsoft Corporation"), /NotSigned/);
  assert.match(checkSigner("", "Microsoft Corporation"), /없음/);
  // 이름만 비슷한 조직, CN에만 있는 이름은 거절한다.
  assert.match(checkSigner("Valid|CN=Microsoft Corporation, O=Microsoft Corporation Fake, C=US", "Microsoft Corporation"), /서명한 곳/);
  assert.match(checkSigner("Valid|CN=Microsoft Corporation, O=Example Ltd, C=US", "Microsoft Corporation"), /서명한 곳/);
  assert.match(checkSigner("Valid|CN=Example, C=US", "Microsoft Corporation"), /서명한 곳/);
  // 이스케이프한 쉼표나 따옴표 안에 O=를 숨겨도, O가 둘이어도 거절한다.
  assert.match(checkSigner("Valid|CN=Evil\\, O=Microsoft Corporation, O=Evil Inc, C=US", "Microsoft Corporation"), /서명한 곳/);
  assert.match(checkSigner('Valid|CN="Evil, O=Microsoft Corporation", O=Evil Inc, C=US', "Microsoft Corporation"), /서명한 곳/);
  assert.match(checkSigner('Valid|CN="Evil, O=Microsoft Corporation", C=US', "Microsoft Corporation"), /서명한 곳/);
  assert.match(checkSigner("Valid|CN=X, O=Microsoft Corporation, O=Evil Inc, C=US", "Microsoft Corporation"), /서명한 곳/);
  assert.equal(checkSigner('Valid|CN=Microsoft Corporation, O="Microsoft Corporation", C=US', "Microsoft Corporation"), "ok");
  assert.deepEqual(parseDn('CN="a, b", O=c\\, d+OU=e'), [["CN", "a, b"], ["O", "c, d"], ["OU", "e"]]);
});

test("sha256 맞추기", () => {
  assert.equal(checkSha256(HASH, ""), "unpinned");
  assert.equal(checkSha256(HASH, HASH), "ok");
  assert.equal(checkSha256(HASH.toUpperCase(), HASH), "ok");
  assert.equal(checkSha256("b".repeat(64), HASH), "mismatch");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fbpos-inst-"));
  try {
    const f = path.join(dir, "x.bin");
    fs.writeFileSync(f, "abc");
    assert.equal(sha256File(f), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(sha256Line(HASH, "FoodBankPOS-Setup-0.1.0.exe"), `${HASH}  FoodBankPOS-Setup-0.1.0.exe\n`);
});

test("주소의 파일 이름", () => {
  assert.equal(fileNameOf("https://nodejs.org/dist/v22.24.0/node-v22.24.0-win-x64.zip"), "node-v22.24.0-win-x64.zip");
  assert.throws(() => fileNameOf("https://example.com/dir/"), /파일 이름/);
  assert.throws(() => fileNameOf("https://example.com/%2e%2e%5cevil.exe"), /파일 이름/);
});

test("PostgreSQL 묶음에서 관리 도구·문서·헤더·디버그 기호는 뺀다", () => {
  for (const p of ["bin/pg_ctl.exe", "lib/plpgsql.dll", "share/timezone/Asia/Seoul", "bin"]) assert.equal(keepPgPath(p), true, p);
  for (const p of ["pgAdmin 4/bin/pgAdmin4.exe", "StackBuilder/bin/stackbuilder.exe", "doc/postgresql/html/index.html", "include/libpq-fe.h", "symbols/postgres.pdb", "../x", ""]) {
    assert.equal(keepPgPath(p), false, p);
  }
  assert.equal(keepPgPath("bin\\psql.exe"), true);
});

test("Inno Setup 6·7과 PATH를 찾는다", () => {
  const c = isccCandidates({ "ProgramFiles(x86)": "C:\\Program Files (x86)", ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" });
  assert.equal(c[0], "C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe");
  assert.ok(c.includes("C:\\Program Files\\Inno Setup 7\\ISCC.exe"));
  assert.ok(c.includes("C:\\Users\\u\\AppData\\Local\\Programs\\Inno Setup 6\\ISCC.exe"));
  assert.equal(c.at(-1), "ISCC.exe");
  assert.deepEqual(isccCandidates({}), ["ISCC.exe"]);
});

test("함께 넣은 프로그램 안내에 이름·버전·라이선스·받은 곳이 있다", () => {
  const t = thirdPartyText(parseDeps(depsText), "0.1.0");
  for (const s of ["Node.js 22.24.0 (MIT)", "PostgreSQL 16.16 (PostgreSQL License)", "WinSW 2.12.0 (MIT)", "받은 곳: https://nodejs.org/dist/", "Microsoft Visual C++ 14 재배포 가능 패키지", "Microsoft Corporation 서명을 확인함"]) assert.ok(t.includes(s), s);
});

/** 링커 버전만 채운 최소 PE 머리. */
function fakePe(major, minor, magic = 0x20b) {
  const buf = Buffer.alloc(512);
  buf.write("MZ", 0, "latin1");
  buf.writeUInt32LE(0x80, 0x3c);
  buf.write("PE\0\0", 0x80, "latin1");
  buf.writeUInt16LE(magic, 0x80 + 24);
  buf[0x80 + 26] = major;
  buf[0x80 + 27] = minor;
  return buf;
}

test("PostgreSQL 파일의 링커 버전으로 필요한 Visual C++ 런타임 버전을 정한다", () => {
  assert.deepEqual(peLinkerVersion(fakePe(14, 38)), { major: 14, minor: 38 });
  assert.deepEqual(peLinkerVersion(fakePe(14, 29, 0x10b)), { major: 14, minor: 29 });
  assert.equal(peLinkerVersion(Buffer.from("not a pe file")), null);
  const noPe = fakePe(14, 38);
  noPe.write("XX", 0x80, "latin1");
  assert.equal(peLinkerVersion(noPe), null);
  // MSVC가 아닌 파일(예: MinGW 링커 2.x)은 빼고 가장 높은 14.xx.
  assert.equal(requiredVcMinor([{ major: 14, minor: 36 }, { major: 2, minor: 40 }, null, { major: 14, minor: 38 }]), 38);
  assert.equal(requiredVcMinor([{ major: 2, minor: 40 }, null]), null);
  assert.equal(vcMinorOf("14.44.35211.0\r\n"), 44);
  assert.equal(vcMinorOf("12.0.40664.0"), null);
  assert.equal(vcMinorOf(""), null);
});

test("Windows PowerShell 5.1에는 pwsh의 모듈 경로를 넘기지 않는다", () => {
  const env = windowsPowerShellEnv({ FBPOS_SIGNED_FILE: "C:\\x.exe" }, { PATH: "p", PSModulePath: "C:\\pwsh\\Modules", psmodulepath: "y" });
  assert.deepEqual(env, { PATH: "p", FBPOS_SIGNED_FILE: "C:\\x.exe" });
});

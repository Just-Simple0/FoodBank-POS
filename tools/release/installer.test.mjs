// installer.mjs의 순수 함수 시험(Windows 없이 돈다). node --test tools/release/installer.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkSha256, fileNameOf, isccCandidates, keepPgPath, parseDeps, sha256File, sha256Line, thirdPartyText } from "./installer.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const depsText = fs.readFileSync(path.join(root, "packaging", "windows", "deps.json"), "utf8");
const HASH = "a".repeat(64);

test("저장소의 deps.json이 모양 확인을 통과한다", () => {
  const d = parseDeps(depsText);
  assert.match(d.postgresql.version, /^16\./);
  assert.match(d.node.sha256, /^[0-9a-f]{64}$/);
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
  for (const s of ["Node.js 22.24.0 (MIT)", "PostgreSQL 16.16 (PostgreSQL License)", "WinSW 2.12.0 (MIT)", "받은 곳: https://nodejs.org/dist/"]) assert.ok(t.includes(s), s);
});

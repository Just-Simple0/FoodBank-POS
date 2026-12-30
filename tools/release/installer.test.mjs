// installer.mjs의 순수 함수 시험(Windows 없이 돈다). node --test tools/release/installer.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { LICENSE_PLACES, checkSha256, checkSigner, fileNameOf, parseNameDer, isccCandidates, keepPgPath, parseDeps, peLinkerVersion, requiredVcMinor, vcMinorOf, windowsPowerShellEnv, sha256File, sha256Line, thirdPartyText, unlistedPgDlls } from "./installer.mjs";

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

test("설치 화면의 코드는 Inno의 Pos를 쓰지 않는다(한글 Windows에서 한글을 두 칸으로 센다)", () => {
  for (const f of ["pos.iss", "wizard.iss"]) {
    const code = fs.readFileSync(path.join(root, "packaging", "windows", f), "utf8").replace(/\{[^}]*\}/g, "");
    assert.doesNotMatch(code, /\bPos\s*\(/i, f);
  }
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
  bad((d) => (d.vcredist.roots = []), /roots/);
  bad((d) => (d.vcredist.roots = ["8f43288ad272f3103b6fb1428485ea3014c0bcfe"]), /roots/);
  bad((d) => (d.vcredist.version = "14.40"), /주 버전/);
});

// 시험용 X.500 이름(DER) 만들기: [[OID, 값, 문자열 태그?], ...]을 RDN 하나씩으로.
function der(tag, body) {
  const len = body.length < 0x80 ? Buffer.from([body.length]) : body.length < 0x100 ? Buffer.from([0x81, body.length]) : Buffer.from([0x82, body.length >> 8, body.length & 0xff]);
  return Buffer.concat([Buffer.from([tag]), len, body]);
}
function oid(dotted) {
  const [a, b, ...rest] = dotted.split(".").map(Number);
  const bytes = [a * 40 + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = n >> 7; v; v >>= 7) chunk.unshift((v & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return der(0x06, Buffer.from(bytes));
}
function nameDer(rdns) {
  return der(
    0x30,
    Buffer.concat(rdns.map((atvs) => der(0x31, Buffer.concat(atvs.map(([o, v, t = 0x0c]) => der(0x30, Buffer.concat([oid(o), der(t, t === 0x1e ? Buffer.from(v, "utf16le").swap16() : Buffer.from(v, "utf8"))]))))))),
  );
}
const CN = "2.5.4.3";
const O = "2.5.4.10";
const C = "2.5.4.6";

test("Visual C++ 런타임 설치 파일은 Microsoft의 유효한 서명만 받는다(인증서 구조의 조직과 사슬 맨 위 지문)", () => {
  const dep = parseDeps(depsText).vcredist;
  const root = dep.roots[0];
  const b64 = (rdns) => nameDer(rdns).toString("base64");
  const ms = b64([[[C, "US", 0x13]], [[O, "Microsoft Corporation"]], [[CN, "Microsoft Corporation"]]]);
  assert.equal(checkSigner({ status: "Valid", subject: ms, root }, dep), "ok");
  assert.equal(checkSigner({ status: "Valid", subject: ms, root: root.toLowerCase() }, dep), "ok");
  // BMPString으로 적힌 조직도 읽는다.
  assert.equal(checkSigner({ status: "Valid", subject: b64([[[O, "Microsoft Corporation", 0x1e]]]), root }, dep), "ok");
  assert.match(checkSigner({ status: "HashMismatch", subject: ms, root }, dep), /유효하지 않아요\(HashMismatch\)/);
  assert.match(checkSigner({ status: "", subject: "", root: "" }, dep), /없음/);
  // 사슬 맨 위가 Microsoft 루트가 아니면(다른 곳의 유효한 서명) 거절한다.
  assert.match(checkSigner({ status: "Valid", subject: ms, root: "A".repeat(40) }, dep), /루트가 아니에요/);
  assert.match(checkSigner({ status: "Valid", subject: ms, root: "" }, dep), /루트가 아니에요\(없음\)/);
  // 비슷한 이름, 조직 없음, 조직 둘, 다른 값 안에 "O=" 글자를 숨긴 이름은 거절한다.
  assert.match(checkSigner({ status: "Valid", subject: b64([[[O, "Microsoft Corporation Fake"]]]), root }, dep), /서명한 곳/);
  assert.match(checkSigner({ status: "Valid", subject: b64([[[CN, "Microsoft Corporation"]]]), root }, dep), /조직: 없음/);
  assert.match(checkSigner({ status: "Valid", subject: b64([[[O, "Microsoft Corporation"]], [[O, "Evil Inc"]]]), root }, dep), /서명한 곳/);
  assert.match(checkSigner({ status: "Valid", subject: b64([[[O, "Microsoft Corporation"], [O, "Microsoft Corporation"]]]), root }, dep), /서명한 곳/);
  assert.match(checkSigner({ status: "Valid", subject: b64([[[CN, "Evil, O=Microsoft Corporation"]], [[O, "Evil Inc"]]]), root }, dep), /서명한 곳/);
  assert.match(checkSigner({ status: "Valid", subject: b64([[[CN, 'x", O=Microsoft Corporation']]]), root }, dep), /조직: 없음/);
  // 모양이 깨진 DER는 읽지 못했다고 거절한다.
  assert.match(checkSigner({ status: "Valid", subject: nameDer([[[O, "Microsoft Corporation"]]]).subarray(0, 10).toString("base64"), root }, dep), /주체를 읽지 못했어요/);
  assert.match(checkSigner({ status: "Valid", subject: b64([[[O, "Microsoft Corporation", 0x04]]]), root }, dep), /주체를 읽지 못했어요/);
  assert.deepEqual(parseNameDer(nameDer([[[CN, "a, b"], [O, "c"]], [[C, "US", 0x13]]])), [[CN, "a, b"], [O, "c"], [C, "US"]]);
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

test("StackBuilder와 그 화면 라이브러리, 뺀 도구의 확장과 고지는 넣지 않고 서버 고지는 넣는다", () => {
  for (const p of ["bin/stackbuilder.exe", "bin/wxbase3212u_vc_x64_custom.dll", "bin\\wxmsw3212u_core_vc_x64_custom.dll", "lib/plugin_debugger.dll", "share/extension/pldbgapi--1.1.sql", "share\\extension\\system_stats.control", "pgAdmin_license.txt", "StackBuilder_3rd_party_licenses.txt"]) assert.equal(keepPgPath(p), false, p);
  for (const p of ["server_license.txt", "commandlinetools_3rd_party_licenses.txt", "bin/libpq.dll", "bin/postgres.exe", "lib/plpgsql.dll", "share/extension/pg_trgm.control", "share/wx.txt"]) assert.equal(keepPgPath(p), true, p);
});

test("라이선스 모음에 없는 PostgreSQL DLL을 찾아낸다", () => {
  const bar = "==================";
  const notice = [bar, "gettext, zstd license", bar, "BSD", bar, "openssl license", bar, "Apache"].join("\r\n");
  assert.deepEqual(unlistedPgDlls(["postgres.exe", "libpq.dll", "libssl-3-x64.dll", "libzstd.dll", "libintl-9.dll"], notice), []);
  assert.deepEqual(unlistedPgDlls(["libssl-3-x64.dll", "zlib1.dll", "libnew.dll"], notice), ["zlib1.dll", "libnew.dll"]);
});

test("라이선스 전문의 위치를 모두 적고, 저장소에 둔 글은 실제로 있고 비어 있지 않다", () => {
  const t = thirdPartyText(parseDeps(depsText), "0.1.0");
  for (const [, where] of LICENSE_PLACES) assert.ok(t.includes(where), where);
  const kept = fs.readdirSync(path.join(root, "packaging", "windows", "licenses")).map((n) => `licenses\\${n}`);
  assert.deepEqual(kept.sort(), LICENSE_PLACES.map(([, w]) => w).filter((w) => w.startsWith("licenses\\")).sort());
  for (const w of kept) assert.ok(fs.statSync(path.join(root, "packaging", "windows", ...w.split("\\"))).size > 1000, w);
});

test("설치 파일의 아이콘: pos.iss가 쓰는 파일이 있고 16~256px이 모두 들어 있다", () => {
  const dir = path.join(root, "packaging", "windows");
  const iss = fs.readFileSync(path.join(dir, "pos.iss"), "utf8");
  assert.match(iss, /^SetupIconFile=foodbank-pos\.ico\r?$/m);
  assert.match(iss, /^UninstallDisplayIcon=\{app\}\\foodbank-pos\.ico\r?$/m);
  assert.match(iss, /^Source: "foodbank-pos\.ico"; DestDir: "\{app\}"; Flags: ignoreversion\r?$/m);
  const sizes = (file) => {
    const b = fs.readFileSync(file);
    assert.deepEqual([b.readUInt16LE(0), b.readUInt16LE(2)], [0, 1], file);
    return Array.from({ length: b.readUInt16LE(4) }, (_, i) => {
      const at = 6 + i * 16;
      const size = b[at] || 256;
      const image = b.subarray(b.readUInt32LE(at + 12), b.readUInt32LE(at + 12) + b.readUInt32LE(at + 8));
      assert.equal(image.length, b.readUInt32LE(at + 8), `${file} ${size}px`);
      // 안에 든 그림의 실제 크기(256은 PNG, 나머지는 BMP이고 BMP 높이는 마스크까지 두 배로 적는다).
      const real = image.readUInt32BE(0) === 0x89504e47 ? [image.readUInt32BE(16), image.readUInt32BE(20)] : [image.readUInt32LE(4), image.readUInt32LE(8) / 2];
      assert.deepEqual(real, [size, size], file);
      return size;
    });
  };
  assert.deepEqual(sizes(path.join(dir, "foodbank-pos.ico")), [16, 20, 24, 32, 40, 48, 64, 128, 256]);
  assert.deepEqual(sizes(path.join(root, "web", "public", "favicon.ico")), [16, 32, 48]);
});

// ── 설치 마법사(pos.iss, wizard.iss) ────────────────────────────────
// 실제로 돌려 보는 것은 CI의 Windows(wizard-walk.ps1)다. 여기서는 잊기 쉬운 약속만 글로 본다.

const iss = (name) => fs.readFileSync(path.join(root, "packaging", "windows", name), "utf8");
/** 주석({ … }와 ; 줄)을 뺀 코드. 글자열 안의 중괄호({tmp} 등)는 남긴다. */
const codeOf = (text) => text.replace(/'[^'\r\n]*'|\{[^}]*\}/g, (m) => (m[0] === "'" ? m : "")).replace(/^;.*$/gm, "");
const wizard = codeOf(iss("wizard.iss"));
const setup = codeOf(iss("pos.iss"));

test("마법사 파일은 UTF-8 BOM이고 pos.iss가 끼워 넣는다", () => {
  // BOM이 없으면 Inno가 한글을 시스템 코드 페이지로 읽어 깨진다.
  for (const n of ["pos.iss", "wizard.iss"]) assert.equal(iss(n).charCodeAt(0), 0xfeff, n);
  assert.match(setup, /#include "wizard\.iss"/);
});

test("마법사는 검은 창을 띄우지 않는다", () => {
  const calls = [...`${setup}\n${wizard}`.matchAll(/\bExec\([\s\S]*?\bew\w+\b/g)].map((m) => m[0]);
  assert.equal(calls.length, 3, "vc_redist, DB 서비스 멈추기, 도우미뿐"); // 새 Exec를 더하면 여기서 다시 본다.
  for (const c of calls) assert.match(c, /SW_HIDE/, c);
  assert.doesNotMatch(`${setup}\n${wizard}`, /\{cmd\}|pause|SW_SHOW(?!NORMAL, ewNoWait)/);
  // 인터넷 창은 설치 파일을 실행한 사람의 권한으로만 연다.
  assert.doesNotMatch(wizard, /\bShellExec\(/);
});

test("마법사가 부르는 단계와 읽는 키는 도우미에 있다", () => {
  const steps = fs.readFileSync(path.join(root, "server", "src", "ops", "installer-steps.ts"), "utf8");
  const known = /INSTALLER_STEPS = \[([^\]]+)\]/.exec(steps)[1].match(/\w+/g);
  const body = /function JobName[\s\S]*?\nend;/.exec(wizard.replace(/\r/g, ""))[0];
  const used = [...new Set([...body.matchAll(/Result := '(\w+)'/g)].map((m) => m[1]))];
  assert.deepEqual(used.sort(), [...known].sort());
  const status = fs.readFileSync(path.join(root, "server", "src", "ops", "installer-status.ts"), "utf8");
  const keys = new Set([...wizard.matchAll(/(?:Status\(|Keep\(\w+, )'(\w+)'\)/g)].map((m) => m[1]));
  assert.ok(keys.size > 15);
  for (const k of keys) assert.match(`${steps}\n${status}`, new RegExp(`\\b${k}\\b`), k);
  for (const o of new Set([...wizard.matchAll(/' ?(--[a-z-]+)/g)].map((m) => m[1]))) assert.ok(steps.includes(o.slice(2)), o);
});

test("PIN과 백업 암호는 명령줄, 기록, 파일로 나가지 않는다", () => {
  const code = wizard.replace(/\r/g, "");
  // PIN은 환경 변수로만 건네고, 도우미를 띄우자마자 지운다.
  assert.match(code, /SetEnvVar\('POS_SETUP_PIN', Pin\);\n\s*try\n\s*StartJob\(jobFinish, Params\);\n\s*finally\n\s*ClearEnvVar\('POS_SETUP_PIN', 0\);/);
  for (const line of code.split("\n")) {
    if (/Params :=|Exec\(|StartJob\(/.test(line)) assert.doesNotMatch(line, /\bPin\b|Values\[[12]\]|Password/, line);
    if (/\bLog\(|SaveStringToFile|MsgBox\(/.test(line)) assert.doesNotMatch(line, /\bPin\b|Values\[[12]\]|PasswordEdit|ReadPassword/, line);
  }
  // 백업 암호는 그 화면의 칸에만 넣고 떠날 때 비운다.
  assert.equal([...code.matchAll(/\bReadPassword\b/g)].length, 2);
  assert.match(code, /PasswordEdit\.Text := ReadPassword;/);
  assert.match(code, /PasswordEdit\.Text := '';/);
});

test("조용히 실행하거나 업데이트할 때는 마법사 화면을 만들지 않는다", () => {
  const code = setup.replace(/\r/g, "");
  assert.match(code, /Result := \(Mode <> modeUpdate\) and not WizardSilent;/);
  for (const call of ["CreateWizardPages;", "LeaveWizardPage(CurPageID);", "EnterWizardPage(CurPageID);", "OpenAppAtEnd;"]) {
    const at = code.indexOf(call);
    assert.ok(at > 0, call);
    assert.match(code.slice(0, at).split("\n").slice(-2).join("\n"), /HasPages/, call);
  }
  // 조용히 실행될 수 있는 pos.iss의 알림 창은 /SUPPRESSMSGBOXES가 닫는 종류여야 한다(지우기 알림은 UninstallSilent를 본다).
  const plain = [...code.matchAll(/(?<!Suppressible)\bMsgBox\(/g)].map((m) => code.slice(0, m.index).split("\n").slice(-2).join("\n"));
  for (const before of plain) assert.match(before, /UninstallSilent/);
});

test("마법사를 눌러 보는 CI 도구가 기다리는 화면이 마법사에 있다", () => {
  const walk = fs.readFileSync(path.join(root, "tools", "release", "wizard-walk.ps1"), "utf8");
  assert.equal(walk.charCodeAt(0), 0xfeff);
  const pages = [...walk.matchAll(/Wait-Page '([^']+)'/g)].map((m) => m[1]);
  assert.ok(pages.length >= 8);
  for (const p of pages) assert.ok(wizard.includes(`'${p}'`), p);
  for (const [, d] of walk.matchAll(/Answer-Dialog '([^']+)'/g)) assert.ok(wizard.includes(d), d);
});

test("설치 파일이 우리 것으로 알아보는 표시와 이름이 서버의 것과 같다", () => {
  const ops = (f) => fs.readFileSync(path.join(root, "server", "src", "ops", f), "utf8");
  const link = ops("desktop-link.ts");
  assert.ok(setup.includes(`\\${/LINK_FILE = "([^"]+)"/.exec(link)[1]}'`), "바탕화면 바로가기 이름");
  assert.ok(setup.includes(`'${/LINK_MARK = "([^"]+)"/.exec(link)[1]}'`), "바로가기의 표시");
  const service = ops("service.ts");
  assert.match(setup, new RegExp(`Services\\\\${/APP_SERVICE = "([^"]+)"/.exec(service)[1]}'`));
  assert.ok(setup.includes(`'stop ${/PG_SERVICE = "([^"]+)"/.exec(service)[1]}'`));
  // 마침 뒤에 여는 주소는 도우미가 주는 것과 같은 모양만 받는다.
  const url = /localUrl = [^`]*`([^$]+)\$/.exec(ops("public-setup.ts"))[1];
  assert.ok(wizard.includes(`StartsWith('${url}', S) and (Length(S) > ${url.length + 1})`), url);
  assert.ok(wizard.includes(`for I := ${url.length + 1} to Length(S) - 1`));
});

test("백업 폴더 이름에 설정 파일에 쓸 수 없는 글자가 있으면 파일을 깔기 전에 막는다", () => {
  const check = /function CheckBackupPage[\s\S]*?\nend;/.exec(wizard.replace(/\r/g, ""))[0];
  const refused = [...check.matchAll(/Find\((?:'([^']+)'|#(\d+)), Dir\) > 0/g)].map((m) => m[1] ?? String.fromCharCode(Number(m[2])));
  const system = fs.readFileSync(path.join(root, "server", "src", "ops", "system.ts"), "utf8");
  const [, set] = /if \(\/\[\\r\\n([^\]]+)\]\/\.test\(e\.value\)/.exec(system);
  assert.deepEqual(refused.sort(), [...set].sort());
});

test("마법사: 화면과 알림 창의 글은 모두 줄을 나눠서 보인다(Windows가 한글을 단어 중간에서 끊지 않게)", () => {
  const code = wizard.replace(/\r/g, "");
  // 알림 창은 Say와 Ask로만 띄우고, 둘 다 글을 나눈다.
  const boxes = [...code.matchAll(/\bMsgBox\((\w+)/g)].map((m) => m[1]);
  assert.deepEqual(boxes, ["FitBox", "FitBox"]);
  // 글 칸은 AddTextAt에서만 만들고(폭을 재는 칸은 빼고), 글을 바꿀 때는 SetText를 쓴다.
  assert.equal([...code.matchAll(/TNewStaticText\.Create\(/g)].length, 2);
  assert.match(code, /Result\.Caption := Fit\(S, Result\.Font, Width\);/);
  assert.match(code, /procedure SetText\([\s\S]*?S := Fit\(S, L\.Font, L\.Width\);/);
  for (const [, name] of code.matchAll(/\b(\w+(?:Status|How|Mark))\.Caption :=/g)) assert.fail(`${name}은 SetText로 바꾸세요`);
});

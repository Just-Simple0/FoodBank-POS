// .exe 설치 파일 만들기(설계 6장). Windows에서만 돈다(Inno Setup과 Windows의 tar.exe를 쓴다).
//
//   npm run build                         ← 먼저 server/dist, web/dist를 만든다
//   node tools/release/installer.mjs      ← release/FoodBankPOS-Setup-<버전>.exe 와 .sha256
//
//   --cache <폴더>     받은 Node·PostgreSQL·WinSW를 둘 곳(기본 .cache/installer). 같은 파일이 있고 sha256이 맞으면 다시 받지 않는다.
//   --out <폴더>       설치 파일을 둘 곳(기본 release)
//   --require-pinned   packaging/windows/deps.json의 sha256이 비어 있으면 멈춘다(태그 릴리스에서 쓴다)
//
// 설치 파일 안(설치 폴더 %ProgramFiles%\FoodBankPOS):
//   app\                 릴리스 묶음(package.mjs --stage-dir)
//   node\node.exe        Node(deps.json의 버전)
//   pgsql\               PostgreSQL 실행 파일(pgAdmin·StackBuilder·문서·헤더·디버그 기호는 뺌)
//   winsw\WinSW.exe      서비스 등록 도구
//   (임시) vc_redist.x64.exe  Visual C++ 런타임. 설치 중에 런타임이 없는 PC에만 조용히 깔고 지운다(PostgreSQL이 쓴다).
//   install-layout.json  .exe 설치 표시({"kind":"exe"}). pos가 이것으로 프로그램 위치를 정한다.
//   THIRD-PARTY.txt      함께 넣은 프로그램과 라이선스 글의 위치
//   licenses\           받은 묶음에 라이선스 글이 없는 것(WinSW와 그 안의 라이브러리 등, packaging/windows/licenses)
//
// 받은 파일은 deps.json의 sha256과 맞춰 본다(Visual C++ 런타임은 Microsoft 서명을 확인한다). 압축은 Windows에 들어 있는 tar.exe로 푼다(외부 패키지 없음).

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

// ── 순수 함수(installer.test.mjs에서 시험) ─────────────────────────────

const SHA256 = /^[0-9a-f]{64}$/;

/** deps.json을 읽고 모양을 확인한다. PostgreSQL은 16만(설계 2장, 데이터 폴더가 주 버전에 묶인다). */
export function parseDeps(text) {
  const d = JSON.parse(text);
  const problems = [];
  for (const key of ["node", "postgresql", "winsw"]) {
    const x = d[key];
    if (!x || typeof x !== "object") {
      problems.push(`${key}가 없어요`);
      continue;
    }
    if (typeof x.version !== "string" || !/^\d+\.\d+(\.\d+)?$/.test(x.version)) problems.push(`${key}.version이 이상해요`);
    if (typeof x.url !== "string" || !x.url.startsWith("https://")) problems.push(`${key}.url은 https 주소여야 해요`);
    else if (!x.url.includes(x.version)) problems.push(`${key}.url에 버전(${x.version})이 없어요`);
    if (typeof x.sha256 !== "string" || (x.sha256 !== "" && !SHA256.test(x.sha256))) problems.push(`${key}.sha256은 비우거나 소문자 64자리여야 해요`);
    if (typeof x.license !== "string" || !x.license) problems.push(`${key}.license가 없어요`);
  }
  if (d.node && !String(d.node.url).endsWith("-win-x64.zip")) problems.push("node.url은 win-x64 zip이어야 해요");
  if (d.postgresql && !String(d.postgresql.version).startsWith("16.")) problems.push("postgresql은 16.x만 넣어요(데이터 폴더가 주 버전에 묶여요)");
  if (d.postgresql && !String(d.postgresql.url).endsWith("-binaries.zip")) problems.push("postgresql.url은 binaries zip이어야 해요");
  if (d.winsw && !String(d.winsw.url).endsWith(".exe")) problems.push("winsw.url은 .exe여야 해요");
  // Visual C++ 런타임: 같은 주소가 새 버전으로 바뀌므로 sha256 대신 서명한 곳(signer)을 확인한다.
  const vc = d.vcredist;
  if (!vc || typeof vc !== "object") problems.push("vcredist가 없어요");
  else {
    if (typeof vc.version !== "string" || !/^\d+$/.test(vc.version)) problems.push("vcredist.version은 주 버전(예: 14)이어야 해요");
    if (typeof vc.url !== "string" || !vc.url.startsWith("https://")) problems.push("vcredist.url은 https 주소여야 해요");
    else if (!vc.url.endsWith("/vc_redist.x64.exe")) problems.push("vcredist.url은 vc_redist.x64.exe여야 해요");
    if (typeof vc.signer !== "string" || !/^[A-Za-z0-9 .]+$/.test(vc.signer)) problems.push("vcredist.signer가 없어요");
    if (!Array.isArray(vc.roots) || !vc.roots.length || !vc.roots.every((r) => typeof r === "string" && /^[0-9A-F]{40}$/.test(r))) problems.push("vcredist.roots는 대문자 40자리 인증서 지문 목록이어야 해요");
    if (typeof vc.license !== "string" || !vc.license) problems.push("vcredist.license가 없어요");
  }
  if (problems.length) throw new Error(`deps.json: ${problems.join(", ")}`);
  return d;
}

/** 받은 파일의 sha256이 맞는지. expected가 비어 있으면 'unpinned'. */
export function checkSha256(actual, expected) {
  if (!expected) return "unpinned";
  return actual.toLowerCase() === expected.toLowerCase() ? "ok" : "mismatch";
}

/** DER 한 덩어리(태그·길이·값)를 읽는다. 모양이 맞지 않으면 예외. */
function derAt(buf, off) {
  if (off + 2 > buf.length) throw new Error("DER가 짧아요");
  const tag = buf[off];
  let len = buf[off + 1];
  let start = off + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n < 1 || n > 4 || start + n > buf.length) throw new Error("DER 길이가 이상해요");
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[start + i];
    start += n;
  }
  const end = start + len;
  if (end > buf.length) throw new Error("DER가 잘렸어요");
  return { tag, start, end };
}

function derChildren(buf, node) {
  const out = [];
  for (let off = node.start; off < node.end; ) {
    const c = derAt(buf, off);
    if (c.end > node.end) throw new Error("DER가 잘렸어요");
    out.push(c);
    off = c.end;
  }
  return out;
}

function derOid(b) {
  if (!b.length) throw new Error("OID가 비었어요");
  const parts = [Math.min(2, Math.floor(b[0] / 40)), b[0] - Math.min(2, Math.floor(b[0] / 40)) * 40];
  let v = 0;
  for (let i = 1; i < b.length; i++) {
    v = v * 128 + (b[i] & 0x7f);
    if (!(b[i] & 0x80)) {
      parts.push(v);
      v = 0;
    }
  }
  return parts.join(".");
}

function derString(tag, b) {
  if (tag === 0x0c || tag === 0x13 || tag === 0x16) return b.toString("utf8"); // UTF8String·PrintableString·IA5String
  if (tag === 0x1e) return Buffer.from(b).swap16().toString("utf16le"); // BMPString(UTF-16 BE)
  throw new Error(`알 수 없는 문자열 형식(0x${tag.toString(16)})`);
}

/**
 * 인증서 주체의 원래 바이트(X.500 Name, DER)를 [OID, 값] 목록으로 읽는다. 표시용 문자열을 자르지 않아
 * 다른 값 안의 쉼표·따옴표·"O=" 글자에 속지 않는다. 모양이 맞지 않으면 예외.
 */
export function parseNameDer(der) {
  const buf = Buffer.isBuffer(der) ? der : Buffer.from(der);
  const name = derAt(buf, 0);
  if (name.tag !== 0x30 || name.end !== buf.length) throw new Error("Name이 SEQUENCE가 아니에요");
  const out = [];
  for (const rdn of derChildren(buf, name)) {
    if (rdn.tag !== 0x31) throw new Error("RDN이 SET이 아니에요");
    for (const atv of derChildren(buf, rdn)) {
      if (atv.tag !== 0x30) throw new Error("속성이 SEQUENCE가 아니에요");
      const [oid, val, ...extra] = derChildren(buf, atv);
      if (!oid || !val || extra.length || oid.tag !== 0x06) throw new Error("속성 모양이 이상해요");
      out.push([derOid(buf.subarray(oid.start, oid.end)), derString(val.tag, buf.subarray(val.start, val.end))]);
    }
  }
  return out;
}

const OID_ORG = "2.5.4.10";

/**
 * 서명 확인 결과가 믿을 만한지. status는 Get-AuthenticodeSignature의 상태, subject는 서명 인증서 주체의
 * DER(base64), root는 인증서 사슬 맨 위 인증서의 지문. 상태가 Valid이고, 조직(O)이 하나뿐이며 signer와 정확히 같고,
 * 사슬 맨 위가 roots 중 하나여야 한다(Valid는 누군가의 유효한 서명일 뿐, Microsoft 서명이라는 뜻은 아니다).
 */
export function checkSigner({ status, subject, root }, dep) {
  if (status !== "Valid") return `서명이 유효하지 않아요(${status || "없음"})`;
  let attrs;
  try {
    attrs = parseNameDer(Buffer.from(String(subject || ""), "base64"));
  } catch (e) {
    return `서명 인증서의 주체를 읽지 못했어요(${e.message})`;
  }
  const orgs = attrs.filter(([oid]) => oid === OID_ORG).map(([, v]) => v);
  if (orgs.length !== 1 || orgs[0] !== dep.signer) return `서명한 곳이 ${dep.signer}가 아니에요(조직: ${orgs.join(" / ") || "없음"})`;
  const r = String(root || "").trim().toUpperCase();
  if (!dep.roots.includes(r)) return `서명 인증서 사슬의 맨 위가 알려진 ${dep.signer} 루트가 아니에요(${r || "없음"})`;
  return "ok";
}

/**
 * PE 파일(.exe·.dll) 머리의 링커 버전. MSVC로 만든 파일은 14.xx(빌드 도구 버전)이고, 그 파일을 돌리려면
 * 같거나 새 Visual C++ 런타임(14.xx 이상)이 필요하다. PE가 아니면 null.
 */
export function peLinkerVersion(buf) {
  if (buf.length < 0x40 || buf.readUInt16LE(0) !== 0x5a4d) return null; // "MZ"
  const pe = buf.readUInt32LE(0x3c);
  if (pe + 28 > buf.length || buf.readUInt32LE(pe) !== 0x00004550) return null; // "PE\0\0"
  const opt = pe + 24;
  const magic = buf.readUInt16LE(opt);
  if (magic !== 0x10b && magic !== 0x20b) return null;
  return { major: buf[opt + 2], minor: buf[opt + 3] };
}

/** MSVC(링커 14.xx)로 만든 파일들이 요구하는 런타임의 가장 높은 부 버전. MSVC 파일이 없으면 null. */
export function requiredVcMinor(versions) {
  const minors = versions.filter((v) => v && v.major === 14).map((v) => v.minor);
  return minors.length ? Math.max(...minors) : null;
}

/** 런타임 설치 파일의 파일 버전(14.44.35211.0)에서 부 버전. 14.x가 아니면 null. */
export function vcMinorOf(fileVersion) {
  const m = /^14\.(\d+)\./.exec(String(fileVersion).trim());
  return m ? Number(m[1]) : null;
}

export function sha256File(file) {
  const h = createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(1 << 20);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest("hex");
}

/** 주소의 마지막 부분(파일 이름). 이상한 이름이면 거절한다. */
export function fileNameOf(url) {
  const name = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
  if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error(`주소에서 파일 이름을 알 수 없어요: ${url}`);
  return name;
}

/** PostgreSQL 묶음(pgsql\ 아래 경로, / 구분)에서 설치 파일에 넣을 것. 관리 도구·문서·헤더·디버그 기호는 뺀다. */
const PG_DROP = ["pgadmin 4", "stackbuilder", "doc", "include", "symbols"];
/**
 * 뺀 관리 도구가 쓰는 파일과 그 고지. wx*는 StackBuilder의 화면 라이브러리, plugin_debugger(pldbgapi)와 system_stats는
 * pgAdmin이 쓰는 확장이다. PostgreSQL에 든 것이 아니라 라이선스도 따로인데, 묶음의 고지에는 없다.
 */
const PG_DROP_FILES =
  /^(bin\/(stackbuilder\.exe|wx(base|msw)[^/]*\.dll|testplug\.dll)|lib\/(plugin_debugger|system_stats)\.dll|share\/extension\/(pldbgapi|system_stats)[^/]*|(pgadmin|stackbuilder)_[^/]*\.txt)$/i;
export function keepPgPath(rel) {
  const parts = rel.replace(/\\/g, "/").split("/").filter(Boolean);
  if (!parts.length || parts.includes("..")) return false;
  return !PG_DROP.includes(parts[0].toLowerCase()) && !PG_DROP_FILES.test(parts.join("/"));
}

/** PostgreSQL 묶음이 함께 넣어 주는, 외부 라이브러리의 라이선스 전문 모음. */
const PG_LIB_NOTICE = "commandlinetools_3rd_party_licenses.txt";
/** bin의 DLL과 그 모음에서의 제목. PostgreSQL 자신의 것은 server_license.txt를 따른다(null). */
const PG_DLLS = [
  [/^lib(pq|ecpg|ecpg_compat|pgtypes)\.dll$/i, null],
  [/^icu(dt|in|io|tu|uc)\d+\.dll$/i, "icu"],
  [/^lib(crypto|ssl)-3-x64\.dll$/i, "openssl"],
  [/^libcurl\.dll$/i, "curl"],
  [/^libiconv-\d+\.dll$/i, "libiconv"],
  [/^libintl-\d+\.dll$/i, "gettext"],
  [/^liblz4\.dll$/i, "liblz4"],
  [/^libxml2\.dll$/i, "libxml2"],
  [/^libxslt\.dll$/i, "libxslt"],
  [/^libzstd\.dll$/i, "zstd"],
  [/^zlib1\.dll$/i, "zlib"],
];
/** 라이선스 모음(notice)에 제목이 없는 DLL. 새 버전이 라이브러리를 더하거나 고지에서 빼면 여기서 드러난다. */
export function unlistedPgDlls(names, notice) {
  const titles = new Set([...notice.matchAll(/^=+\r?\n(.+?) licen[sc]e\r?\n=+\r?$/gim)].flatMap((m) => m[1].toLowerCase().split(/\s*,\s*/)));
  return names.filter((n) => {
    if (!/\.dll$/i.test(n)) return false;
    const known = PG_DLLS.find(([re]) => re.test(n));
    return !known || (known[1] !== null && !titles.has(known[1]));
  });
}

/** Inno Setup 컴파일러(ISCC.exe)를 찾을 곳. 6·7 모두. 마지막은 PATH. */
export function isccCandidates(env) {
  const bases = [env["ProgramFiles(x86)"], env.ProgramFiles, env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, "Programs")].filter(Boolean);
  const out = [];
  for (const b of bases) for (const v of ["Inno Setup 6", "Inno Setup 7"]) out.push(path.win32.join(b, v, "ISCC.exe"));
  out.push("ISCC.exe");
  return out;
}

/** 릴리스에 붙일 .sha256 내용(sha256sum과 같은 모양). 서버의 parseSha256File이 이 모양을 읽는다. */
export const sha256Line = (hash, name) => `${hash}  ${name}\n`;

/** 라이선스 전문이 있는 곳. 설치 폴더에서 이 파일들이 모두 있어야 한다(만들 때 본다). */
export const LICENSE_PLACES = [
  ["Node.js와 그 안의 라이브러리", "node\\LICENSE"],
  ["PostgreSQL", "pgsql\\server_license.txt"],
  ["PostgreSQL이 쓰는 라이브러리(OpenSSL, ICU, gettext, libiconv, libxml2, libxslt, curl, lz4, zstd, zlib)", "pgsql\\commandlinetools_3rd_party_licenses.txt"],
  ["위의 LGPL 3.0이 함께 따르는 GPL 3.0", "licenses\\PostgreSQL-GPL-3.0.txt"],
  ["WinSW", "licenses\\WinSW.txt"],
  ["WinSW 안의 .NET 런타임", "licenses\\WinSW-dotnet.txt"],
  ["그 .NET 런타임이 쓰는 라이브러리", "licenses\\WinSW-dotnet-third-party.txt"],
  ["WinSW 안의 log4net", "licenses\\WinSW-log4net.txt"],
  ["WinSW 안의 YamlDotNet", "licenses\\WinSW-YamlDotNet.txt"],
  ["화면과 서버에 들어간 npm 패키지", "app\\licenses\\npm.txt"],
  ["화면 글꼴 아스타 산스", "app\\web\\dist\\licenses\\asta-sans-OFL.txt"],
];

/** 함께 넣은 프로그램 안내. */
export function thirdPartyText(deps, version) {
  const lines = [
    `FoodBank POS ${version} 설치 파일에 함께 들어 있는 프로그램`,
    "",
    "각 프로그램은 자기 라이선스를 따릅니다. 원본은 아래 주소에서 받은 그대로이고(PostgreSQL은 관리 도구·문서·헤더를 뺌), 받은 파일의 sha256을 확인했습니다.",
    "",
  ];
  const names = { node: "Node.js", postgresql: "PostgreSQL", winsw: "WinSW" };
  for (const key of ["node", "postgresql", "winsw"]) {
    const x = deps[key];
    lines.push(`- ${names[key]} ${x.version} (${x.license})`, `  ${x.home ?? ""}`.trimEnd(), `  받은 곳: ${x.url}`, "");
  }
  const vc = deps.vcredist;
  lines.push(
    `- Microsoft Visual C++ ${vc.version} 재배포 가능 패키지 (${vc.license})`,
    `  ${vc.home ?? ""}`.trimEnd(),
    `  받은 곳: ${vc.url} (${vc.signer} 서명을 확인함)`,
    "  설치 파일에 그대로 넣어 두고, 런타임이 없는 PC에만 설치 중에 실행합니다.",
    "",
  );
  lines.push("라이선스 전문(설치 폴더 기준)", "");
  for (const [what, where] of LICENSE_PLACES) lines.push(`- ${what}: ${where}`);
  lines.push("");
  return lines.join("\r\n");
}

// ── 빌드 ──────────────────────────────────────────────────────────────

function fail(msg) {
  console.error(`설치 파일 만들기 실패: ${msg}`);
  process.exit(1);
}

function arg(name) {
  const i = process.argv.indexOf(name);
  if (i < 0) return null;
  const v = process.argv[i + 1];
  if (!v || v.startsWith("--")) fail(`${name} 다음에 값을 쓰세요.`);
  return v;
}

async function download(url, file) {
  console.log(`받는 중: ${url}`);
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) fail(`받지 못했어요(${res.status}): ${url}`);
  const part = `${file}.part`;
  const out = fs.createWriteStream(part);
  for await (const chunk of res.body) {
    if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
  }
  await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
  fs.renameSync(part, file);
}

/** 받아 두고 sha256을 맞춘다. 비어 있으면 값을 찍어 주고, --require-pinned면 멈춘다. */
async function fetchDep(key, dep, cache, requirePinned) {
  const file = path.join(cache, fileNameOf(dep.url));
  if (fs.existsSync(file) && dep.sha256 && sha256File(file) !== dep.sha256) fs.rmSync(file);
  if (!fs.existsSync(file)) await download(dep.url, file);
  const hash = sha256File(file);
  const r = checkSha256(hash, dep.sha256);
  if (r === "mismatch") {
    fs.rmSync(file);
    fail(`${key} 파일의 sha256이 deps.json과 달라요(받은 값 ${hash}). 주소가 바뀌었거나 파일이 손상됐어요.`);
  }
  if (r === "unpinned") {
    console.warn(`::warning::${key}의 sha256이 deps.json에 없어요. 받은 파일: ${hash}`);
    if (requirePinned) fail(`${key}의 sha256을 deps.json에 적은 뒤 다시 하세요.`);
  }
  return file;
}

/**
 * Windows PowerShell 5.1에 넘길 환경. PowerShell 7(pwsh)에서 실행하면 PSModulePath가 pwsh의 모듈 폴더를 가리켜
 * 5.1이 Get-AuthenticodeSignature가 든 모듈을 읽지 못한다. 그래서 빼고 5.1의 기본값을 쓰게 한다.
 */
export function windowsPowerShellEnv(extra, base = process.env) {
  const env = { ...base, ...extra };
  for (const k of Object.keys(env)) if (k.toLowerCase() === "psmodulepath") delete env[k];
  return env;
}

/** Visual C++ 런타임 설치 파일: 매번 새로 받고 Microsoft 서명을 확인한다(같은 주소가 새 버전으로 바뀐다). */
/**
 * 서명 상태, 서명 인증서 주체의 DER(base64), 인증서 사슬 맨 위의 지문, 파일 버전을 한 줄씩 찍는다.
 * 사슬은 폐기 확인 없이 만든다(서명 자체의 유효성은 Get-AuthenticodeSignature가 본다).
 */
const SIGNATURE_PS = [
  "$f = $env:FBPOS_SIGNED_FILE",
  "$s = Get-AuthenticodeSignature -LiteralPath $f",
  "$c = $s.SignerCertificate",
  "$root = ''",
  "$subject = ''",
  "if ($c) {",
  "  $subject = [Convert]::ToBase64String($c.SubjectName.RawData)",
  "  $ch = New-Object System.Security.Cryptography.X509Certificates.X509Chain",
  "  $ch.ChainPolicy.RevocationMode = 'NoCheck'",
  "  $null = $ch.Build($c)",
  "  if ($ch.ChainElements.Count) { $root = $ch.ChainElements[$ch.ChainElements.Count - 1].Certificate.Thumbprint }",
  "}",
  '"$($s.Status)"',
  "$subject",
  "$root",
  "(Get-Item -LiteralPath $f).VersionInfo.FileVersion",
].join("; ").replace(/\{; /g, "{ ").replace(/; \}/g, " }");

async function fetchSigned(key, dep, cache) {
  const file = path.join(cache, fileNameOf(dep.url));
  fs.rmSync(file, { force: true });
  await download(dep.url, file);
  const ps = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const out = execFileSync(
    ps,
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      SIGNATURE_PS,
    ],
    { encoding: "utf8", env: windowsPowerShellEnv({ FBPOS_SIGNED_FILE: file }) },
  );
  const [status = "", subject = "", rootPrint = "", version = ""] = out.split(/\r?\n/).map((l) => l.trim());
  const r = checkSigner({ status, subject, root: rootPrint }, dep);
  if (r !== "ok") {
    fs.rmSync(file, { force: true });
    fail(`${key}: ${r}`);
  }
  console.log(`${key}: ${dep.signer} 서명 확인, 버전 ${version.trim()}, sha256 ${sha256File(file)}`);
  return { file, version: version.trim() };
}

/** 폴더 아래 .exe·.dll 전부. */
function peFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...peFiles(p));
    else if (/\.(exe|dll)$/i.test(e.name)) out.push(p);
  }
  return out;
}

function readPeLinker(file) {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return peLinkerVersion(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
}

function tarExtract(archive, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const tar = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  execFileSync(fs.existsSync(tar) ? tar : "tar", ["-xf", archive, "-C", dest], { stdio: "inherit" });
}

/** 풀린 폴더 안의 단 하나뿐인 하위 폴더(zip 맨 위 폴더). */
function onlyChild(dir) {
  const names = fs.readdirSync(dir);
  if (names.length !== 1 || !fs.statSync(path.join(dir, names[0])).isDirectory()) fail(`${dir} 안에 폴더가 하나만 있어야 해요: ${names.join(", ")}`);
  return path.join(dir, names[0]);
}

function copyFiltered(src, dest, rel, keep) {
  fs.mkdirSync(dest, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    const r = rel ? `${rel}/${name}` : name;
    if (!keep(r)) continue;
    const from = path.join(src, name);
    const to = path.join(dest, name);
    const st = fs.lstatSync(from);
    if (st.isSymbolicLink()) fail(`링크는 넣지 않아요: ${r}`);
    if (st.isDirectory()) {
      copyFiltered(from, to, r, keep);
    } else fs.copyFileSync(from, to);
  }
}

function findIscc() {
  for (const c of isccCandidates(process.env)) {
    if (c === "ISCC.exe") {
      try {
        const where = execFileSync("where.exe", ["ISCC.exe"], { encoding: "utf8" }).split(/\r?\n/)[0].trim();
        if (where) return where;
      } catch {
        // PATH에 없음
      }
    } else if (fs.existsSync(c)) return c;
  }
  return null;
}

async function main() {
  if (process.platform !== "win32") fail("Windows에서만 만들 수 있어요(Inno Setup).");
  const requirePinned = process.argv.includes("--require-pinned");
  const cache = path.resolve(arg("--cache") ?? path.join(root, ".cache", "installer"));
  const outDir = path.resolve(arg("--out") ?? path.join(root, "release"));
  const deps = parseDeps(fs.readFileSync(path.join(root, "packaging", "windows", "deps.json"), "utf8"));
  const version = JSON.parse(fs.readFileSync(path.join(root, "server", "package.json"), "utf8")).version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`server/package.json의 version이 x.y.z가 아니에요: ${version}`);

  const iscc = findIscc();
  if (!iscc) fail("Inno Setup(ISCC.exe)을 찾지 못했어요. https://jrsoftware.org/isdl.php 에서 Inno Setup 6을 까세요.");

  fs.mkdirSync(cache, { recursive: true });
  const work = path.join(root, ".cache", "installer-work");
  fs.rmSync(work, { recursive: true, force: true });
  const stage = path.join(work, "stage");
  fs.mkdirSync(stage, { recursive: true });

  // 앱: 릴리스 묶음을 풀어 둔다(package.mjs가 묶은 zip을 그대로).
  execFileSync(process.execPath, [path.join(root, "tools", "release", "package.mjs"), "--out", path.join(work, "zip"), "--stage-dir", path.join(stage, "app")], {
    cwd: root,
    stdio: "inherit",
  });

  // Node: node-v<버전>-win-x64\ 안의 것을 node\로.
  const nodeZip = await fetchDep("node", deps.node, cache, requirePinned);
  tarExtract(nodeZip, path.join(work, "node"));
  copyFiltered(onlyChild(path.join(work, "node")), path.join(stage, "node"), "", () => true);
  if (!fs.existsSync(path.join(stage, "node", "node.exe"))) fail("Node 묶음에 node.exe가 없어요.");

  // PostgreSQL: pgsql\ 안에서 필요한 것만.
  const pgZip = await fetchDep("postgresql", deps.postgresql, cache, requirePinned);
  tarExtract(pgZip, path.join(work, "pg"));
  const pgsql = path.join(work, "pg", "pgsql");
  if (!fs.existsSync(pgsql)) fail("PostgreSQL 묶음에 pgsql 폴더가 없어요.");
  copyFiltered(pgsql, path.join(stage, "pgsql"), "", keepPgPath);
  // 고지: 묶음에 든 라이선스 글이 함께 들어가고, bin의 DLL이 모두 그 글에 있는 것인지 본다.
  const pgNotice = (name) => {
    const f = path.join(stage, "pgsql", name);
    if (!fs.existsSync(f)) fail(`PostgreSQL 묶음에 ${name}이 없어요.`);
    return fs.readFileSync(f, "utf8");
  };
  pgNotice("server_license.txt");
  const unlisted = unlistedPgDlls(fs.readdirSync(path.join(stage, "pgsql", "bin")), pgNotice(PG_LIB_NOTICE));
  if (unlisted.length) fail(`${PG_LIB_NOTICE}에 라이선스가 없는 DLL이에요: ${unlisted.join(", ")}`);
  for (const need of ["pg_ctl.exe", "postgres.exe", "initdb.exe", "psql.exe", "pg_dump.exe", "pg_restore.exe"]) {
    if (!fs.existsSync(path.join(stage, "pgsql", "bin", need))) fail(`PostgreSQL 묶음에 bin\\${need}가 없어요.`);
  }
  // PostgreSQL 묶음에는 Visual C++ 런타임이 없다. 필요한 버전(MSVC로 만든 파일의 링커 버전 중 가장 높은 것)을
  // 설치 파일에 넘기고, 설치 파일은 그보다 오래됐거나 없는 PC에만 함께 넣은 런타임을 깐다.
  const vcMinor = requiredVcMinor(peFiles(path.join(stage, "pgsql")).map(readPeLinker));
  if (vcMinor === null) fail("PostgreSQL 실행 파일의 빌드 도구 버전을 읽지 못했어요.");
  console.log(`PostgreSQL에 필요한 Visual C++ 런타임: 14.${vcMinor} 이상`);
  const vcredist = await fetchSigned("vcredist", deps.vcredist, cache);
  const bundled = vcMinorOf(vcredist.version);
  if (bundled === null || bundled < vcMinor) fail(`함께 넣을 Visual C++ 런타임(${vcredist.version})이 PostgreSQL이 요구하는 14.${vcMinor}보다 오래됐어요.`);
  fs.mkdirSync(path.join(stage, "vcredist"));
  fs.copyFileSync(vcredist.file, path.join(stage, "vcredist", "vc_redist.x64.exe"));

  // WinSW
  const winsw = await fetchDep("winsw", deps.winsw, cache, requirePinned);
  fs.mkdirSync(path.join(stage, "winsw"));
  fs.copyFileSync(winsw, path.join(stage, "winsw", "WinSW.exe"));

  fs.cpSync(path.join(root, "packaging", "windows", "licenses"), path.join(stage, "licenses"), { recursive: true });
  for (const [what, where] of LICENSE_PLACES) if (!fs.existsSync(path.join(stage, ...where.split("\\")))) fail(`${what}의 라이선스 글(${where})이 없어요.`);

  fs.writeFileSync(path.join(stage, "install-layout.json"), `${JSON.stringify({ kind: "exe" })}\n`);
  fs.writeFileSync(path.join(stage, "THIRD-PARTY.txt"), `\uFEFF${thirdPartyText(deps, version)}`);

  fs.mkdirSync(outDir, { recursive: true });
  const name = `FoodBankPOS-Setup-${version}.exe`;
  fs.rmSync(path.join(outDir, name), { force: true });
  execFileSync(iscc, ["/Qp", `/DAppVersion=${version}`, `/DStageDir=${stage}`, `/DVCMinMinor=${vcMinor}`, `/O${outDir}`, path.join(root, "packaging", "windows", "pos.iss")], {
    cwd: root,
    stdio: "inherit",
  });
  const exe = path.join(outDir, name);
  if (!fs.existsSync(exe)) fail(`${name}이 만들어지지 않았어요.`);
  const hash = sha256File(exe);
  fs.writeFileSync(`${exe}.sha256`, sha256Line(hash, name));
  console.log(`설치 파일: ${path.relative(root, exe)} (${(fs.statSync(exe).size / 1024 / 1024).toFixed(1)}MB)`);
  console.log(`sha256: ${hash}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
}

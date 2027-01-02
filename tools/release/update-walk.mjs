// 업데이트를 진짜 Windows에서 끝까지 돌려 본다(.github/workflows/update.yml, 관리자 권한).
//
//   node tools/release/update-walk.mjs build <폴더>   버전만 올린 새 설치 파일들을 만든다(구조 변경 하나씩 넣음)
//   node tools/release/update-walk.mjs run <폴더>     첫 버전을 깔고 가짜 자료를 넣은 뒤, 되는 업데이트와 안 되는 업데이트를 차례로 한다
//   node tools/release/update-walk.mjs released <폴더> <버전>   공개된 앞 버전에서 이 저장소의 버전으로 화면 단추를 눌러 올린다
//
// 새 버전은 이 PC에 띄운 가짜 릴리스 서버(127.0.0.1)에서 받는다. 진짜 릴리스는 만들지 않는다.
// 업데이트마다 자료(표마다 건수와 내용), 설정 파일, PIN, 등록된 PC가 그대로인지 본다.

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import pg from "pg";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const [mode, dirArg, fromArg] = process.argv.slice(2);
if (!["build", "run", "released"].includes(mode) || !dirArg || (mode === "released" && !/^\d+\.\d+\.\d+$/.test(fromArg ?? ""))) {
  console.error("사용법: node tools/release/update-walk.mjs build|run <폴더> | released <폴더> <공개된 버전>");
  process.exit(2);
}
const work = path.resolve(dirArg);
const setupName = (v) => `FoodBankPOS-Setup-${v}.exe`;

/** 만들 버전들. 앞의 것이 깔리는 첫 버전이고 그대로 이 저장소의 것이다. */
const REPO = JSON.parse(fs.readFileSync(path.join(repo, "server", "package.json"), "utf8")).version;
const BASE = mode === "released" ? fromArg : REPO;
/** a가 b보다 높은 버전인지. */
const newer = (a, b) => a.localeCompare(b, "en", { numeric: true }) > 0;
const next = (n) => REPO.replace(/\d+$/, (p) => String(Number(p) + n));
const V = { good: next(1), badMigration: next(2), noStart: next(3), blocked: next(4), good2: next(5) };
/** 시험 버전마다 지어낸 바뀐 점. 그 버전의 CHANGELOG에는 앞 버전들의 것까지 들어 있다. */
const versionsTo = (version) => Object.values(V).slice(0, Object.values(V).indexOf(version) + 1).reverse();
const changelogOf = (version, repoText) =>
  `${versionsTo(version).map((v) => `## ${v}\n\n### 모두에게\n\n- ${v} 모두\n\n### 책임자에게만\n\n- ${v} 책임자\n`).join("\n")}\n${repoText}`;

// ── 만들기 ────────────────────────────────────────────

function build() {
  const pkgFile = path.join(repo, "server", "package.json");
  const cliFile = path.join(repo, "server", "dist", "cli.js");
  const migrations = path.join(repo, "server", "migrations");
  const pkg = fs.readFileSync(pkgFile, "utf8");
  const cli = fs.readFileSync(cliFile, "utf8");
  const changesFile = path.join(repo, "CHANGELOG.md");
  const changes = fs.readFileSync(changesFile, "utf8");
  const added = [];
  const make = (version, sql, cliText = cli) => {
    fs.writeFileSync(pkgFile, pkg.replace(/"version": "[^"]+"/, `"version": "${version}"`));
    fs.writeFileSync(cliFile, cliText);
    fs.writeFileSync(changesFile, version === BASE ? changes : changelogOf(version, changes));
    for (const [name, text] of Object.entries(sql)) {
      const f = path.join(migrations, name);
      fs.writeFileSync(f, text);
      added.push(f);
    }
    execFileSync(process.execPath, [path.join(repo, "tools", "release", "installer.mjs"), "--out", path.join(work, `v${version}`)], { cwd: repo, stdio: "inherit" });
    // 업데이트하기 전에 새 버전의 태그에서 받는 글.
    fs.copyFileSync(changesFile, path.join(work, `v${version}`, "CHANGELOG.md"));
    for (const f of added.splice(0)) fs.rmSync(f);
  };
  const one = { "900_ci_next.sql": "CREATE TABLE ci_next (id int PRIMARY KEY);\nALTER TABLE products ADD COLUMN ci_next text NOT NULL DEFAULT 'x';\n" };
  const two = { ...one, "901_ci_more.sql": "ALTER TABLE users ADD COLUMN ci_more int;\n" };
  // 켜면 바로 죽는 버전: 다른 명령(migrate)은 된다.
  const dies = cli.replace(/^(#!.*\n)?/, (m) => `${m}if (process.argv[2] === "start") { console.error("ci: 켜지지 않는 버전"); process.exit(1); }\n`);
  try {
    make(BASE, {});
    make(V.good, one);
    make(V.badMigration, { ...one, "902_ci_bad.sql": "SELECT 1/0;\n" });
    make(V.noStart, two, dies);
    make(V.good2, two);
  } finally {
    fs.writeFileSync(pkgFile, pkg);
    fs.writeFileSync(cliFile, cli);
    fs.writeFileSync(changesFile, changes);
    for (const f of added) fs.rmSync(f, { force: true });
  }
  // Windows가 켜 주지 않는 설치 파일: 실행 파일이 아닌 것을 같은 이름으로 둔다(sha256은 맞다).
  const dir = path.join(work, `v${V.blocked}`);
  fs.mkdirSync(dir, { recursive: true });
  const junk = Buffer.from("이 파일은 실행 파일이 아니에요.\n".repeat(1000));
  fs.writeFileSync(path.join(dir, setupName(V.blocked)), junk);
  fs.writeFileSync(path.join(dir, `${setupName(V.blocked)}.sha256`), `${createHash("sha256").update(junk).digest("hex")}  ${setupName(V.blocked)}\n`);
}

// ── 돌려 보기 ─────────────────────────────────────────

const root = path.join(process.env.ProgramFiles ?? "", "FoodBankPOS");
const data = path.join(process.env.ProgramData ?? "", "FoodBankPOS");
const envFile = path.join(data, "pos.env");
const posCmd = path.join(root, "app", "pos.cmd");
const updates = path.join(root, "updates");
const APP = "http://127.0.0.1:3000";
const RELEASES = 8460;
const DOWNLOADS = 8461;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (m) => console.log(m);
function must(ok, m) {
  if (!ok) throw new Error(m);
  say(`  확인: ${m}`);
}
function eq(got, want, m) {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${m}: 기대 ${JSON.stringify(want)}, 실제 ${JSON.stringify(got)}`);
  say(`  확인: ${m}`);
}

/** 프로그램을 띄워 끝까지 기다린다. 출력은 보여 주고 모은다. */
function run(cmd, args, { input, env, quiet } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...env }, windowsHide: true, shell: /\.cmd"$/i.test(cmd), stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    const take = (b) => {
      out += b.toString("utf8");
      if (!quiet) process.stdout.write(b);
    };
    p.stdout.on("data", take);
    p.stderr.on("data", take);
    p.once("error", reject);
    p.once("close", (code) => resolve({ code, out }));
    p.stdin.end(input ?? "");
  });
}
const pos = (args, o) => run(`"${posCmd}"`, args, o);
const ps = async (script) => {
  const r = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { quiet: true });
  return r.out.trim();
};

/** 가짜 릴리스 서버. feed.latest가 최신 버전, feed.fault는 내려받기를 어떻게 망칠지. */
const feed = { latest: BASE, fault: null, asked: [] };
function serve() {
  const releases = http.createServer((req, res) => {
    const notes = /^\/(v\d+\.\d+\.\d+)\/CHANGELOG\.md$/.exec(req.url ?? "");
    if (notes) {
      const file = path.join(work, notes[1], "CHANGELOG.md");
      res.statusCode = fs.existsSync(file) ? 200 : 404;
      res.end(res.statusCode === 200 ? fs.readFileSync(file) : "");
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ tag_name: `v${feed.latest}`, draft: false, prerelease: false }));
  });
  const key = path.join(work, "feed.key");
  const crt = path.join(work, "feed.crt");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", "2", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
  const downloads = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(crt) }, (req, res) => {
    const m = /^\/v(\d+\.\d+\.\d+)\/(FoodBankPOS-Setup-\1\.exe(?:\.sha256)?)$/.exec(req.url ?? "");
    feed.asked.push(req.url);
    // 첫 버전은 릴리스에 없다: 되돌릴 때는 깔 때 남겨 둔 것을 써야 한다.
    const file = m && m[1] !== BASE ? path.join(work, `v${m[1]}`, m[2]) : null;
    if (!file || !fs.existsSync(file)) {
      res.statusCode = 404;
      res.end();
      return;
    }
    if (file.endsWith(".sha256")) {
      const text = fs.readFileSync(file, "utf8");
      res.end(feed.fault === "sha" ? text.replace(/^[0-9a-f]{8}/, (h) => (h === "00000000" ? "11111111" : "00000000")) : text);
      return;
    }
    const size = fs.statSync(file).size;
    res.setHeader("content-length", size);
    if (feed.fault === "cut") {
      fs.createReadStream(file, { end: Math.floor(size / 2) }).on("data", (b) => res.write(b)).on("end", () => setTimeout(() => res.destroy(), 200));
      return;
    }
    fs.createReadStream(file).pipe(res);
  });
  return Promise.all([
    new Promise((r) => releases.listen(RELEASES, "127.0.0.1", r)),
    new Promise((r) => downloads.listen(DOWNLOADS, "127.0.0.1", r)),
  ]).then(() => ({ crt, close: () => (releases.close(), downloads.close()) }));
}

/** 켜 둔 서비스의 프로세스 번호. 바뀌지 않았으면 앱을 멈춘 적이 없다. */
const appPid = () => ps("(Get-CimInstance Win32_Service -Filter \"Name='FoodBankPOS'\").ProcessId");
const service = (name) => ps(`(Get-Service '${name}' -ErrorAction SilentlyContinue).Status`);
const startType = (name) => ps(`(Get-Service '${name}' -ErrorAction SilentlyContinue).StartType`);
const resumeTask = () => ps("@(Get-ScheduledTask -TaskName 'FoodBankPOS-UpdateResume' -ErrorAction SilentlyContinue).Count");
const installed = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, "app", "server", "package.json"), "utf8")).version;
  } catch {
    return null;
  }
};
const healthy = async () => {
  try {
    return (await fetch(`${APP}/api/health`, { signal: AbortSignal.timeout(3000) })).ok;
  } catch {
    return false;
  }
};
async function waitFor(what, fn, seconds = 120) {
  for (const until = Date.now() + seconds * 1000; ; await sleep(1000)) {
    if (await fn()) return;
    if (Date.now() > until) throw new Error(`기다려도 되지 않아요: ${what}`);
  }
}

/** 업데이트가 건드리지 않아야 하는 것: 표마다 건수와 내용, 설정 파일. 알림과 백업 기록, 접속 시각, 본 버전(seen_version, 1.0.1에서 생김)은 뺀다. */
const SKIP = new Set(["notifications", "backup_runs", "schema_migrations", "audit_logs", "pin_sessions", "login_events", "ci_next"]);
async function snapshot() {
  const c = new pg.Client({ connectionString: parseEnv(fs.readFileSync(envFile, "utf8")).DATABASE_URL });
  await c.connect();
  try {
    const { rows } = await c.query("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1");
    const out = { "pos.env": createHash("sha256").update(fs.readFileSync(envFile)).digest("hex") };
    for (const { t } of rows) {
      if (SKIP.has(t)) continue;
      const r = await c.query(
        `SELECT count(*)::int AS n, md5(coalesce(string_agg(j, '|' ORDER BY j), '')) AS h
           FROM (SELECT (to_jsonb(x) - 'ci_next' - 'ci_more' - 'last_seen_at' - 'last_used_at' - 'seen_version')::text AS j FROM "${t}" x) y`,
      );
      out[t] = `${r.rows[0].n}건 ${r.rows[0].h}`;
    }
    out.schemas = (await c.query("SELECT string_agg(nspname, ',' ORDER BY nspname) AS s FROM pg_namespace WHERE nspname !~ '^(pg_|information_schema)'")).rows[0].s;
    return out;
  } finally {
    await c.end();
  }
}
const same = async (before, m) => {
  const now = await snapshot();
  // 새 버전이 만든 빈 표는 달라진 것이 아니다(#106의 backup_time).
  const diff = Object.keys({ ...before, ...now }).filter((k) => before[k] !== now[k] && !(before[k] === undefined && now[k].startsWith("0건 ")));
  if (diff.length) throw new Error(`${m}: 달라진 것 ${diff.map((k) => `${k}(${before[k]} → ${now[k]})`).join(", ")}`);
  say(`  확인: ${m}(표 ${Object.keys(now).length - 2}개)`);
};

/** 책임자로 들어가 화면이 부르는 길을 그대로 쓴다. */
let cookie = "";
async function api(method, url, body) {
  const r = await fetch(`${APP}${url}`, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), cookie }, body: body ? JSON.stringify(body) : undefined });
  const set = r.headers.getSetCookie().map((s) => s.split(";")[0]);
  if (set.length) cookie = set.join("; ");
  return { status: r.status, body: await r.json().catch(() => null) };
}

/** 책임자로 들어간다. 손대지 않으면 몇 분 만에 잠기므로 볼 때마다 다시 들어간다. */
const me = { id: 0, pin: "482915" };
const enter = () => api("POST", "/api/pin/login", { userId: me.id, pin: me.pin });

async function update(to, o = {}) {
  feed.latest = to;
  feed.asked = [];
  const r = await pos(["update", "--yes"], o);
  await waitFor("앱이 다시 답하기", healthy, 60);
  return r;
}
const status = () => JSON.parse(fs.readFileSync(path.join(data, "updates", "status.json"), "utf8"));
async function settled(version, m) {
  eq(installed(), version, `${m}: 깔린 버전 ${version}`);
  eq(await service("FoodBankPOS"), "Running", `${m}: 앱 서비스가 돈다`);
  eq(await service("FoodBankPOS-PostgreSQL"), "Running", `${m}: DB 서비스가 돈다`);
  eq([await startType("FoodBankPOS"), await startType("FoodBankPOS-PostgreSQL")], ["Automatic", "Automatic"], `${m}: 두 서비스가 자동으로 시작한다`);
  eq(await resumeTask(), "0", `${m}: 이어서 하기 작업이 남지 않았다`);
  eq(fs.existsSync(path.join(updates, "resume.json")), false, `${m}: 이어서 하기 기록이 남지 않았다`);
  eq((await enter()).status, 200, `${m}: 쓰던 PIN으로 들어간다`);
  const { body } = await api("GET", "/api/admin/update");
  eq(body.current, version, `${m}: 화면의 지금 버전`);
  eq(body.running, false, `${m}: 화면에 진행 중으로 남지 않았다`);
  return body.run;
}

/** 터미널에서 업데이트하다 창을 닫은 것처럼 끊는다(설치 파일은 창과 따로라 계속 돈다). */
async function closeWindow(to, when) {
  feed.latest = to;
  const p = spawn(`"${posCmd}"`, ["update", "--yes"], { env: process.env, windowsHide: true, shell: true, stdio: "ignore" });
  for (const until = Date.now() + 300_000; !(await when()); await sleep(20)) if (Date.now() > until) throw new Error("끊을 때를 잡지 못했어요");
  await ps("Get-Process | Where-Object { $_.Name -like 'node-runner*' } | Stop-Process -Force");
  p.kill();
  eq(status().state, "running", "끊은 뒤 끝나지 않은 채 남았다");
}

/** 새 버전을 깔다가 전원이 나간 것처럼 모두 끊고, 다시 켠 것처럼 서비스와 부팅 작업을 돌린다. */
async function powerCut(to, phase) {
  feed.latest = to;
  const p = spawn(`"${posCmd}"`, ["update", "--yes"], { env: process.env, windowsHide: true, shell: true, stdio: "ignore" });
  const file = path.join(updates, "resume.json");
  const at = () => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8")).phase === phase && !fs.existsSync(path.join(root, "node", "node.exe"));
    } catch {
      return false;
    }
  };
  for (const until = Date.now() + 300_000; !at(); await sleep(20)) if (Date.now() > until) throw new Error("설치 파일이 이전 파일을 지우는 때를 잡지 못했어요");
  await ps("Get-Process | Where-Object { $_.Name -like 'node-runner*' -or $_.Name -like 'FoodBankPOS-Setup-*' } | Stop-Process -Force");
  p.kill();
  must(!(await healthy()), "끊은 뒤 앱이 답하지 않는다");
  must(!fs.existsSync(path.join(root, "node", "node.exe")) || installed() === null || !fs.existsSync(posCmd), "프로그램 파일이 지워지다 만 채다");
  // 부팅: 자동으로 켜지는 서비스들과 이어서 하기 작업이 함께 시작한다.
  await ps("Start-Service FoodBankPOS-PostgreSQL -ErrorAction SilentlyContinue; Start-Service FoodBankPOS -ErrorAction SilentlyContinue");
  await ps("Start-ScheduledTask -TaskName 'FoodBankPOS-UpdateResume'");
  await waitFor("이어서 하기 끝내기", () => !fs.existsSync(file), 300);
  await waitFor("앱이 다시 답하기", healthy, 120);
  await waitFor("업데이트 결과 남기기", () => status().state === "done", 60);
}

/** 화면이 받는 업데이트 결과. 잘 끝나 지금 버전이 됐을 때만 있고, reload면 옛 화면들이 스스로 새로 고친다. */
const updated = async () => (await api("GET", "/api/me")).body.updated ?? null;

/** 이 책임자에게 아직 보지 않은 것으로 나오는 버전들. */
const unseen = async () => (await api("GET", "/api/me/changes")).body.versions.filter((v) => v.isNew).map((v) => v.version);
/** 업데이트한 뒤 바뀐 점이 뜨고, 봤다고 하면 다시 뜨지 않는다. */
async function changesOnce(want) {
  await enter();
  eq([(await api("GET", "/api/me")).body.news, await unseen()], [true, want], "처음 들어오면 바뀐 점이 보인다(건너뛴 버전까지)");
  eq((await api("POST", "/api/me/changes/seen", { version: want[0] })).status, 200, "닫으면 본 것으로 적는다");
  eq([(await api("GET", "/api/me")).body.news, await unseen()], [false, []], "다시 들어와도 뜨지 않는다");
}

/** 공개된 앞 버전에서 이 저장소의 버전으로. */
async function fromReleased(base) {
  say(`\n■ 공개된 ${BASE}에서 화면의 단추로 ${REPO}까지`);
  feed.latest = REPO;
  await enter();
  const checked = await api("POST", "/api/admin/update/check", {});
  eq([checked.body.current, checked.body.latest, checked.body.newer, checked.body.mode], [BASE, REPO, true, "screen"], "새 버전이 보인다");
  eq((await api("POST", "/api/admin/update", {})).status, 202, "단추를 누르면 시작한다");
  await waitFor("새 버전이 깔리고 앱이 답하기", async () => installed() === REPO && (await healthy()), 420);
  await waitFor("업데이트 결과 남기기", () => status().state === "done", 60);
  const last = await settled(REPO, "올린 뒤");
  eq([last.ok, last.from, last.to], [true, BASE, REPO], "화면에 성공으로 보인다");
  await same(base, "자료와 설정이 그대로");
  await enter();
  eq((await api("POST", "/api/admin/update/check", {})).body.newer, false, "최신이라고 나온다");
  // 본 버전을 적기 전(1.0.0까지)부터 쓰던 책임자면 그 뒤의 것부터 뜬다.
  const written = [...fs.readFileSync(path.join(repo, "CHANGELOG.md"), "utf8").matchAll(/^## (\d+\.\d+\.\d+)\s*$/gm)].map((m) => m[1]);
  const want = written.filter((v) => newer(v, BASE) && newer(v, "1.0.0") && !newer(v, REPO));
  if (want.length) await changesOnce(want);
}

async function walk() {
  const { crt, close } = await serve();
  // 터미널의 pos update와 SYSTEM으로 도는 화면 업데이트가 모두 가짜 서버의 인증서를 믿게.
  process.env.NODE_EXTRA_CA_CERTS = crt;
  await ps(`[Environment]::SetEnvironmentVariable('NODE_EXTRA_CA_CERTS', '${crt}', 'Machine')`);
  try {
    say(`\n■ ${BASE} 설치와 가짜 자료`);
    const setup = path.join(work, `v${BASE}`, setupName(BASE));
    eq((await run(setup, ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"])).code, 0, "조용히 설치");
    must(fs.existsSync(path.join(updates, setupName(BASE))) && fs.existsSync(path.join(updates, `${setupName(BASE)}.sha256`)), "깐 설치 파일을 남겨 두었다");
    const backups = path.join(work, "backups");
    fs.mkdirSync(backups, { recursive: true });
    eq((await pos(["setup", "--name", "예시책임자", "--backup-dir", backups, "--service"])).code, 0, "처음 설정과 서비스 등록");
    // 가짜 자료: 시험 설치 표시를 붙인 설정으로만 들어간다.
    const testEnv = path.join(work, "test.env");
    fs.writeFileSync(testEnv, `${fs.readFileSync(envFile, "utf8")}\nPOS_TEST_INSTALL=1\n`);
    let demo = ["demo-data"];
    // 공개된 1.0.1까지는 예전 앱의 내보내기 모양으로 만들어 넣던 옛 명령뿐이다.
    if (mode === "released" && !newer(BASE, "1.0.1")) {
      const dir = path.join(work, "demo");
      eq((await pos(["legacy-fake", dir, "--demo"], { quiet: true })).code, 0, "합성 자료 만들기");
      demo = ["import-legacy", dir, "--demo", "--report", path.join(work, "demo.json")];
    }
    eq((await pos(demo, { input: "foodbank_pos\n", env: { POS_ENV_FILE: testEnv }, quiet: true })).code, 0, "합성 자료 넣기");
    fs.rmSync(testEnv);
    // 앱이 물어볼 곳을 가짜 서버로. 설정 파일은 이제부터 바뀌지 않아야 한다.
    fs.appendFileSync(envFile, `\nPOS_RELEASES_URL=http://127.0.0.1:${RELEASES}/latest\nPOS_DOWNLOAD_BASE=https://127.0.0.1:${DOWNLOADS}\nPOS_CHANGELOG_BASE=http://127.0.0.1:${RELEASES}\n`);
    await ps("Restart-Service FoodBankPOS");
    await waitFor("앱이 답하기", healthy);

    const c = new pg.Client({ connectionString: parseEnv(fs.readFileSync(envFile, "utf8")).DATABASE_URL });
    await c.connect();
    const manager = (await c.query("SELECT id FROM users WHERE role = 'manager' AND status = 'active' ORDER BY id LIMIT 1")).rows[0].id;
    const temp = /임시 PIN: (\d+)/.exec((await pos(["reset-pin", "--id", String(manager)], { quiet: true })).out)?.[1];
    must(temp, "책임자의 임시 PIN을 받았다");
    me.id = (await api("GET", "/api/pin/staff")).body.staff.find((s) => Number(s.id) === Number(manager)).id;
    eq((await api("POST", "/api/pin/login", { userId: me.id, pin: temp })).status, 200, "임시 PIN으로 들어가기");
    eq((await api("POST", "/api/me/pin", { current: temp, next: me.pin })).status, 200, "PIN 정하기");
    // 등록된 다른 PC: 바깥 주소(Tailscale)가 없어 화면으로는 등록하지 못한다. 등록된 줄을 바로 넣는다.
    await c.query("INSERT INTO devices(kind, name, status, public_key, key_id) VALUES ('shared', '예시 창구 PC', 'active', $1, $2)", ["예시 공개 키", "예시-key-id"]);
    const devices = (await c.query("SELECT count(*)::int AS n FROM devices")).rows[0].n;
    const counts = (await c.query("SELECT (SELECT count(*)::int FROM customers) AS customers, (SELECT count(*)::int FROM provisions) AS provisions, (SELECT count(*)::int FROM products) AS products")).rows[0];
    await c.end();
    must(devices >= 2 && counts.customers > 0 && counts.provisions > 0 && counts.products > 0, `자료가 있다: ${JSON.stringify({ devices, ...counts })}`);
    let base = await snapshot();
    if (mode === "released") return await fromReleased(base);
    eq((await api("GET", "/api/me")).body.news, false, "새로 설치했으면 바뀐 점이 뜨지 않는다");

    say("\n■ 내려받다 끊김, sha256이 다름, Windows가 막는 설치 파일: 앱을 멈추지 않는다");
    let pid = await appPid();
    for (const [fault, to, want] of [["cut", V.good, /받지 못해/], ["sha", V.good, /sha256이 맞지 않아요/], [null, V.blocked, /켜지 못하게 막았어요/]]) {
      feed.fault = fault;
      const r = await update(to);
      eq(r.code, 1, `${fault ?? "막힘"}: 실패로 끝난다`);
      must(want.test(r.out), `${fault ?? "막힘"}: 까닭을 알린다`);
      eq(await appPid(), pid, `${fault ?? "막힘"}: 앱은 계속 돌고 있었다`);
    }
    feed.fault = null;
    eq(fs.readdirSync(updates).filter((n) => n.endsWith(".part")), [], "받다 만 파일이 남지 않았다");
    await settled(BASE, "멈추지 않은 업데이트 뒤");
    await same(base, "자료와 설정이 그대로");

    say("\n■ DB 구조 변경이 실패: 이전 버전으로 되돌린다");
    eq((await update(V.badMigration)).code, 1, "실패로 끝난다");
    must(!feed.asked.some((u) => u.includes(BASE)), "되돌릴 설치 파일은 받지 않고 남겨 둔 것을 썼다");
    let last = await settled(BASE, "구조 변경 실패 뒤");
    say(`  화면의 결과: ${last.message}`);
    must(/DB를 바꾸지 못했어요.*이전 버전으로 되돌렸고/.test(last.message), "화면에 결과가 보인다");
    await same(base, "자료와 설정이 그대로");

    say("\n■ DB 구조까지 바꾼 새 버전이 켜지지 않음: 프로그램과 DB를 모두 되돌린다");
    eq((await update(V.noStart)).code, 1, "실패로 끝난다");
    last = await settled(BASE, "켜지지 않은 버전 뒤");
    say(`  화면의 결과: ${last.message}`);
    must(/켜지지 않았어요.*이전 버전으로 되돌렸고/.test(last.message), "화면에 결과가 보인다");
    await same(base, "자료와 설정이 그대로");

    say("\n■ 화면에서 「모든 PC 자동 새로고침」을 켜고 눌렀는데 되돌려짐: 새로 고치라는 표시가 남지 않는다");
    feed.latest = V.badMigration;
    await enter();
    const before = await api("GET", "/api/admin/update/before?screen=ci-walk-screen");
    eq([before.status, Array.isArray(before.body.pcs), before.body.waiting], [200, true, 0], "시작하기 전에 쓰는 PC와 기다리는 고객을 볼 수 있다");
    const doomed = await api("POST", "/api/admin/update", { reload: true });
    eq([doomed.status, doomed.body.run?.reload], [202, true], "고른 것을 진행 기록에 적는다");
    await waitFor("되돌리고 결과 남기기", () => status().state === "done", 420);
    await waitFor("앱이 다시 답하기", healthy, 60);
    last = await settled(BASE, "화면에서 누른 것이 되돌려진 뒤");
    eq([last.ok, await updated()], [false, null], "되돌렸으면 화면들이 새로 고치지 않는다");
    await same(base, "자료와 설정이 그대로");

    say("\n■ 깔기 전에 창을 닫음: 앱이 멈춘 채 남고, pos update를 다시 하면 켜진다");
    const journal = path.join(updates, "resume.json");
    await closeWindow(V.noStart, async () => !(await healthy()));
    must(!fs.existsSync(journal), "아직 깔기 전이다");
    const again = await update(BASE);
    eq(again.code, 0, "새 버전이 없다고 하고 끝난다");
    must(/앱을 다시 켜요/.test(again.out), "앱을 다시 켰다고 알린다");
    await settled(BASE, "깔기 전에 닫은 뒤");
    await same(base, "자료와 설정이 그대로");

    say("\n■ 까는 도중에 창을 닫음: pos update를 다시 하면 그것부터 끝낸다");
    await closeWindow(V.badMigration, () => fs.existsSync(journal) && !fs.existsSync(path.join(root, "node", "node.exe")));
    await waitFor("혼자 도는 설치 파일이 끝나기", async () => (await ps("@(Get-Process | Where-Object { $_.Name -like 'FoodBankPOS-Setup-*' }).Count")) === "0", 300);
    must(!(await healthy()) && fs.existsSync(journal), "앱은 꺼져 있고 기록이 남아 있다");
    eq((await update(V.badMigration)).code, 1, "구조 변경이 실패하는 버전이라 실패로 끝난다");
    last = await settled(BASE, "까는 도중에 닫은 뒤");
    say(`  화면의 결과: ${last.message}`);
    await same(base, "자료와 설정이 그대로");

    say("\n■ 되돌리는 도중에 PC가 꺼짐: 다시 켜면 이전 버전으로 마저 되돌린다");
    await powerCut(V.noStart, "revert");
    last = await settled(BASE, "되돌리다 꺼진 뒤");
    say(`  화면의 결과: ${last.message}`);
    await same(base, "자료와 설정이 그대로");

    say("\n■ 새 버전을 까는 도중에 PC가 꺼짐: 다시 켜면 새 버전으로 마저 올린다");
    await powerCut(V.good, "install");
    last = await settled(V.good, "깔다가 꺼진 뒤");
    eq([last.ok, last.from, last.to], [true, BASE, V.good], "화면에 성공으로 보인다");
    eq(await updated(), { to: V.good, reload: false }, "터미널에서 올렸으면 다른 화면은 단추만 보인다(앞에서 켠 것이 이어지지 않는다)");
    await same(base, "자료와 설정이 그대로");

    say("\n■ 책임자 화면의 단추로 업데이트");
    feed.latest = V.good2;
    await enter();
    const checked = await api("POST", "/api/admin/update/check", {});
    eq([checked.body.latest, checked.body.newer, checked.body.mode], [V.good2, true, "screen"], "새 버전이 보인다");
    eq(checked.body.notes?.map((n) => n.version), versionsTo(V.good2).filter((v) => v !== V.good), "바뀌는 점은 지금 버전 뒤의 것이 모두 보인다");
    base = await snapshot();
    pid = await appPid();
    const started = await api("POST", "/api/admin/update", { reload: true });
    eq([started.status, started.body.run?.state, started.body.running], [202, "queued", true], "단추를 누르면 시작한다");
    eq((await api("POST", "/api/admin/update", {})).status, 409, "두 번 눌러도 한 번만 한다");
    const t0 = Date.now();
    let down = 0;
    let poked = false;
    for (const until = t0 + 420_000; Date.now() < until; await sleep(500)) {
      // 까는 중에 다른 직원이 Windows에 들어와도(이어서 하기 작업이 돌아도) 방해하지 않는다.
      if (!poked && fs.existsSync(journal)) {
        poked = true;
        await ps("Start-ScheduledTask -TaskName 'FoodBankPOS-UpdateResume'");
      }
      const ok = await healthy();
      if (!ok && !down) down = Date.now();
      if (ok && down && installed() === V.good2) break;
    }
    say(`  누른 뒤 ${Math.round((down - t0) / 1000)}초에 멈췄고, ${Math.round((Date.now() - down) / 1000)}초 동안 앱을 쓸 수 없었다`);
    await waitFor("업데이트 결과 남기기", () => status().state === "done", 60);
    await waitFor("앱이 다시 답하기", healthy, 60);
    last = await settled(V.good2, "화면으로 업데이트한 뒤");
    eq([last.ok, last.from, last.to], [true, V.good, V.good2], "화면에 성공으로 보인다");
    eq([status().reload, await updated()], [true, { to: V.good2, reload: true }], "켠 것이 앱이 다시 켜진 뒤에도 남아 화면들이 새로 고친다");
    must((await appPid()) !== pid, "새 버전의 앱이 돈다");
    await same(base, "자료와 설정이 그대로");

    await changesOnce(versionsTo(V.good2));
    await same(base, "바뀐 점을 봐도 자료와 설정이 그대로");

    must(poked, "까는 중에 이어서 하기 작업을 한 번 돌려 봤다");

    say("\n■ 이어서 하기 기록이 깨짐: 있는 앱을 켜고 그만둔다");
    await ps("Stop-Service FoodBankPOS-PostgreSQL -Force; Set-Service FoodBankPOS -StartupType Disabled; Set-Service FoodBankPOS-PostgreSQL -StartupType Disabled");
    fs.writeFileSync(journal, '{"phase":');
    eq((await run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(updates, "resume.ps1")])).code, 1, "이어서 하지 않는다");
    fs.rmSync(journal);
    await waitFor("앱이 다시 답하기", healthy, 120);
    await settled(V.good2, "기록이 깨진 뒤");
    await same(base, "자료와 설정이 그대로");

    say("\n■ 백업과 남은 파일");
    const kept = fs.readdirSync(backups).sort();
    say(kept.map((n) => `  ${n}`).join("\n"));
    must(kept.length >= 6 && kept.every((n) => /^foodbank-pos-update-\d{8}-\d{4}(-\d+)?\.posbak$/.test(n)), "업데이트마다 백업이 하나 이상 있다");
    eq((await pos(["backup"], { quiet: true })).code, 0, "쓰던 백업 암호로 새 버전이 백업한다");
    say(fs.readdirSync(updates).map((n) => `  updates\\${n}`).join("\n"));
    say("\n모두 의도대로예요.");
  } finally {
    await ps("[Environment]::SetEnvironmentVariable('NODE_EXTRA_CA_CERTS', $null, 'Machine')");
    close();
  }
}

if (process.platform !== "win32") {
  console.error("Windows에서만 돌아요.");
  process.exit(2);
}
if (mode === "build") build();
else {
  await walk().catch((e) => {
    console.error(`\n실패: ${e.stack ?? e}`);
    const logs = path.join(data, "logs");
    for (const n of fs.existsSync(logs) ? fs.readdirSync(logs) : []) {
      console.log(`\n── ${n}`);
      console.log(fs.readFileSync(path.join(logs, n), "utf8").split("\n").slice(-60).join("\n"));
    }
    process.exitCode = 1;
  });
  process.exit(process.exitCode ?? 0);
}

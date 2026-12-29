import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { DNS_PAGE, isYes, LEFT_INSTALL, LEFT_SIGNIN, MACHINES_PAGE, parseAcSeconds, prepareMainPc, type MainPcDeps } from "../src/ops/main-pc.js";
import { runSetup, type SetupDeps } from "../src/ops/setup.js";
import { exeInstall, powershell, spawnRunner, type Runner } from "../src/ops/system.js";
import { TAILSCALE_INSTALL_PS } from "../src/ops/tailscale-install.js";
import { defaultTailscaleBin } from "../src/tailscale/self.js";

/**
 * 메인 PC 쉬운 설치(#52). 실제 설치·로그인·네트워크는 하지 않는다. 이름·주소·계정은 모두 예시 값.
 * PowerShell이 필요한 시험은 Windows CI에서만 돈다.
 */

const HOST = "main-pc.example.ts.net";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-easy-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe("tailscale 실행 파일 찾기", () => {
  const file = "C:\\Program Files\\Tailscale\\tailscale.exe";
  it("TAILSCALE_BIN → 설치 자리 → PATH. 방금 깔아 서비스의 PATH에 없어도 찾는다", () => {
    const env = { ProgramFiles: "C:\\Program Files" };
    assert.equal(defaultTailscaleBin({ ...env, TAILSCALE_BIN: "D:\\ts.exe" }, "win32", () => true), "D:\\ts.exe");
    assert.equal(defaultTailscaleBin(env, "win32", (f) => f === file), file);
    assert.equal(defaultTailscaleBin(env, "win32", () => false), "tailscale");
    assert.equal(defaultTailscaleBin(env, "linux", () => true), "tailscale");
  });
});

/** 가짜 메인 PC. 콘솔 페이지에서 할 일은 done 답을 받을 때 된 것으로 바꾼다. */
function fakeMainPc(init: Partial<{ installed: boolean; installCode: number; state: string; dns: boolean; https: boolean; keyExpiry: string; ac: number; hibernate: string; busy: boolean; consoleWorks: boolean; upFails: boolean; login: boolean; yes: string }> = {}) {
  const w = { installed: true, installCode: 0, state: "Running", dns: true, https: true, keyExpiry: "", ac: 0, hibernate: "ok", busy: false, consoleWorks: true, upFails: false, login: true, yes: "y", ...init };
  const calls: string[] = [];
  const asked: string[] = [];
  const out: string[] = [];
  let page = "";
  let signedIn = false;
  const run: Runner = async (cmd, args) => {
    const ok = (stdout = "", code = 0) => ({ code, stdout, stderr: "" });
    if (cmd === "powershell.exe") {
      calls.push("install");
      if (w.installCode === 0) w.installed = true;
      return ok("", w.installCode);
    }
    calls.push(`${cmd} ${args.join(" ")}`);
    if (cmd === "explorer.exe") {
      page = args[0]!;
      if (w.login && page.startsWith("https://login.tailscale.com/a/")) signedIn = true;
      return ok("", 1);
    }
    if (args[0] === "/query") {
      if (args[3] === "HIBERNATEIDLE" && w.hibernate === "none") return ok("", 1);
      const hex = `0x${w.ac.toString(16).padStart(8, "0")}`;
      return ok(`  최소: 0x00000000\n  최대: 0xffffffff\n  증가: 0x00000001\n  현재 AC 전원 설정 색인: ${hex}\n  현재 DC 전원 설정 색인: 0x00000384\n`);
    }
    if (args[0] === "/change") w.ac = 0;
    return ok();
  };
  const deps: MainPcDeps = {
    run,
    log: (m) => out.push(m),
    ask: async (q) => {
      asked.push(q);
      if (/다 했으면/.test(q)) {
        if (w.consoleWorks && page === DNS_PAGE) w.dns = w.https = true;
        if (w.consoleWorks && page === MACHINES_PAGE) w.keyExpiry = "";
        return "";
      }
      return /y를/.test(q) ? w.yes : "";
    },
    findTailscale: () => (w.installed ? "C:\\ts\\tailscale.exe" : null),
    exec: () => async (args) => {
      calls.push(`ts ${args[0]}${args[0] === "status" ? "" : ` ${args.slice(1).join(" ")}`}`.trim());
      const r = (code: number, stdout = "", stderr = "") => ({ code, stdout, stderr });
      if (w.busy) return r(1, "", "Tailscale already in use by EXAMPLE\\staff");
      if (args[0] === "status") {
        if (signedIn) w.state = "Running";
        const running = w.state === "Running";
        return r(0, JSON.stringify({
          BackendState: w.state,
          AuthURL: running ? "" : "https://login.tailscale.com/a/abc123",
          CurrentTailnet: { MagicDNSEnabled: w.dns },
          CertDomains: w.https ? [HOST] : null,
          User: { "7": { LoginName: "office@example.com" } },
          Self: { UserID: 7, TailscaleIPs: ["100.64.0.7"], DNSName: w.dns ? `${HOST}.` : "", ...(w.keyExpiry ? { KeyExpiry: w.keyExpiry } : {}) },
        }));
      }
      if (args[0] === "up" && w.upFails && args.includes("--unattended")) return r(1, "", "Error: changing settings via 'tailscale up' requires mentioning all\nnon-default flags.");
      return r(0);
    },
    sleep: async () => undefined,
  };
  return { w, deps, calls, asked, out };
}

describe("메인 PC 준비 마법사", () => {
  it("다 된 PC에서는 아무것도 묻지 않고 바꾸지 않는다(Run unattended만 다시 켠다)", async () => {
    const t = fakeMainPc({ hibernate: "none" });
    assert.deepEqual(await prepareMainPc(t.deps), []);
    assert.deepEqual(t.asked, []);
    assert.ok(!t.calls.some((c) => c === "install" || c.includes("/change") || c.startsWith("explorer") || c.startsWith("ts up")));
    assert.deepEqual(t.calls.filter((c) => c.startsWith("ts set")), ["ts set --unattended=true"]);
  });

  it("새 PC: 절전 끄기 → 설치 → 로그인 → unattended → DNS 페이지 → 만료 끄기 페이지", async () => {
    const t = fakeMainPc({ installed: false, state: "NeedsLogin", dns: false, https: false, keyExpiry: "2027-06-20T00:00:00Z", ac: 1800 });
    assert.deepEqual(await prepareMainPc(t.deps), []);
    const seq = t.calls.filter((c) => !c.startsWith("ts status") && !c.includes("/query"));
    assert.deepEqual(seq, [
      "powercfg.exe /change standby-timeout-ac 0",
      "powercfg.exe /change hibernate-timeout-ac 0",
      "install",
      "ts up --unattended --timeout=10m",
      "explorer.exe https://login.tailscale.com/a/abc123",
      "ts set --unattended=true",
      `explorer.exe ${DNS_PAGE}`,
      `explorer.exe ${MACHINES_PAGE}`,
    ]);
    assert.match(t.out.join("\n"), /2027-06-20에 로그인이 풀려/);
  });

  it("y라고 하지 않으면 절전을 바꾸지 않고 설치도 하지 않는다", async () => {
    const t = fakeMainPc({ installed: false, ac: 1800, yes: "" });
    const left = await prepareMainPc(t.deps);
    assert.equal(left.length, 2);
    assert.ok(!t.calls.some((c) => c === "install" || c.includes("/change")));
  });

  it("서명이 다르면 설치에서 멈추고 개발자에게 알리라고 한다", async () => {
    const t = fakeMainPc({ installed: false, installCode: 10 });
    assert.deepEqual(await prepareMainPc(t.deps), [LEFT_INSTALL]);
    assert.match(t.out.join("\n"), /서명과 달라/);
    assert.ok(!t.calls.some((c) => c.startsWith("ts ")));
  });

  it("예전 설정 때문에 up --unattended가 거절되면 설정을 바꾸지 않는 up으로 다시 한다", async () => {
    const t = fakeMainPc({ state: "NeedsLogin", upFails: true });
    assert.deepEqual(await prepareMainPc(t.deps), []);
    assert.deepEqual(t.calls.filter((c) => c.startsWith("ts up")), ["ts up --unattended --timeout=10m", "ts up --timeout=10m"]);
  });

  it("로그인이 끝나지 않으면 기다리다 남은 일로 돌려준다", async () => {
    const t = fakeMainPc({ state: "NeedsLogin", login: false });
    assert.deepEqual(await prepareMainPc(t.deps), [LEFT_SIGNIN]);
  });

  it("다른 Windows 계정이 Tailscale을 쓰고 있으면 로그인 창을 띄우지 않고 알린다", async () => {
    const t = fakeMainPc({ busy: true });
    assert.deepEqual(await prepareMainPc(t.deps), [LEFT_SIGNIN]);
    assert.match(t.out.join("\n"), /다른 Windows 계정/);
    assert.ok(!t.calls.some((c) => c.startsWith("ts up")));
  });

  it("콘솔에서 켜지 않았으면 몇 번 다시 보고 남은 일로 돌려준다(끝없이 묻지 않는다)", async () => {
    const t = fakeMainPc({ https: false, keyExpiry: "2027-06-20T00:00:00Z", consoleWorks: false });
    const left = await prepareMainPc(t.deps);
    assert.equal(left.length, 2);
    assert.match(left[0]!, /HTTPS 인증서/);
    assert.match(left[1]!, /만료 끄기/);
    assert.ok(t.asked.length <= 8);
  });

  it("네는 y·ㅛ만, 그냥 Enter는 아니요. 절전 값은 전원 연결 쪽을 읽는다", () => {
    for (const y of ["y", "Y ", "ㅛ", "네"]) assert.ok(isYes(y));
    for (const n of ["", "n", "yy", "ㅜ"]) assert.ok(!isYes(n));
    assert.equal(parseAcSeconds("a: 0x00000000\nb: 0xffffffff\nAC: 0x00000708\nDC: 0x00000384"), 1800);
    assert.equal(parseAcSeconds("오류"), null);
  });
});

describe("pos prepare·setup은 물어볼 창이 없으면 바꾸지 않는다", () => {
  it("pos setup은 설치할 수 있는 PC인지 본 뒤에 마법사를 부르고, 이미 설정된 PC에서는 부르지 않는다", async () => {
    const g = exeInstall(path.join(tmp, "FoodBankPOS"));
    for (const f of [path.join(g.pgBin, "pg_ctl.exe"), g.node, g.cli]) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, "fake");
    }
    let prepared = 0;
    const deps: SetupDeps = {
      run: async () => ({ code: 0, stdout: "True", stderr: "" }),
      log: () => undefined,
      err: () => undefined,
      platform: "win32",
      env: { POS_DATA_DIR: path.join(tmp, "data") },
      ask: null,
      portInUse: async () => false,
      provision: async () => undefined,
      prepareApp: async () => undefined,
      now: () => new Date(),
      prepare: async () => void prepared++,
      install: g,
    };
    // 책임자 계정이 없어 마법사 다음에서 멈춘다.
    assert.equal(await runSetup({}, deps), 2);
    assert.equal(prepared, 1);
    // 마법사를 주지 않으면(비대화형) 그냥 지나간다.
    assert.equal(await runSetup({}, { ...deps, prepare: undefined }), 2);
    fs.mkdirSync(path.join(tmp, "data"));
    fs.writeFileSync(path.join(tmp, "data", "pos.env"), "");
    assert.equal(await runSetup({}, deps), 1);
    assert.equal(prepared, 1);
  });

  it("비대화형 pos prepare는 코드 2로 끝난다", () => {
    const r = spawnSync(process.execPath, ["--import", "tsx", path.join("src", "cli.ts"), "prepare"], { encoding: "utf8", input: "y\ny\n", timeout: 60_000 });
    assert.equal(r.status, 2, r.stderr);
  });
});

const WIN = process.platform === "win32" ? false : "Windows PowerShell 5.1이 필요해요(Windows CI에서 돈다)";

/** 5.1의 기본 모듈 경로를 쓰게 PowerShell 7 쪽 값을 뺀다. */
function psEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  return { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== "psmodulepath")), ...extra };
}

function runPs(script: string, env: Record<string, string> = {}) {
  const file = path.join(tmp, "test.ps1");
  // 5.1은 BOM이 없으면 .ps1을 CP949로 읽는다.
  fs.writeFileSync(file, `\ufeff$ErrorActionPreference = 'Stop'\n[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n${script}`);
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file], { encoding: "utf8", env: psEnv(env), timeout: 90_000 });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  return r.stdout;
}

/** 설치 스크립트의 함수만 불러온다. */
const LOAD_PS = `
. ([ScriptBlock]::Create([System.IO.File]::ReadAllText($env:INST_FILE, [System.Text.Encoding]::UTF8)))
`;
function instFile(): string {
  const file = path.join(tmp, "install.ps1");
  fs.writeFileSync(file, TAILSCALE_INSTALL_PS);
  return file;
}

describe("PowerShell(Windows)", { skip: WIN }, () => {
  it("설치 스크립트에 구문 오류가 없다", () => {
    runPs(
      `
$tokens = $null; $errors = $null
$null = [System.Management.Automation.Language.Parser]::ParseInput([System.IO.File]::ReadAllText($env:INST_FILE, [System.Text.Encoding]::UTF8), [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw (($errors | ForEach-Object { [string]$_.Extent.StartLineNumber + ': ' + $_.Message }) -join '; ') }`,
      { INST_FILE: instFile() },
    );
  });

  it("설치 스크립트는 마법사가 넘기는 방식(-Command)으로도 그대로 읽힌다", async () => {
    const r = await powershell(spawnRunner, `$ErrorActionPreference = 'Stop'\n${TAILSCALE_INSTALL_PS}\nSelect-TailscaleMsi 'tailscale-setup-1.2.3-x86.msi' 'x86'\nexit 4`);
    assert.equal(r.code, 4, r.stderr);
    assert.equal(r.stdout.trim(), "tailscale-setup-1.2.3-x86.msi");
  });

  it("서명은 Tailscale Inc. 하나일 때만 받는다. MSI는 공식 목록에서 가장 새 것을 고른다", () => {
    const inst = instFile();
    const out = runPs(
      `${LOAD_PS}
'ms=' + (Test-TailscaleSignature (Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\\v1.0\\powershell.exe'))
'none=' + (Test-TailscaleSignature $env:INST_FILE)
$script:Status = 'Valid'
function Get-AuthenticodeSignature($LiteralPath) {
  $name = [System.Security.Cryptography.X509Certificates.X500DistinguishedName]::new($LiteralPath)
  [pscustomobject]@{ Status = $script:Status; SignerCertificate = [pscustomobject]@{ SubjectName = $name } }
}
'good=' + (Test-TailscaleSignature 'CN=Tailscale Inc., O=Tailscale Inc., L=Toronto, C=CA')
'other=' + (Test-TailscaleSignature 'CN=Tailscale Inc., O=Example Corp, C=CA')
'trick=' + (Test-TailscaleSignature 'CN="x, O=Tailscale Inc.", O=Example Corp, C=CA')
'two=' + (Test-TailscaleSignature 'CN=x, O=Tailscale Inc., O=Example Corp, C=CA')
$script:Status = 'HashMismatch'
'broken=' + (Test-TailscaleSignature 'CN=Tailscale Inc., O=Tailscale Inc., C=CA')
$page = 'tailscale-setup-1.9.0-amd64.msi tailscale-setup-1.10.2-amd64.msi tailscale-setup-1.99.0-x86.msi tailscale-setup-1.80.0.exe'
'msi=' + (Select-TailscaleMsi $page 'amd64')
'nomsi=' + (Select-TailscaleMsi $page 'arm64')`,
      { INST_FILE: inst },
    );
    assert.deepEqual(out.trim().split(/\r?\n/), ["ms=False", "none=False", "good=True", "other=False", "trick=False", "two=False", "broken=False", "msi=tailscale-setup-1.10.2-amd64.msi", "nomsi="]);
  });
});

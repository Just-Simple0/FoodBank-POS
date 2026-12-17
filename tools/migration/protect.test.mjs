// node --test tools/migration/protect.test.mjs (Windows 권한은 PowerShell을 흉내 낸 가짜로 순서만 본다)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PROTECT_PS, prepareOutDir } from "./protect.mjs";

const base = () => fs.mkdtempSync(path.join(os.tmpdir(), "export-"));

test("아직 없는 폴더만 만들고, 이 계정만 열 수 있게 한다", { skip: process.platform === "win32" }, () => {
  const dir = path.join(base(), "out");
  prepareOutDir(dir);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  // 이미 있는 폴더(비어 있어도)와 위 폴더가 없는 경로는 받지 않는다.
  assert.throws(() => prepareOutDir(dir), /이미 있는 폴더/);
  assert.throws(() => prepareOutDir(path.join(base(), "없음", "out")), /위 폴더가 없어요/);
});

test("Windows: 권한을 막은 뒤에만 쓰고, 막지 못하면 만든 빈 폴더를 지우고 멈춘다", () => {
  const ok = path.join(base(), "ok");
  const calls = [];
  prepareOutDir(ok, { platform: "win32", powershell: (script, target) => calls.push([script, target]) });
  assert.deepEqual(calls, [[PROTECT_PS, ok]]);
  assert.ok(fs.existsSync(ok));

  const bad = path.join(base(), "bad");
  assert.throws(
    () => prepareOutDir(bad, { platform: "win32", powershell: () => { throw new Error("unexpected rule"); } }),
    /막지 못해 멈췄어요/,
  );
  assert.equal(fs.existsSync(bad), false);
});

test("Windows 권한 스크립트는 물려받는 권한을 끊고 세 계정만 허용하는지 확인한다", () => {
  assert.match(PROTECT_PS, /SetAccessRuleProtection\(\$true, \$false\)/);
  assert.match(PROTECT_PS, /AreAccessRulesProtected/);
  assert.match(PROTECT_PS, /unexpected rule/);
  assert.doesNotMatch(PROTECT_PS, /S-1-5-32-545|S-1-1-0|S-1-5-11/); // Users, Everyone, Authenticated Users
});

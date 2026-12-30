// 설명서가 원본과 맞는지(manual.mjs) 시험. node --test tools/release/manual.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { manualProblems, sourceHash } from "./manual.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

test("저장소의 두 설명서가 지금 원본으로 만든 것이다", () => {
  assert.deepEqual(manualProblems(root), []);
  for (const name of ["staff.pdf", "manager.pdf"]) assert.equal(fs.readFileSync(path.join(root, "docs", "manual", name)).subarray(0, 5).toString(), "%PDF-");
});

test("글이나 그림을 고치고 다시 만들지 않으면 알아챈다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-manual-"));
  try {
    fs.cpSync(path.join(root, "tools", "manual"), path.join(tmp, "tools", "manual"), { recursive: true, filter: (p) => !/[\\/](out|__pycache__)$/.test(p) });
    const font = path.join("web", "src", "fonts", "asta-sans");
    fs.cpSync(path.join(root, font), path.join(tmp, font), { recursive: true });
    fs.cpSync(path.join(root, "docs", "manual"), path.join(tmp, "docs", "manual"), { recursive: true });
    assert.deepEqual(manualProblems(tmp), []);
    const dir = path.join(tmp, "tools", "manual");
    const before = sourceHash(tmp);
    fs.writeFileSync(path.join(dir, "shot", "zz.jpg"), "가짜 그림");
    assert.notEqual(sourceHash(tmp), before);
    fs.rmSync(path.join(dir, "shot", "zz.jpg"));
    assert.equal(sourceHash(tmp), before);
    fs.appendFileSync(path.join(tmp, font, "index.css"), "\n");
    assert.notEqual(sourceHash(tmp), before);
    fs.appendFileSync(path.join(dir, "content.py"), "\n");
    fs.appendFileSync(path.join(tmp, "docs", "manual", "staff.pdf"), " ");
    assert.match(manualProblems(tmp).join("\n"), /다시 만들지 않았어요[\s\S]*staff\.pdf이 manual\.json과/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("이번 버전의 설명서가 아니면 릴리스가 멈춘다", () => {
  const { version } = JSON.parse(read("docs/manual/manual.json"));
  assert.deepEqual(manualProblems(root, version), []);
  assert.match(manualProblems(root, "99.0.0")[0], /이번 버전은 99\.0\.0/);
  assert.match(read(".github/workflows/release.yml"), /^ {6}- run: node tools\/release\/manual\.mjs$/m);
});

test("앱 묶음에 두 설명서가 들어가고, 깔아 본 PC에서도 있는지 본다", () => {
  const pack = read("tools/release/package.mjs");
  for (const name of ["staff.pdf", "manager.pdf"]) {
    assert.match(pack, new RegExp(`for \\(const name of \\[[^\\]]*"${name}"[^\\]]*\\]\\) add\\(\`docs/manual/`));
    assert.match(pack, new RegExp(`"docs/manual/${name}"[^\\]]*\\]\\) \\{`));
    assert.ok(read(".github/workflows/ci.yml").includes(`'app\\docs\\manual\\${name}'`));
  }
});

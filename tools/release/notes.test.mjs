// 릴리스 설명(notes.mjs) 시험. node --test tools/release/notes.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { releaseNotes } from "./notes.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const TEXT = "# 바뀐 점\n\n## 1.0.10\n\n### 모두에게\n\n- 열째\n\n## 1.0.1\n\n### 모두에게\n\n- **첫째** <b>글</b>\n\n### 책임자에게만\n\n- 둘째\n\n## 1.0.0\n\n- 처음\n";

test("그 버전의 글만 적힌 그대로 꺼내고 설치 안내를 붙인다", () => {
  const n = releaseNotes(TEXT, "1.0.1");
  assert.ok(n.startsWith("### 모두에게\n\n- **첫째** <b>글</b>\n\n### 책임자에게만\n\n- 둘째\n\n설치·업데이트 방법은"), n);
  assert.doesNotMatch(n, /열째|처음/);
});

test("그 버전의 글이 없거나 비어 있으면 실패한다", () => {
  assert.throws(() => releaseNotes(TEXT, "1.0.2"), /1\.0\.2의 글이 없어요/);
  assert.throws(() => releaseNotes("## 1.0.2\n\n### 모두에게\n\n## 1.0.1\n- 있음\n", "1.0.2"), /적은 것이 없어요/);
});

test("지금 버전의 글이 있고, 릴리스가 이 글을 설명으로 쓴다", () => {
  const out = execFileSync(process.execPath, [path.join(root, "tools", "release", "notes.mjs")], { encoding: "utf8" });
  assert.match(out, /^- \S/m);
  assert.match(read(".github/workflows/release.yml"), /notes\.mjs > .*notes\.md[\s\S]*--notes-file .*notes\.md/);
});

test("앱 묶음에 바뀐 점이 함께 들어간다", () => {
  assert.match(read("tools/release/package.mjs"), /add\("CHANGELOG\.md"/);
});

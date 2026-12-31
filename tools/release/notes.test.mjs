// 릴리스 노트(notes.mjs) 시험. node --test tools/release/notes.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkChangelog, releaseNotes } from "./notes.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const { version } = JSON.parse(read("server/package.json"));
const NOTE = "# FoodBank POS 1.0.2\n\n한 줄 요약이에요.\n\n## 🛡️ 실수를 막아 줘요\n\n- **알림**: 알려 줘요. `책임자` (#7)\n\n## 🔧 고쳤어요\n\n- 안 되던 문제 (#8)\n";

test("적은 글 뒤에 그 버전의 업데이트와 설치 방법을 붙인다", () => {
  const n = releaseNotes(NOTE.replace(/\n/g, "\r\n"), "1.0.2");
  assert.ok(n.startsWith(`${NOTE.trim()}\n\n## 업데이트 방법\n`), n);
  assert.match(n, /`FoodBankPOS-Setup-1\.0\.2\.exe`/);
  assert.match(n, /\/blob\/v1\.0\.2\/docs\/install\.md\)/);
});

test("릴리스 노트가 없거나 모양이 틀리면 어느 파일인지 알리고 실패한다", () => {
  const bad = (text, why) => assert.throws(() => releaseNotes(text, "1.0.2"), (e) => e.message.startsWith("docs/releases/1.0.2.md: ") && why.test(e.message), String(why));
  bad(undefined, /없거나 비어/);
  bad(" \n", /없거나 비어/);
  bad(NOTE.replace("1.0.2", "1.0.1"), /첫 줄/);
  bad(NOTE.replace("한 줄 요약이에요.", ""), /한 줄 요약/);
  bad("# FoodBank POS 1.0.2\n\n요약\n", /묶음이 없어요/);
  bad(NOTE.replace("- 안 되던 문제 (#8)", ""), /고쳤어요」에 적은 것이 없어요/);
  bad(NOTE.replace("고쳤어요", "고친 것"), /정해 둔 묶음/);
  bad(read("docs/releases/template.md").replace("POS 버전", "POS 1.0.2"), /본보기의 글/);
  bad(NOTE.replace("한 줄 요약이에요.", read("docs/releases/template.md").split(/\r?\n/)[2]), /본보기의 글.*무엇을 좋게/);
  bad(NOTE.replace("#8", "#번호"), /본보기의 글/);
});

test("앱의 바뀐 점(CHANGELOG.md)에 그 버전의 글이 없거나 비어 있어도 실패한다", () => {
  const log = "# 바뀐 점\n\n## 1.0.10\n\n- 열째\n\n## 1.0.1\n\n### 모두에게\n\n- 첫째\n\n## 1.0.0\n\n### 모두에게\n";
  checkChangelog(log, "1.0.1");
  assert.throws(() => checkChangelog(log, "1.0.2"), /1\.0\.2의 글이 없어요/);
  assert.throws(() => checkChangelog(log, "1.0.0"), /적은 것이 없어요/);
});

test("지금 버전의 두 글이 있고, 릴리스가 릴리스 노트를 설명으로 쓴다", () => {
  const out = execFileSync(process.execPath, [path.join(root, "tools", "release", "notes.mjs")], { encoding: "utf8" });
  assert.ok(out.startsWith(`# FoodBank POS ${version}\n`), out);
  assert.match(read(".github/workflows/release.yml"), /notes\.mjs > .*notes\.md[\s\S]*--notes-file .*notes\.md/);
});

test("앱 묶음에는 바뀐 점만 들어가고 릴리스 노트는 들어가지 않는다", () => {
  assert.match(read("tools/release/package.mjs"), /add\("CHANGELOG\.md"/);
  assert.doesNotMatch(read("tools/release/package.mjs"), /docs\/releases/);
});

// 시험 PC는 이 파일로 새 버전을 찾는다. 버전만 올리고 잊으면 시험 PC에 새 버전이 뜨지 않는다.
test("시험 PC가 보는 버전(preview.json)이 이번 버전이다", () => {
  assert.equal(JSON.parse(read("packaging/windows/preview.json")).tag_name, `v${version}`, "packaging/windows/preview.json의 tag_name을 server/package.json의 버전에 맞추세요.");
});

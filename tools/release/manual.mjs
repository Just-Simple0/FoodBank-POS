// 설명서(docs/manual)가 원본(tools/manual)과 이번 버전에 맞는지 본다. 릴리스가 부른다.
//
//   node tools/release/manual.mjs
//
// PDF는 CI에서 만들 수 없어 저장소에 넣어 둔다. 대신 만들 때 적은 원본의 지문(manual.json)과 지금 원본을 견준다.
// 맞지 않으면 `python3 tools/manual/build.py`로 다시 만든다(tools/manual/README.md).

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const sha = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

/** 원본의 지문. tools/manual/build.py의 source()와 같은 방법이다. */
export function sourceHash(repo) {
  const dir = path.join(repo, "tools", "manual");
  const font = path.join(repo, "web", "src", "fonts", "asta-sans");
  const files = new Map([
    ...["build.py", "content.py", "pdf.py", "style.css", ...fs.readdirSync(path.join(dir, "shot")).map((n) => `shot/${n}`)].map((n) => [n, path.join(dir, n)]),
    ...["index.css", ...fs.readdirSync(path.join(font, "files")).map((n) => `files/${n}`)].map((n) => [`font/${n}`, path.join(font, n)]),
  ]);
  return createHash("sha256")
    .update([...files.keys()].sort().map((n) => `${n} ${sha(files.get(n))}\n`).join(""))
    .digest("hex");
}

/** 맞지 않는 것들. version을 주면 그 버전의 설명서인지도 본다. */
export function manualProblems(repo, version) {
  const docs = path.join(repo, "docs", "manual");
  const m = JSON.parse(fs.readFileSync(path.join(docs, "manual.json"), "utf8"));
  const out = [];
  if (m.source !== sourceHash(repo)) out.push("설명서의 원본(tools/manual)이나 글꼴을 고친 뒤 PDF를 다시 만들지 않았어요.");
  for (const name of ["staff.pdf", "manager.pdf"]) {
    const file = path.join(docs, name);
    if (!fs.existsSync(file) || sha(file) !== m.files?.[name]) out.push(`docs/manual/${name}이 manual.json과 맞지 않아요.`);
  }
  if (version !== undefined && m.version !== version) out.push(`설명서는 ${m.version}용인데 이번 버전은 ${version}이에요. 화면이 그대로여도 tools/manual/content.py의 VERSION을 맞추세요.`);
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "server", "package.json"), "utf8"));
  const problems = manualProblems(root, version);
  if (problems.length) {
    console.error(`${problems.join("\n")}\npython3 tools/manual/build.py로 다시 만들고 함께 커밋하세요(tools/manual/README.md).`);
    process.exit(1);
  }
  console.log(`설명서: ${version}에 맞아요.`);
}

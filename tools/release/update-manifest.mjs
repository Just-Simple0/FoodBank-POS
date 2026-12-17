// Scoop 매니페스트(bucket/pos.json)를 새 릴리스에 맞춘다. 릴리스를 공개한 뒤 실행하고, 바뀐 bucket/pos.json을 PR로 올린다.
//
//   node tools/release/update-manifest.mjs 0.2.0
//       ← release/foodbank-pos-0.2.0.zip.sha256(package.mjs가 만든 것)에서 hash를 읽는다
//   node tools/release/update-manifest.mjs 0.2.0 <sha256>
//       ← 공개된 릴리스의 .sha256 파일에 적힌 값을 직접 넣을 때
//
// pos update는 이 파일이 main에 올라간 뒤에야 새 버전을 받는다(scoop update가 이 저장소를 bucket으로 읽음).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const [version, given] = process.argv.slice(2);

function fail(msg) {
  console.error(`매니페스트 갱신 실패: ${msg}`);
  process.exit(1);
}

if (!version || !/^\d+\.\d+\.\d+$/.test(version)) fail("버전을 x.y.z로 적으세요. 예: node tools/release/update-manifest.mjs 0.2.0");
const serverVersion = JSON.parse(fs.readFileSync(path.join(root, "server", "package.json"), "utf8")).version;
if (serverVersion !== version) fail(`server/package.json의 버전(${serverVersion})과 다릅니다.`);

let hash = given;
if (!hash) {
  const file = path.join(root, "release", `foodbank-pos-${version}.zip.sha256`);
  if (!fs.existsSync(file)) fail(`${path.relative(root, file)}가 없어요. hash를 직접 적거나 package.mjs를 먼저 실행하세요.`);
  hash = fs.readFileSync(file, "utf8").trim().split(/\s+/)[0];
}
hash = hash.toLowerCase();
if (!/^[0-9a-f]{64}$/.test(hash)) fail(`sha256이 아니에요: ${hash}`);

// autoupdate 안의 $version·$url은 Scoop이 채우는 자리라 그대로 두고, 맨 위 version·url·hash만 채운다.
const manifest = JSON.parse(fs.readFileSync(path.join(root, "packaging", "scoop", "pos.template.json"), "utf8"));
manifest.version = version;
manifest.url = manifest.url.replaceAll("$version", version);
manifest.hash = hash;
if (!manifest.url.endsWith(`/v${version}/foodbank-pos-${version}.zip`)) fail("템플릿의 url이 이상해요.");
fs.mkdirSync(path.join(root, "bucket"), { recursive: true });
fs.writeFileSync(path.join(root, "bucket", "pos.json"), `${JSON.stringify(manifest, null, 4)}\n`);
console.log(`bucket/pos.json → ${version} (${hash})`);

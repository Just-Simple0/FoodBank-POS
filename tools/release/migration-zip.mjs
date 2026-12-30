// 예전 앱 자료 내보내기 도구를 메인 PC에서 풀기만 하면 되게 묶는다: release/FoodBankPOS-migration-<버전>.zip 과 .sha256
// 메인 PC에는 npm이 없으므로 필요한 패키지까지 넣는다. 돌릴 때는 설치된 앱의 node.exe를 쓴다(docs/move-day.md).
// 패키지는 모두 JavaScript라 어느 OS에서 묶어도 같다(아래에서 확인한다).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const src = path.join(root, "tools", "migration");
const out = path.join(root, "release");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "server", "package.json"), "utf8"));
const top = "tool";
const stage = path.join(out, "migration-stage");
const dir = path.join(stage, top);
const win = process.platform === "win32";

fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
for (const f of ["export.mjs", "encode.mjs", "protect.mjs", "package.json", "package-lock.json"]) fs.copyFileSync(path.join(src, f), path.join(dir, f));
// 패키지가 딸린 스크립트를 돌리지 않는다. 받은 파일은 package-lock.json의 해시와 맞아야 한다.
execFileSync("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: dir, stdio: "inherit", shell: win });

const native = fs.readdirSync(dir, { recursive: true }).filter((f) => /\.(node|dll|exe|so|dylib)$/i.test(f));
if (native.length) throw new Error(`특정 OS에서만 도는 파일이 들어 있어요: ${native.join(", ")}`);

const name = `FoodBankPOS-migration-${version}.zip`;
const zip = path.join(out, name);
fs.rmSync(zip, { force: true });
// Windows의 tar.exe(bsdtar)는 이름을 보고 zip으로 만든다.
if (win) execFileSync("tar.exe", ["-a", "-cf", zip, top], { cwd: stage, stdio: "inherit" });
else execFileSync("zip", ["-qr", zip, top], { cwd: stage, stdio: "inherit" });
const sha = createHash("sha256").update(fs.readFileSync(zip)).digest("hex");
fs.writeFileSync(`${zip}.sha256`, `${sha}  ${name}\n`);
fs.rmSync(stage, { recursive: true, force: true });
console.log(`${path.relative(root, zip)} (${(fs.statSync(zip).size / 1024 / 1024).toFixed(1)}MB)\nsha256 ${sha}`);

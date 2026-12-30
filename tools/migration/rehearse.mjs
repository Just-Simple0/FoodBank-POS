// 내보내기 연습: 가짜 자료를 이 PC의 Firestore 에뮬레이터에 넣고, export.mjs로 내보낸 것이 넣은 것과 같은지 견준다.
// 진짜 Firebase에는 절대 닿지 않는다(에뮬레이터 주소가 이 PC이고 프로젝트가 demo-로 시작할 때만 돈다).
//
//   $env:FIRESTORE_EMULATOR_HOST="127.0.0.1:8787"
//   node rehearse.mjs key <키 파일>             에뮬레이터에만 통하는 가짜 키를 만든다
//   node rehearse.mjs seed <가짜 내보내기 폴더>   pos legacy-fake가 만든 폴더를 넣는다
//   node rehearse.mjs compare <가짜 내보내기 폴더> <내보낸 폴더>
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { initializeApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { COLLECTIONS } from "./encode.mjs";

const PROJECT = "demo-foodbank";
if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "")) {
  console.error("FIRESTORE_EMULATOR_HOST가 이 PC(127.0.0.1:포트)가 아니라 멈췄어요. 연습은 에뮬레이터에서만 해요.");
  process.exit(2);
}
const [cmd, a, b] = process.argv.slice(2);

const read = (dir, name) => {
  const file = path.join(dir, `${name}.jsonl`);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
};
const decode = (v) => {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(decode);
  if (typeof v.__ts === "string") return Timestamp.fromDate(new Date(v.__ts));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decode(x)]));
};

if (cmd === "key" && a) {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  fs.writeFileSync(a, JSON.stringify({ type: "service_account", project_id: PROJECT, private_key: privateKey, client_email: `fake@${PROJECT}.iam.gserviceaccount.com`, token_uri: "http://127.0.0.1:9/token" }), { flag: "wx", mode: 0o600 });
} else if (cmd === "seed" && a) {
  initializeApp({ projectId: PROJECT });
  const db = getFirestore();
  let n = 0;
  for (const c of COLLECTIONS) {
    const docs = read(a, c);
    for (let i = 0; i < docs.length; i += 400) {
      const batch = db.batch();
      for (const { _id, _path, ...data } of docs.slice(i, i + 400)) batch.create(db.collection(c).doc(_id), decode(data));
      await batch.commit();
    }
    n += docs.length;
  }
  console.log(`에뮬레이터에 가짜 문서 ${n}개를 넣었어요.`);
} else if (cmd === "compare" && a && b) {
  // 같은 시각을 다르게 적은 것(…00Z와 …00.000Z)은 같게 본다.
  const same = (v) => {
    if (v === null || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map(same);
    if (typeof v.__ts === "string") return { __ts: new Date(v.__ts).toISOString() };
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, same(x)]));
  };
  const byId = (docs) => new Map(docs.map(({ _path, ...d }) => [d._id, same(d)]));
  let n = 0;
  for (const c of COLLECTIONS) {
    const want = byId(read(a, c));
    const got = byId(read(b, c));
    assert.deepStrictEqual([...got.keys()].sort(), [...want.keys()].sort(), `${c}: 문서 목록이 달라요`);
    for (const [id, d] of want) assert.deepStrictEqual(got.get(id), d, `${c}/${id}: 내용이 달라요`);
    n += want.size;
  }
  assert.ok(n > 0, "견줄 문서가 없어요");
  console.log(`내보낸 문서 ${n}개가 넣은 것과 모두 같아요.`);
} else {
  console.error("사용법: node rehearse.mjs key <파일> | seed <폴더> | compare <가짜 폴더> <내보낸 폴더>");
  process.exit(2);
}

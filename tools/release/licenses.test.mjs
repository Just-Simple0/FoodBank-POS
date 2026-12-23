import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { licenseFromReadme, npmLicensesText, readLicense } from "./licenses.mjs";

const pkg = (name, text, license = "MIT") => ({ name, version: "1.0.0", license, text });

test("같은 전문은 한 번만 쓰고 이름을 모은다", () => {
  const t = npmLicensesText([pkg("b", "MIT 가"), pkg("a", "MIT 가"), pkg("c", "ISC 나", "ISC"), pkg("a", "MIT 가")]);
  assert.match(t, /패키지 3개/);
  assert.equal(t.split("MIT 가").length, 2);
  assert.match(t, /a 1\.0\.0 \(MIT\)\nb 1\.0\.0 \(MIT\)\n/);
  assert.match(t, /c 1\.0\.0 \(ISC\)/);
});

test("전문이나 라이선스 이름이 없는 패키지가 있으면 이름을 대고 멈춘다", () => {
  assert.throws(() => npmLicensesText([pkg("a", "MIT"), pkg("없음", null)]), /없음@1\.0\.0/);
  assert.throws(() => npmLicensesText([pkg("이름없는라이선스", "글", null)]), /이름없는라이선스/);
});

test("README의 License 절은 저작권과 허락 글이 있을 때만 전문으로 본다", () => {
  assert.equal(licenseFromReadme("# x\n\n## License\n\nMIT\n"), null);
  assert.equal(licenseFromReadme("# x\n\n## 쓰기\n\nCopyright Permission"), null);
  assert.equal(licenseFromReadme("# x\n\n## license\n\nCopyright (c) 2014 A\n\nPermission is granted\n\n## 끝\n글"), "Copyright (c) 2014 A\n\nPermission is granted");
});

test("LICENSE와 NOTICE를 함께 읽고, 없으면 README에서 찾는다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-lic-"));
  try {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "x", version: "2.0.0", license: "MIT" }));
    assert.equal(readLicense(dir).text, null);
    fs.writeFileSync(path.join(dir, "README.md"), "## License\n\nCopyright A\nPermission is granted");
    assert.equal(readLicense(dir).text, "Copyright A\nPermission is granted");
    fs.writeFileSync(path.join(dir, "LICENSE"), "전문\r\n둘째 줄\r\n");
    fs.writeFileSync(path.join(dir, "NOTICE.txt"), "고지");
    assert.deepEqual(readLicense(dir), { name: "x", version: "2.0.0", license: "MIT", text: "전문\n둘째 줄\n\n고지" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

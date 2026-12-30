import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { fetchChangelog, MAX_CHANGELOG_BYTES, notesBetween, notesFor, parseChangelog } from "../src/changelog.js";
import { appNotes, appVersion } from "../src/version.js";

const TEXT = `# 바뀐 점

## 1.0.2

### 모두에게

- 셋째

## 1.0.1

### 모두에게

- **굵은 글**과 <img src=x onerror=alert(1)>, [눌러 보세요](https://example.com)
  이어 쓴 줄
* 별표로 적은 줄

### 책임자에게만

- 책임자만 볼 글

## 1.0.0

### 책임자에게만

- 처음 관리 글
`;

describe("바뀐 점 읽기", () => {
  it("버전마다 모두에게와 책임자에게만을 나누고, 모르는 표시는 글자 그대로 둔다", () => {
    const notes = parseChangelog(TEXT);
    assert.deepEqual(notes.map((n) => n.version), ["1.0.2", "1.0.1", "1.0.0"]);
    assert.deepEqual(notes[1], {
      version: "1.0.1",
      everyone: ["**굵은 글**과 <img src=x onerror=alert(1)>, [눌러 보세요](https://example.com) 이어 쓴 줄", "별표로 적은 줄"],
      managers: ["책임자만 볼 글"],
    });
  });

  it("Windows 줄 바꿈으로 받아도 같다", () => {
    assert.deepEqual(parseChangelog(TEXT.replaceAll("\n", "\r\n")), parseChangelog(TEXT));
  });

  it("누구에게 보일지 모르는 글은 책임자 쪽에 둔다", () => {
    const [n] = parseChangelog("## 1.0.1\n- 제목 없이 적은 줄\n### 관리자용\n- 잘못 적은 제목\n### 모두에게\n- 모두\n");
    assert.deepEqual([n!.everyone, n!.managers], [["모두"], ["제목 없이 적은 줄", "잘못 적은 제목"]]);
  });

  it("제목을 잘못 적어도 책임자용 글이 담당자 쪽에 붙지 않는다", () => {
    for (const head of ["###책임자에게만", "#### 책임자에게만", "# 책임자에게만"]) {
      const [n] = parseChangelog(`## 1.0.1\n### 모두에게\n- 모두\n${head}\n- 책임자만 볼 글\n`);
      assert.deepEqual([n!.everyone, n!.managers], [["모두"], ["책임자만 볼 글"]], head);
    }
  });

  it("줄 수와 길이를 제한하고 보이지 않는 글자를 뺀다", () => {
    const [n] = parseChangelog(`## 1.0.1\n### 모두에게\n- 거\u202e꾸로\u0007\n- ${"가".repeat(1000)}\n${"- 줄\n".repeat(200)}`);
    assert.equal(n!.everyone[0], "거꾸로");
    assert.equal(n!.everyone[1]!.length, 301);
    assert.equal(n!.everyone.length, 40);
  });

  it("여러 버전을 건너뛰면 그 사이의 글을 모두 고르고, 담당자에게는 책임자용을 주지 않는다", () => {
    const notes = parseChangelog(TEXT);
    assert.deepEqual(notesBetween(notes, "1.0.0", "1.0.2").map((n) => n.version), ["1.0.2", "1.0.1"]);
    assert.deepEqual(notesBetween(notes, "1.0.1", "1.0.2").map((n) => n.version), ["1.0.2"]);
    const staff = notesFor("staff", notes);
    assert.deepEqual(staff.map((n) => n.version), ["1.0.2", "1.0.1"]);
    assert.doesNotMatch(JSON.stringify(staff), /managers|책임자만/);
    assert.equal(notesFor("manager", notes).length, 3);
  });

  it("지금 버전의 글이 저장소에 있고, 담당자가 볼 글도 있다", () => {
    const mine = appNotes().find((n) => n.version === appVersion());
    assert.ok(mine, `CHANGELOG.md에 ${appVersion()}의 글을 적으세요.`);
    assert.ok(mine.everyone.length > 0);
  });
});

describe("새 버전의 바뀌는 점 받기", () => {
  async function serve(handler: http.RequestListener) {
    const s = http.createServer(handler);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    return { base: `http://127.0.0.1:${(s.address() as AddressInfo).port}/repo`, close: () => (s.closeAllConnections(), s.close()) };
  }

  it("그 버전의 태그에서 받는다", async () => {
    const asked: (string | undefined)[] = [];
    const s = await serve((req, res) => (asked.push(req.url), res.end(TEXT)));
    try {
      assert.equal((await fetchChangelog(fetch, "1.0.2", `${s.base}/`)).length, 3);
      assert.deepEqual(asked, ["/repo/v1.0.2/CHANGELOG.md"]);
      await assert.rejects(fetchChangelog(fetch, "../../1.0.2", s.base), /버전/);
    } finally {
      s.close();
    }
  });

  it("없거나 그 버전의 글이 없으면 실패하고, 너무 길면 앞만 읽는다", async () => {
    let body: string | null = null;
    const s = await serve((_req, res) => {
      if (body === null) res.statusCode = 404;
      res.end(body ?? "없어요");
    });
    try {
      await assert.rejects(fetchChangelog(fetch, "1.0.2", s.base), /404/);
      body = "## 1.0.1\n- 앞 버전만\n";
      await assert.rejects(fetchChangelog(fetch, "1.0.2", s.base), /1\.0\.2의 바뀌는 점이 없어요/);
      body = `${TEXT}\n## 0.9.0\n${"- 긴 글\n".repeat(MAX_CHANGELOG_BYTES)}`;
      assert.equal((await fetchChangelog(fetch, "1.0.2", s.base))[0]!.version, "1.0.2");
    } finally {
      s.close();
    }
  });
});

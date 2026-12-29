import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import type { RequestHandler } from "express";

/**
 * 답 줄이기. 다른 PC는 중계를 거쳐 느리게 받으므로 목록과 화면 파일을 줄여 보낸다. 외부 패키지 없이 node:zlib만 쓴다.
 */

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);
/** 이보다 작은 답은 줄여도 한 번에 가는 양이 같다. */
const MIN_BYTES = 1400;

/**
 * JSON 답을 줄여 보낸다. 걸어 둔 길에만 쓴다.
 * 비밀값이 담기는 답(등록 링크·번호, 기기 문제, PIN)이 있는 길에는 걸지 않는다: 한 답에 비밀값과 남이 넣은 값이 함께 있으면
 * 줄어든 크기로 비밀값을 짐작할 수 있다(BREACH).
 */
export function compressJson(): RequestHandler {
  return (req, res, next) => {
    const plain = res.json.bind(res);
    res.json = (body: unknown) => {
      const text = JSON.stringify(body);
      const how = text !== undefined && text.length >= MIN_BYTES && req.method !== "HEAD" ? req.acceptsEncodings(["br", "gzip"]) : false;
      res.vary("Accept-Encoding");
      if (!how) return plain(body);
      const packed = how === "br" ? brotli(text, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }) : gzip(text);
      packed.then(
        (buf) => {
          if (res.headersSent || res.destroyed) return;
          res.set("Content-Encoding", how).type("application/json").send(buf);
        },
        () => plain(body),
      );
      return res;
    };
    next();
  };
}

/** 빌드할 때 미리 줄여 둔 파일(<이름>.br)이 있으면 그것을 보낸다. 없거나 브라우저가 받지 못하면 그대로 넘긴다. */
export function precompressed(dir: string): RequestHandler {
  const ready = new Set(fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith(".br")) : []);
  return (req, res, next) => {
    const name = req.path.slice(1);
    if ((req.method !== "GET" && req.method !== "HEAD") || !ready.has(`${name}.br`)) {
      next();
      return;
    }
    res.vary("Accept-Encoding");
    if (req.acceptsEncodings(["br"]) !== "br") {
      next();
      return;
    }
    res.set({ "Content-Encoding": "br", "Cache-Control": "public, max-age=31536000, immutable" }).type(path.extname(name));
    // 종류와 캐시는 위에서 정했다(send는 이미 있는 값을 바꾸지 않는다).
    res.sendFile(`${name}.br`, { root: dir, cacheControl: false }, (err) => {
      if (!err || res.headersSent) return;
      for (const h of ["Content-Encoding", "Cache-Control", "Content-Type"]) res.removeHeader(h);
      next();
    });
  };
}

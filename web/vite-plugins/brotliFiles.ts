import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { Plugin } from "vite";

const PACKABLE = /\.(js|css|svg)$/;
/** 이보다 작은 파일은 줄여도 한 번에 가는 양이 같다. */
const MIN_BYTES = 1400;

/**
 * 빌드한 화면 파일 옆에 줄인 것(<이름>.br)을 함께 만든다. 서버(server/src/compress.ts)가 있으면 그것을 보낸다.
 * 요청이 올 때 줄이면 가장 센 단계를 쓸 수 없고 처음 여는 PC가 기다린다. 글꼴(woff2)은 이미 줄어 있어 빼놓는다.
 */
export function brotliFiles(): Plugin {
  return {
    name: "pos-brotli-files",
    apply: "build",
    writeBundle(options, bundle) {
      for (const name of Object.keys(bundle)) {
        if (!PACKABLE.test(name)) continue;
        const file = path.join(options.dir!, name);
        const raw = fs.readFileSync(file);
        if (raw.length < MIN_BYTES) continue;
        fs.writeFileSync(`${file}.br`, zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }));
      }
    },
  };
}

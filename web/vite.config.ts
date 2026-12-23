import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { textSizeCss } from "./vite-plugins/textSizeCss.ts";

// 개발 서버는 데모 서버(가짜 데이터, 127.0.0.1:3100)로 넘긴다. 실제 API(pos start)는 Tailscale serve를 거친
// 요청만 받으므로 개발 서버에서 바로 넘기면 신원 확인에서 막힌다. 다른 곳으로 넘기려면 POS_DEV_API를 정한다.
const devApi = process.env.POS_DEV_API ?? "http://127.0.0.1:3100";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // 화면의 px를 뿌리 글자 크기를 따르게 바꾼다(글자 크기 보통 · 크게).
  css: { postcss: { plugins: [textSizeCss()] } },
  server: {
    host: "127.0.0.1",
    // 실제 운영에서는 API 서버가 빌드 결과를 직접 내보낸다.
    proxy: { "/api": devApi, "/__demo": devApi },
  },
  build: {
    outDir: "dist",
    // 화면 코드 안에 원본 위치를 넣지 않는다.
    sourcemap: false,
    // 글꼴은 작은 조각도 파일로 둔다. CSP가 font-src 'self'라 data: 주소로 넣은 글꼴은 막힌다.
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    css: false,
    // 화면에 나오기를 기다리는 시간(src/test/setup.ts의 5초)보다 길게.
    testTimeout: 15_000,
  },
});

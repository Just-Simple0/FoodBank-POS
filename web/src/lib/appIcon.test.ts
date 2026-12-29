import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * 앱으로 설치했을 때(크롬·엣지의 앱 설치, iPad 홈 화면)의 이름과 아이콘.
 * 원본은 packaging/icon의 SVG이고 여기 PNG·ICO는 그것을 그린 결과다.
 */
const text = (path: string) => readFileSync(path, "utf8");
const manifest = JSON.parse(text("public/manifest.webmanifest"));
const html = text("index.html");

/** PNG 머리(IHDR)의 픽셀 크기와, 색 종류에 투명이 있는지. */
function png(path: string) {
  const b = readFileSync(path);
  expect(b.toString("latin1", 1, 4), path).toBe("PNG");
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), alpha: b[25] === 4 || b[25] === 6 };
}

describe("앱 아이콘과 manifest", () => {
  it("이름은 어디서나 FoodBank POS이고, 처음 여는 주소는 앱 주소다", () => {
    expect(manifest).toMatchObject({ name: "FoodBank POS", short_name: "FoodBank POS", id: "/", start_url: "/", scope: "/", display: "standalone", lang: "ko" });
    expect(html).toContain(`<meta name="apple-mobile-web-app-title" content="FoodBank POS" />`);
    expect(html).toContain("<title>FoodBank POS</title>");
  });

  it("창 색은 앱 바탕과 같다", () => {
    const bg = /--bg: (#\w+);/.exec(text("src/styles.css"))![1];
    expect([manifest.theme_color, manifest.background_color]).toEqual([bg, bg]);
  });

  it("192·512 아이콘이 보통 모양과 깎이는 모양(maskable)으로 있고, 적은 크기가 실제 픽셀과 같다", () => {
    const icons: { src: string; sizes: string; type: string; purpose: string }[] = manifest.icons;
    expect(icons.map((i) => `${i.purpose} ${i.sizes}`)).toEqual(["any 192x192", "any 512x512", "maskable 192x192", "maskable 512x512"]);
    for (const i of icons) {
      const p = png(`public${i.src}`);
      expect(`${p.width}x${p.height}`, i.src).toBe(i.sizes);
      expect(i.type).toBe("image/png");
      // 깎이는 모양에 투명한 곳이 있으면 안드로이드가 그 자리를 다른 색으로 채운다.
      expect(p.alpha, i.src).toBe(i.purpose === "any");
    }
  });

  it("iPad 홈 화면 아이콘은 180px이고 투명한 곳이 없다(투명하면 검게 나온다)", () => {
    expect(png("public/apple-touch-icon.png")).toEqual({ width: 180, height: 180, alpha: false });
  });

  it("index.html이 가리키는 파일이 모두 있다", () => {
    const hrefs = [...html.matchAll(/<link rel="([\w-]+)" href="\/([^"]+)"/g)].map((m) => [m[1], m[2]!] as const);
    expect(hrefs.map(([rel, file]) => `${rel} ${file}`)).toEqual(["icon favicon.ico", "icon favicon.svg", "apple-touch-icon apple-touch-icon.png", "manifest manifest.webmanifest"]);
    for (const [, file] of hrefs) expect(readFileSync(`public/${file}`).length, file).toBeGreaterThan(0);
  });
});

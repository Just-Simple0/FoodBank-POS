import fs from "node:fs/promises";
import path from "node:path";
import { Router } from "express";
import { HttpError } from "../errors.js";
import { requireAccess, requireManager, type AccessDeps } from "../gate.js";

const BOOKS = { staff: "담당자용", manager: "책임자용" } as const;

const missing = () => new HttpError(404, "MANUAL_MISSING", "설명서 파일이 없어요. 프로그램을 업데이트하면 다시 볼 수 있어요. 그래도 없으면 개발자에게 알려 주세요.");

/**
 * 앱에 함께 넣은 설명서(PDF). 담당자용은 모두, 책임자용은 책임자만.
 * - GET /<이름>      열 수 있는지와 파일의 주소. 화면이 새 탭으로 열기 전에 묻는다(새 탭은 기기 세션을 새로 받거나 까닭을 보일 수 없다)
 * - GET /<이름>.pdf  파일
 * dir: PDF가 있는 폴더. version: 받는 파일의 이름에 적을 지금 버전.
 */
export function manualsRouter(deps: AccessDeps, dir: string, version: string): Router {
  const r = Router();
  r.use(requireAccess(deps));

  for (const [name, who] of Object.entries(BOOKS)) {
    const guard = name === "manager" ? [requireManager()] : [];

    r.get(`/${name}`, ...guard, async (_req, res) => {
      await fs.access(path.join(dir, `${name}.pdf`)).catch(() => {
        throw missing();
      });
      res.json({ url: `/api/manuals/${name}.pdf` });
    });

    r.get(`/${name}.pdf`, ...guard, (_req, res, next) => {
      res.sendFile(
        `${name}.pdf`,
        {
          root: dir,
          // 보통의 답처럼 no-store로 둔다. 업데이트한 뒤에 앞 버전의 설명서가 열리지 않는다.
          cacheControl: false,
          // PDF 보기 화면이 나눠 받다가, 그사이 잠기거나 세션이 끝나 뒤쪽을 못 받는 일이 없게 한 번에 준다.
          acceptRanges: false,
          headers: {
            "Content-Type": "application/pdf",
            "Content-Disposition": `inline; filename="foodbank-pos-manual-${name}-${version}.pdf"; filename*=UTF-8''${encodeURIComponent(`FoodBank POS 설명서 ${who} ${version}.pdf`)}`,
            // 화면에 거는 object-src 'none'은 브라우저의 PDF 보기를 막을 수 있다. 이 파일은 우리가 만든 것이라 다른 화면에 끼우는 것만 막는다.
            "Content-Security-Policy": "frame-ancestors 'none'",
          },
        },
        (err) => {
          // 받다가 탭을 닫은 것은 잘못이 아니다.
          if (!err || res.headersSent || res.destroyed) return;
          next((err as NodeJS.ErrnoException).code === "ENOENT" ? missing() : err);
        },
      );
    });
  }
  return r;
}

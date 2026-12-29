import { Router } from "express";
import { z } from "zod";
import type { Pool } from "../db.js";
import { requireAccess, type AccessDeps } from "../gate.js";
import { list } from "../input.js";
import { myNotices, saveTodaySettings, TODAY_CARDS, TODAY_EXTRAS } from "../today.js";

const unique = (a: readonly string[]) => new Set(a).size === a.length;
const settingsBody = z
  .object({
    /** 여섯 카드를 빠짐없이 한 번씩. */
    order: list(z.enum(TODAY_CARDS), TODAY_CARDS.length, TODAY_CARDS.length).refine(unique, "카드가 겹쳐요."),
    extras: list(z.enum(TODAY_EXTRAS), 0, TODAY_EXTRAS.length).refine(unique, "카드가 겹쳐요."),
  })
  .partial()
  .refine((b) => b.order !== undefined || b.extras !== undefined, "바꿀 것이 없어요.");

/** 오늘 화면에서 나만의 것: 카드 자리·켠 카드 저장(#49)과 내 요청의 승인·거부 소식(#47). 읽을 때의 설정은 /api/dashboard에 함께 간다. */
export function myTodayRouter(pool: Pool, deps: AccessDeps): Router {
  const r = Router();

  r.put("/today", requireAccess(deps), async (req, res) => {
    res.json({ settings: await saveTodaySettings(pool, req.access!.user.id, settingsBody.parse(req.body)) });
  });

  r.get("/notifications", requireAccess(deps), async (req, res) => {
    res.json(await myNotices(pool, req.access!.user));
  });

  return r;
}

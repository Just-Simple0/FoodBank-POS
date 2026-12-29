import { Router, type Request } from "express";
import { z } from "zod";
import { applyCounterOps, checkSameStaff, counterOps, counterTag, readCounter } from "../counter-store.js";
import type { Pool } from "../db.js";
import { requireAccess, type AccessDeps } from "../gate.js";
import { rowIdText } from "../input.js";
import { productsTag } from "./products.js";

const pollQuery = z.object({
  /** 마지막에 받은 seen. 그대로면 목록 없이 답한다. */
  seen: z.string().max(64).optional(),
  /** 지금 담는 칸에 연 대기 고객 번호. 없으면 아무도 열지 않았다. */
  on: rowIdText.optional(),
});

/** 창구 함께 보기(counter-store.ts). 물품 제공을 하는 직원이면 누구나 쓴다. */
export function counterRouter(pool: Pool, deps: AccessDeps, now: () => Date): Router {
  const r = Router();
  r.use(requireAccess(deps));
  const { presence } = deps.hub;

  const me = (req: Request) => {
    const { user, device } = req.access!;
    return {
      user: { id: user.id, name: user.display_name },
      // 책임자가 지은 PC 이름. 화면에는 직원 이름이 나오고, 같은 직원이 두 PC를 쓸 때 어느 PC인지 가른다.
      device: { id: device.id, name: device.name },
      manager: user.role === "manager",
    };
  };

  async function view(req: Request, known?: string) {
    const { device, manager } = me(req);
    const at = now();
    const [state, products] = await Promise.all([readCounter(pool, manager, at), productsTag(pool)]);
    const seen = counterTag(state);
    const visible = new Set(state.visitors.filter((v) => v.info).map((v) => v.id));
    // products: 상품 목록의 지문. 달라졌을 때만 화면이 목록을 새로 받는다(GET /api/products/catalog).
    const head = { day: state.day, rev: state.rev, seen, products, presence: presence.others(device.id, visible, at) };
    return seen === known ? head : { ...head, visitors: state.visitors, ended: state.ended };
  }

  // 화면이 창구를 보는 동안 1.2초쯤마다 부른다. 읽기라 PIN 세션 시간을 늘리지 않는다.
  r.get("/", async (req, res) => {
    const q = pollQuery.parse(req.query);
    const { user, device } = me(req);
    presence.mark(device, user, q.on ?? null, now());
    res.json(await view(req, q.seen));
  });

  // 변경을 차례로 반영하고, 변경마다의 결과와 새 모습 전체를 돌려준다.
  r.post("/ops", async (req, res) => {
    const { ops, by, on } = counterOps.parse(req.body);
    const { user, device, manager } = me(req);
    checkSameStaff(by, user.id);
    if (on !== undefined) presence.mark(device, user, on, now());
    const results = await applyCounterOps(pool, { ...user, manager }, ops, now());
    res.json({ results, ...(await view(req)) });
  });

  return r;
}

import { Router } from "express";
import { z } from "zod";
import { audit } from "../access.js";
import type { Pool } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, requireManager, type AccessDeps } from "../gate.js";
import { beforeUpdate } from "../open-screens.js";
import { UpdateBusyError, UpdateChecker } from "../update-check.js";
import { inProgress } from "../update-status.js";

/**
 * 책임자 화면 업데이트 안내(설계 6장). 책임자만.
 * - GET  /update        지금 버전, 마지막으로 확인한 최신 버전, 마지막 업데이트 결과
 * - POST /update/check  지금 확인
 * - GET  /update/before 시작하기 전에 볼 것: 쓰고 있는 PC, 적다 만 것이 있는지, 창구에서 기다리는 고객 수. 막지는 않는다.
 * - POST /update        업데이트 시작(.exe로 설치한 메인 PC만). 별도 작업이 백업 → 새 버전 → 구조 변경 → 다시 시작을 하고, 앱은 잠깐 멈춘다.
 */
const beforeQuery = z.object({ screen: z.string().max(40).optional() });
/** reload: 끝나면 모든 PC의 화면도 새로 고침. 그 업데이트에만 쓴다. */
const startBody = z.object({ reload: z.boolean().default(false) });

export function adminUpdateRouter(pool: Pool, deps: AccessDeps, checker: UpdateChecker, now: () => Date): Router {
  const r = Router();
  r.use(requireAccess(deps), requireManager());
  // 진행 중: 화면에서 띄운 업데이트의 진행 기록이나, 화면·터미널 공통 잠금(터미널의 pos update 포함).
  const view = () => checker.view((s) => inProgress(s, now()) || checker.control.busy());

  r.get("/update", (_req, res) => {
    res.json(view());
  });

  r.post("/update/check", async (_req, res) => {
    await checker.check();
    // 누른 사람은 바뀌는 점까지 바로 보게 잠깐 기다린다(많아야 5초).
    await checker.loadNotes();
    res.json(view());
  });

  r.get("/update/before", async (req, res) => {
    const { screen } = beforeQuery.parse(req.query);
    res.json(await beforeUpdate(pool, deps.hub.screens, now(), { sessionId: req.access!.pin.id, screen }));
  });

  r.post("/update", async (req, res) => {
    const { reload } = startBody.parse(req.body);
    const c = checker.control;
    if (c.mode !== "screen") {
      throw new HttpError(409, "UPDATE_UNAVAILABLE", "이 PC는 설치 파일(.exe)로 깐 메인 PC가 아니라서 화면에서 업데이트할 수 없어요.");
    }
    const busy = () => new HttpError(409, "UPDATE_RUNNING", "업데이트가 이미 진행 중이에요(책임자 화면이나 메인 PC의 pos update).");
    if (inProgress(c.readStatus(), now()) || c.busy()) throw busy();
    // 눌렀을 때의 최신 버전으로 판단한다(하루 전 확인 결과에 기대지 않게).
    await checker.check();
    const v = view();
    if (!v.latest || v.checkError) throw new HttpError(502, "UPDATE_CHECK_FAILED", `새 버전을 확인하지 못했어요. ${v.checkError ?? ""}`.trim());
    if (!v.newer) throw new HttpError(409, "UPDATE_LATEST", "이미 최신 버전이에요.");
    const me = req.access!;
    try {
      await c.launch(v.latest, reload);
    } catch (e) {
      // 확인하는 사이 다른 쪽이 먼저 잠금을 잡았다: 아무것도 쓰지 않았다.
      if (e instanceof UpdateBusyError) throw busy();
      throw new HttpError(500, "UPDATE_LAUNCH_FAILED", `업데이트 작업을 띄우지 못했어요. 메인 PC의 관리자 PowerShell에서 pos update를 실행하세요. (${e instanceof Error ? e.message : String(e)})`);
    }
    await audit(pool, "update_started", me.user.tailscale_login, { from: c.current, to: v.latest, device_id: me.device.id });
    res.status(202).json(view());
  });

  return r;
}

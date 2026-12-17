import { Router } from "express";
import { audit } from "../access.js";
import type { Pool } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, requireManager, type AccessDeps } from "../gate.js";
import { UpdateChecker } from "../update-check.js";
import { inProgress } from "../update-status.js";

/**
 * 관리직 화면 업데이트 안내(설계 6장 2트랙). 관리직만.
 * - GET  /update        지금 버전, 마지막으로 확인한 최신 버전, 마지막 업데이트 결과
 * - POST /update/check  지금 확인
 * - POST /update        업데이트 시작(.exe 설치만). 별도 작업이 백업 → 새 버전 → 구조 변경 → 다시 시작을 하고, 앱은 잠깐 멈춘다.
 */
export function adminUpdateRouter(pool: Pool, deps: AccessDeps, checker: UpdateChecker, now: () => Date): Router {
  const r = Router();
  r.use(requireAccess(deps), requireManager());
  const view = () => checker.view((s) => inProgress(s, now()));

  r.get("/update", (_req, res) => {
    res.json(view());
  });

  r.post("/update/check", async (_req, res) => {
    await checker.check();
    res.json(view());
  });

  r.post("/update", async (req, res) => {
    const c = checker.control;
    if (c.mode !== "screen") {
      throw new HttpError(409, "UPDATE_TERMINAL", "이 서버 PC는 Scoop으로 설치해서, 서버 PC의 관리자 PowerShell에서 pos update로 업데이트해요.");
    }
    if (inProgress(c.readStatus(), now())) throw new HttpError(409, "UPDATE_RUNNING", "업데이트가 이미 진행 중이에요.");
    // 눌렀을 때의 최신 버전으로 판단한다(하루 전 확인 결과에 기대지 않게).
    await checker.check();
    const v = view();
    if (!v.latest || v.checkError) throw new HttpError(502, "UPDATE_CHECK_FAILED", `새 버전을 확인하지 못했어요. ${v.checkError ?? ""}`.trim());
    if (!v.newer) throw new HttpError(409, "UPDATE_LATEST", "이미 최신 버전이에요.");
    const me = req.access!;
    try {
      await c.launch(v.latest);
    } catch (e) {
      throw new HttpError(500, "UPDATE_LAUNCH_FAILED", `업데이트 작업을 띄우지 못했어요. 서버 PC의 관리자 PowerShell에서 pos update를 실행하세요. (${e instanceof Error ? e.message : String(e)})`);
    }
    await audit(pool, "update_started", me.user.tailscale_login, { from: c.current, to: v.latest, device_id: me.device.id });
    res.status(202).json(view());
  });

  return r;
}

import { Router } from "express";
import { z } from "zod";
import { notesBetween, notesFor, seenOf, type Note } from "../changelog.js";
import type { Queryable } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, type AccessDeps } from "../gate.js";
import { isNewer } from "../ops/update.js";

/** 지금 버전과, 앱에 함께 넣은 「바뀐 점」. */
export interface AppChanges {
  current: string;
  notes: Note[];
}

const seenBody = z.object({ version: z.string().regex(/^\d+\.\d+\.\d+$/) });

const lastSeen = async (db: Queryable, userId: number): Promise<string> => {
  const { rows } = await db.query<{ seen_version: string | null }>("SELECT seen_version FROM users WHERE id = $1", [userId]);
  return seenOf(rows[0]?.seen_version ?? null);
};

/** 아직 보지 않은 바뀐 점이 있는지. 화면이 1분마다 묻는 내 상태(/api/me)에 함께 간다. */
export async function hasNews(db: Queryable, app: AppChanges, user: { id: number; role: "staff" | "manager" }): Promise<boolean> {
  const mine = (after: string) => notesFor(user.role, notesBetween(app.notes, after, app.current)).length > 0;
  return mine(seenOf(null)) && mine(await lastSeen(db, user.id));
}

/**
 * 업데이트한 뒤의 「바뀐 점」(직원마다 한 번). 지금 버전까지의 글만 보이고, 책임자에게만 해당하는 글은 담당자에게 보내지 않는다.
 * - GET  /changes       지난 버전까지 모두. 아직 보지 않은 것은 isNew
 * - POST /changes/seen  그 버전까지 봤다고 적는다
 */
export function changesRouter(db: Queryable, deps: AccessDeps, app: AppChanges): Router {
  const r = Router();

  r.get("/changes", requireAccess(deps), async (req, res) => {
    const me = req.access!.user;
    const seen = await lastSeen(db, me.id);
    const notes = notesFor(me.role, app.notes.filter((n) => !isNewer(n.version, app.current)));
    res.json({ current: app.current, versions: notes.map((n) => ({ ...n, isNew: isNewer(n.version, seen) })) });
  });

  r.post("/changes/seen", requireAccess(deps), async (req, res) => {
    const { version } = seenBody.parse(req.body);
    if (isNewer(version, app.current)) throw new HttpError(400, "BAD_REQUEST", "아직 깔리지 않은 버전이에요.");
    const me = req.access!.user;
    if (isNewer(version, await lastSeen(db, me.id))) await db.query("UPDATE users SET seen_version = $2 WHERE id = $1", [me.id, version]);
    res.json({ ok: true });
  });

  return r;
}

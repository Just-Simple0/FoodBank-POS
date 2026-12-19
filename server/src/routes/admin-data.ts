import { Router } from "express";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { z } from "zod";
import { audit, notify } from "../access.js";
import {
  backupFileName,
  createEncryptor,
  DumpUnavailableError,
  MIN_PASSWORD,
  type DumpRun,
  type DumpSource,
} from "../backup.js";
import type { Pool } from "../db.js";
import { readSnapshot } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, requireManager, type AccessDeps } from "../gate.js";
import { dayKey, kstDate } from "../kst.js";
import {
  countOldRecords,
  cutoffDay,
  deleteOldCustomers,
  listOldCustomers,
  MAX_CUSTOMER_DELETE,
  PURGE_PHRASE,
  purgeOldRecords,
} from "../retention.js";
import { text } from "../text.js";
import { EXPORT_MAX } from "./stats.js";

/** 감사 로그 종류 묶음(화면의 "종류" 고르기). 옮겨 온 예전 로그는 "전체"에서만 보인다. */
export const AUDIT_GROUPS: Record<string, readonly string[]> = {
  accounts: [
    "user_first_access", "user_approved", "user_updated", "device_registered", "device_revoked", "device_unblocked", "manager_created_cli",
    "user_created_main_pc", "account_shared", "pin_login", "pin_failed", "pin_locked", "pin_lock", "pin_changed", "pin_reset", "pin_unlocked",
  ],
  approvals: ["approval_requested", "approval_approved", "approval_rejected", "approval_cancelled"],
  customers: ["customer_create", "customer_update", "customer_delete", "customer_import", "customer_export"],
  products: ["product_created", "product_updated", "product_deleted", "product_import", "category_policies_updated"],
  provisions: ["provision_created", "provision_exchanged", "provision_update", "provision_delete", "lifelove_cancel"],
  data: ["records_purged", "customers_purged", "backup_exported", "update_started"],
};

const AUDIT_PAGE = 50;
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), "날짜가 잘못됐어요.");
const auditQuery = z.object({
  group: z.enum(["all", ...Object.keys(AUDIT_GROUPS)] as [string, ...string[]]).default("all"),
  who: z.enum(["all", "actor", "target"]).default("all"),
  q: text().pipe(z.string().trim().max(100)).default(""),
  /** 이 id보다 앞선 것(더 보기). */
  before: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
});
const visitBackupQuery = z
  .object({ from: day, to: day })
  .refine((v) => v.from <= v.to, { message: "시작일이 끝일보다 늦어요.", path: ["to"] });
const purgeBody = z.object({ cutoff: day, confirm: z.string() });
const customerDeleteBody = z.object({
  cutoff: day,
  customers: z
    .array(z.object({ id: z.number().int().positive(), version: z.string().min(1).max(64) }))
    .min(1)
    .max(MAX_CUSTOMER_DELETE),
});
const backupBody = z.object({ password: z.string().min(MIN_PASSWORD, `암호는 ${MIN_PASSWORD}자 이상이어야 해요.`).max(200) });

/** LIKE에서 %, _, \를 글자 그대로 찾게. */
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export interface AdminDataOptions {
  /** 백업 내보내기에 쓸 pg_dump. 없으면 백업 내보내기는 503. */
  dump?: DumpSource;
  exportMax?: number;
  /** 내려받는 쪽이 이만큼 아무것도 받지 않으면 백업을 끊는다(멈춘 내려받기가 pg_dump를 붙잡지 않게). */
  backupStallMs?: number;
  logError?: (err: unknown) => void;
}

/**
 * 관리 화면(7단계): 탭 배지, 변동 카드, 감사 로그, 방문 기록 백업, 오래된 기록·고객 정리, 백업 내보내기.
 * 관리직만.
 */
export function adminDataRouter(pool: Pool, deps: AccessDeps, now: () => Date, opts: AdminDataOptions = {}): Router {
  const r = Router();
  r.use(requireAccess(deps), requireManager());
  const exportMax = opts.exportMax ?? EXPORT_MAX;

  // 탭 배지(예전 앱의 pending-summary).
  r.get("/summary", async (_req, res) => {
    const { rows } = await pool.query<{ users: number; approvals: number; notifications: number }>(
      `SELECT (SELECT count(*) FROM users WHERE status = 'pending')::int AS users,
              (SELECT count(*) FROM approvals WHERE status = 'pending')::int AS approvals,
              (SELECT count(*) FROM notifications WHERE resolved_at IS NULL)::int AS notifications`,
    );
    const s = rows[0]!;
    res.json({ pendingUsers: s.users, pendingApprovals: s.approvals, openNotifications: s.notifications });
  });

  // "오늘 변동"·"최근 7일 변동" 카드. 예전 앱의 역할·비활성·초기화·삭제 중 이 앱에 있는 것과 기기 해제·계정 승인.
  r.get("/counters", async (_req, res) => {
    const today = dayKey(kstDate(now()));
    const todayStart = new Date(`${today}T00:00:00+09:00`);
    const weekStart = new Date(todayStart.getTime() - 6 * 86_400_000);
    const count = (since: string) => `
      count(*) FILTER (WHERE created_at >= ${since} AND type = 'user_updated' AND data->'role'->>0 IS DISTINCT FROM data->'role'->>1)::int AS "${since === "$1" ? "t" : "w"}_roles",
      count(*) FILTER (WHERE created_at >= ${since} AND type = 'user_updated' AND data->'status'->>1 = 'disabled' AND data->'status'->>0 IS DISTINCT FROM 'disabled')::int AS "${since === "$1" ? "t" : "w"}_disabled",
      count(*) FILTER (WHERE created_at >= ${since} AND type = 'device_revoked')::int AS "${since === "$1" ? "t" : "w"}_devices",
      count(*) FILTER (WHERE created_at >= ${since} AND type = 'user_approved')::int AS "${since === "$1" ? "t" : "w"}_approved"`;
    const { rows } = await pool.query<Record<string, number>>(
      `SELECT ${count("$1")}, ${count("$2")} FROM audit_logs WHERE created_at >= $2`,
      [todayStart, weekStart],
    );
    const x = rows[0]!;
    const pick = (p: string) => ({ rolesChanged: x[`${p}_roles`]!, usersDisabled: x[`${p}_disabled`]!, devicesRevoked: x[`${p}_devices`]!, usersApproved: x[`${p}_approved`]! });
    res.json({ today: pick("t"), week: pick("w") });
  });

  // 감사 로그. 최근 것부터 50개씩, before로 더 보기.
  r.get("/audit-logs", async (req, res) => {
    const qy = auditQuery.parse(req.query);
    const params: unknown[] = [];
    const where: string[] = [];
    const p = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    if (qy.group !== "all") where.push(`l.type = ANY(${p(AUDIT_GROUPS[qy.group])}::text[])`);
    if (qy.before) where.push(`l.id < ${p(qy.before)}`);
    if (qy.q) {
      const like = p(`%${likeEscape(qy.q)}%`);
      const people = `SELECT id FROM users WHERE tailscale_login ILIKE ${like} OR display_name ILIKE ${like}`;
      const actor = `(l.actor ILIKE ${like} OR l.actor IN (SELECT tailscale_login FROM users WHERE display_name ILIKE ${like}))`;
      const target = `(l.data->>'user_id' IN (SELECT id::text FROM (${people}) t))`;
      where.push(qy.who === "actor" ? actor : qy.who === "target" ? target : `(${actor} OR ${target})`);
    }
    const { rows } = await pool.query<{
      id: number;
      type: string;
      actor: string | null;
      actor_name: string | null;
      created_at: Date;
      data: Record<string, unknown>;
      source: string;
      target_id: number | null;
      target_login: string | null;
      target_name: string | null;
    }>(
      `SELECT l.id, l.type, l.actor, a.display_name AS actor_name, l.created_at, l.data, l.source,
              t.id AS target_id, t.tailscale_login AS target_login, t.display_name AS target_name
         FROM audit_logs l
         LEFT JOIN users a ON a.tailscale_login = l.actor
         -- 옮겨 온 예전 로그의 user_id는 숫자가 아닐 수 있다. AND로 거르면 Postgres가 형 변환을 먼저 할 수 있어 CASE로 막는다.
         LEFT JOIN users t ON t.id = CASE WHEN l.data->>'user_id' ~ '^[0-9]{1,18}$' THEN (l.data->>'user_id')::bigint END
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY l.id DESC
        LIMIT ${AUDIT_PAGE + 1}`,
      params,
    );
    const page = rows.slice(0, AUDIT_PAGE);
    res.json({
      logs: page.map((l) => ({
        id: l.id,
        type: l.type,
        at: l.created_at,
        actor: l.actor,
        actorName: l.actor_name || null,
        target: l.target_id === null ? null : { id: l.target_id, login: l.target_login, name: l.target_name || null },
        data: l.data,
        source: l.source,
      })),
      next: rows.length > AUDIT_PAGE ? page[page.length - 1]!.id : null,
    });
  });

  // 방문 기록 백업(예전 앱의 데이터 관리 탭). 방문 한 건마다 한 줄. 끝일 포함.
  // 이용자ID는 고객 번호(지워진 고객은 지우기 전 번호, 옮겨 온 기록은 예전 앱 번호).
  r.get("/backup/visits", async (req, res) => {
    const { from, to } = visitBackupQuery.parse(req.query);
    const visits = await readSnapshot(pool, async (c) => {
      const { rows } = await c.query<{ visit_date: string; customer_id: number | null; customer_ref_id: string | null; legacy_customer_id: string | null; name: string | null }>(
        `SELECT v.visit_date, v.customer_id, COALESCE(v.customer_id, v.former_customer_id)::text AS customer_ref_id, v.legacy_customer_id, c.name
           FROM visits v LEFT JOIN customers c ON c.id = v.customer_id
          WHERE v.visit_date BETWEEN $1::date AND $2::date
          ORDER BY v.visit_date, c.name NULLS LAST, v.id
          LIMIT $3`,
        [from, to, exportMax + 1],
      );
      if (rows.length > exportMax) {
        throw new HttpError(413, "EXPORT_TOO_LARGE", `한 번에 ${exportMax.toLocaleString("ko-KR")}건까지 내려받을 수 있어요. 기간을 줄여 주세요.`);
      }
      return rows;
    });
    res.json({ visits: visits.map((v) => ({ day: v.visit_date, customerId: v.customer_id, customerRef: v.customer_ref_id ?? v.legacy_customer_id, name: v.name })) });
  });

  // 오래된 기록(3년) 건수 미리 보기와 지우기.
  r.get("/cleanup/records", async (_req, res) => {
    const cutoff = cutoffDay(now());
    res.json({ cutoff, counts: await countOldRecords(pool, cutoff), phrase: PURGE_PHRASE });
  });

  r.post("/cleanup/records", async (req, res) => {
    const body = purgeBody.parse(req.body);
    if (body.confirm !== PURGE_PHRASE) throw new HttpError(400, "CONFIRM_MISMATCH", "삭제 확인 문구가 일치하지 않아요.");
    const me = req.access!.user;
    const deleted = await purgeOldRecords(pool, body.cutoff, now(), { id: me.id, login: me.tailscale_login });
    res.json({ cutoff: body.cutoff, deleted });
  });

  // 오래된 비활성 고객 명단과 지우기.
  r.get("/cleanup/customers", async (_req, res) => {
    const cutoff = cutoffDay(now());
    res.json({ cutoff, ...(await listOldCustomers(pool, cutoff)) });
  });

  r.post("/cleanup/customers", async (req, res) => {
    const body = customerDeleteBody.parse(req.body);
    const me = req.access!.user;
    res.json(await deleteOldCustomers(pool, body.customers, body.cutoff, now(), { id: me.id, login: me.tailscale_login }));
  });

  // 백업 내보내기: 전체 DB를 정한 암호로 암호화한 한 파일. 한 번에 하나만.
  let busy = false;
  r.post("/backup/export", async (req, res) => {
    const { password } = backupBody.parse(req.body);
    if (!opts.dump) throw new HttpError(503, "BACKUP_UNAVAILABLE", "이 서버에는 백업 내보내기가 설정되지 않았어요.");
    if (busy) throw new HttpError(409, "BACKUP_BUSY", "다른 백업을 만드는 중이에요. 끝난 뒤 다시 시도하세요.");
    busy = true;
    const me = req.access!;
    let run: DumpRun | undefined;
    const stallMs = opts.backupStallMs ?? 5 * 60_000;
    // 받는 쪽이 끊거나 오래 멈추면 pg_dump를 끊고 기다림을 끝낸다(첫 출력 전이라도).
    let cancel: (err: Error) => void = () => undefined;
    const cancelled = new Promise<never>((_, reject) => (cancel = reject));
    cancelled.catch(() => undefined);
    const stop = (why: string) => {
      run?.kill();
      cancel(new Error(why));
    };
    const onStall = () => {
      stop("백업 내려받기가 멈춰 끊었어요.");
      res.destroy();
    };
    const onClose = () => {
      if (!res.writableFinished) stop("받는 쪽이 백업 내려받기를 끊었어요.");
    };
    // 내려받기를 멈추거나 PC가 잠들면 쓰기가 막혀 pg_dump의 긴 트랜잭션이 남는다. 일정 시간 오가는 게 없으면 끊는다.
    req.socket.setTimeout(stallMs);
    req.socket.on("timeout", onStall);
    res.on("close", onClose);
    try {
      const at = now();
      let size = 0;
      // 키를 먼저 만든다(오래 걸리는 일을 pg_dump 전에).
      let dumpDone: Promise<void> = Promise.resolve();
      const enc = await createEncryptor(password, () => dumpDone);
      run = opts.dump();
      dumpDone = run.done;
      dumpDone.catch(() => undefined);
      // pg_dump가 처음 무엇을 내놓거나 끝날 때까지 기다린다. 바로 실패하면(못 찾음·접속 실패) 오류 응답을 줄 수 있다.
      const stdout = run.stdout;
      const firstOutput = new Promise<void>((resolve, reject) => {
        const onReadable = () => {
          if (stdout.readableLength > 0) settle(null);
        };
        const settle = (err: unknown) => {
          // 'readable' 듣기를 떼야 뒤의 pipeline이 흐른다.
          stdout.off("readable", onReadable);
          if (err) reject(err);
          else resolve();
        };
        stdout.on("readable", onReadable);
        run!.done.then(() => settle(null), settle);
        cancelled.catch(settle);
      });
      await firstOutput.catch((err) => {
        opts.logError?.(err);
        throw err instanceof DumpUnavailableError
          ? new HttpError(503, "BACKUP_UNAVAILABLE", "메인 PC에서 pg_dump를 찾지 못했어요. 설치와 PG_DUMP_BIN 설정을 확인하세요.")
          : new HttpError(500, "BACKUP_FAILED", "백업을 만들지 못했어요. 메인 PC의 기록을 확인하세요.");
      });
      res.status(200).set({
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${backupFileName(at)}"`,
      });
      const count = new Transform({
        transform(chunk: Buffer, _e, cb) {
          size += chunk.length;
          cb(null, chunk);
        },
      });
      try {
        await Promise.race([Promise.all([pipeline(stdout, enc, count, res), run.done]), cancelled]);
      } catch (err) {
        // 응답을 보내기 시작했으니 끊는다(인증 태그가 없어 잘린 파일은 풀리지 않는다).
        run.kill();
        res.destroy();
        opts.logError?.(err);
        return;
      }
      await audit(pool, "backup_exported", me.user.tailscale_login, { size, device_id: me.device.id });
      await notify(pool, "backup_exported", { userId: me.user.id, size });
    } catch (err) {
      run?.kill();
      if (res.headersSent) {
        res.destroy();
        opts.logError?.(err);
        return;
      }
      throw err;
    } finally {
      req.socket.off("timeout", onStall);
      res.off("close", onClose);
      req.socket.setTimeout(0);
      busy = false;
    }
  });

  return r;
}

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
import { AUDIT_GROUPS, auditLogsByIds, auditSearch, LEGACY_LOG } from "../audit-view.js";
import { CLEANUP_KINDS, CLEANUP_PAGE, cleanupRows } from "../cleanup-rows.js";
import { clearPastCounter } from "../counter-store.js";
import { autoBackupStatus, changeBackupTime } from "../auto-backup.js";
import type { Pool } from "../db.js";
import { readSnapshot, withTx } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, requireManager, type AccessDeps } from "../gate.js";
import { list, rowId } from "../input.js";
import {
  countOldRecords,
  cutoffDay,
  laterCustomers,
  listOldCustomers,
  MAX_PURGE_CUSTOMERS,
  oldCustomerTargets,
  PURGE_PHRASE,
  purgeOldData,
} from "../retention.js";
import { stillManager } from "../still-manager.js";
import { text } from "../text.js";
import { EXPORT_MAX } from "./stats.js";

/** 감사 기록 한 쪽. */
const AUDIT_PAGE = 20;
/** 정리 판에 이름으로 먼저 보이는 고객 수. */
const CUSTOMER_PREVIEW = 12;
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), "날짜가 잘못됐어요.");
const auditQuery = z.object({
  group: z.enum(["all", "legacy", ...Object.keys(AUDIT_GROUPS)] as [string, ...string[]]).default("all"),
  who: z.enum(["all", "actor", "target"]).default("all"),
  q: text().pipe(z.string().trim().max(100)).default(""),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});
const visitBackupQuery = z
  .object({ from: day, to: day })
  .refine((v) => v.from <= v.to, { message: "시작일이 끝일보다 늦어요.", path: ["to"] });
const purgeBody = z.object({
  cutoff: day,
  confirm: z.string(),
  /** 화면이 본 지울 고객과 그때의 판. 예전 화면처럼 보내지 않으면 기록만 지운다. */
  customers: list(z.object({ id: rowId, version: z.string().min(1).max(64) }), 0, MAX_PURGE_CUSTOMERS).optional(),
});
const cleanupRowsQuery = z.object({ kind: z.enum(CLEANUP_KINDS), page: z.coerce.number().int().min(1).max(100_000).default(1) });
const backupBody = z.object({ password: z.string().min(MIN_PASSWORD, `암호는 ${MIN_PASSWORD}자 이상이어야 해요.`).max(200) });
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
/** from은 화면이 보던 시각. 그사이 다른 책임자가 바꿨으면 막는다. */
const backupTimeBody = z.object({ from: clock, at: clock });

export interface AdminDataOptions {
  /** 백업 내보내기에 쓸 pg_dump. 없으면 백업 내보내기는 503. */
  dump?: DumpSource;
  /** pos.env에 적힌 자동 백업 시각. 자동 백업을 설정하지 않은 서버면 없다. */
  autoBackupAt?: number | undefined;
  exportMax?: number;
  /** 내려받는 쪽이 이만큼 아무것도 받지 않으면 백업을 끊는다(멈춘 내려받기가 pg_dump를 붙잡지 않게). */
  backupStallMs?: number;
  logError?: (err: unknown) => void;
}

/**
 * 관리 화면(7단계): 탭 배지, 감사 기록, 방문 기록 백업, 오래된 기록·고객 정리, 자동 백업 시각, 백업 내보내기.
 * 책임자만.
 */
export function adminDataRouter(pool: Pool, deps: AccessDeps, now: () => Date, opts: AdminDataOptions = {}): Router {
  const r = Router();
  r.use(requireAccess(deps), requireManager());
  const exportMax = opts.exportMax ?? EXPORT_MAX;

  // 탭 배지(예전 앱의 pending-summary).
  r.get("/summary", async (_req, res) => {
    const { rows } = await pool.query<{ approvals: number; notifications: number }>(
      `SELECT (SELECT count(*) FROM approvals WHERE status = 'pending')::int AS approvals,
              (SELECT count(*) FROM notifications WHERE user_id IS NULL AND resolved_at IS NULL)::int AS notifications`,
    );
    const s = rows[0]!;
    res.json({ pendingApprovals: s.approvals, openNotifications: s.notifications });
  });

  // 감사 기록. 최근 것부터 20개씩 쪽으로.
  r.get("/audit-logs", async (req, res) => {
    const qy = auditQuery.parse(req.query);
    const params: unknown[] = [];
    const p = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    const where: string[] = [];
    if (qy.group === "legacy") where.push(LEGACY_LOG);
    else if (qy.group !== "all") where.push(`l.type = ANY(${p(AUDIT_GROUPS[qy.group])}::text[])`);
    if (qy.q) where.push(auditSearch(qy.q, qy.who, p));
    const cond = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const out = await readSnapshot(pool, async (c) => {
      const { rows: n } = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_logs l ${cond}`, params);
      const { rows } = await c.query<{ id: number }>(
        `SELECT l.id FROM audit_logs l ${cond} ORDER BY l.created_at DESC, l.id DESC LIMIT ${AUDIT_PAGE} OFFSET ${(qy.page - 1) * AUDIT_PAGE}`,
        params,
      );
      return { total: n[0]!.n, page: qy.page, pageSize: AUDIT_PAGE, logs: await auditLogsByIds(c, rows.map((x) => x.id)) };
    });
    res.json(out);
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
          ORDER BY v.visit_date, c.name COLLATE "C" NULLS LAST, v.id
          LIMIT $3`,
        [from, to, exportMax + 1],
      );
      if (rows.length > exportMax) {
        throw new HttpError(413, "EXPORT_TOO_LARGE", `한 번에 ${exportMax.toLocaleString("ko-KR")}건까지 내려받을 수 있어요. 기간을 줄여 주세요.`);
      }
      return rows;
    });
    await audit(pool, "visit_backup", req.access!.user.tailscale_login, { from, to, count: visits.length });
    res.json({ visits: visits.map((v) => ({ day: v.visit_date, customerId: v.customer_id, customerRef: v.customer_ref_id ?? v.legacy_customer_id, name: v.name })) });
  });

  // 3년 지난 기록 정리(#45): 기록 건수와 함께 지울 고객. targets는 정리할 때 그대로 돌려받아, 화면이 보지 못한 고객은 지우지 않는다.
  r.get("/cleanup/records", async (_req, res) => {
    const cutoff = cutoffDay(now());
    const out = await readSnapshot(pool, async (c) => ({
      counts: await countOldRecords(c, cutoff, await laterCustomers(c, cutoff)),
      targets: await oldCustomerTargets(c, cutoff),
      first: (await listOldCustomers(c, cutoff, CUSTOMER_PREVIEW)).customers,
    }));
    // total은 이번에 실제로 지울 수. 한 번에 다 못 지우면 남는 수를 more로 알린다.
    const targets = out.targets.slice(0, MAX_PURGE_CUSTOMERS);
    res.json({ cutoff, counts: out.counts, phrase: PURGE_PHRASE, customers: { total: targets.length, more: out.targets.length - targets.length, first: out.first, targets } });
  });

  // 지울 것을 종류마다 실제 줄로(읽기만).
  r.get("/cleanup/rows", async (req, res) => {
    const { kind, page } = cleanupRowsQuery.parse(req.query);
    const cutoff = cutoffDay(now());
    res.json({ cutoff, kind, page, pageSize: CLEANUP_PAGE, ...(await cleanupRows(pool, cutoff, kind, page)) });
  });

  r.post("/cleanup/records", async (req, res) => {
    const body = purgeBody.parse(req.body);
    if (body.confirm !== PURGE_PHRASE) throw new HttpError(400, "CONFIRM_MISMATCH", "삭제 확인 문구가 일치하지 않아요.");
    const me = req.access!.user;
    const out = await purgeOldData(pool, body.cutoff, body.customers, now(), { id: me.id, login: me.tailscale_login }, (c) => stillManager(c, req.access!, now()));
    res.json({ cutoff: body.cutoff, deleted: out.records, customers: out.customers });
  });

  // 매일 자동 백업(#106): 시각과 마지막 결과. 바꾼 시각은 다음 확인(10분 안)부터 쓴다.
  r.get("/backup/schedule", async (_req, res) => {
    res.json(await readSnapshot(pool, (c) => autoBackupStatus(c, now(), opts.autoBackupAt)));
  });

  r.put("/backup/schedule", async (req, res) => {
    const body = backupTimeBody.parse(req.body);
    const envAt = opts.autoBackupAt;
    if (envAt === undefined) throw new HttpError(503, "BACKUP_UNAVAILABLE", "메인 PC에 자동 백업이 설정되어 있지 않아요.");
    const out = await withTx(pool, async (c) => {
      const at = now();
      await stillManager(c, req.access!, at);
      const next = await changeBackupTime(c, req.access!.user.tailscale_login, body, at, envAt);
      return { ...(await autoBackupStatus(c, at, envAt)), next: next?.toISOString() ?? null };
    });
    res.json(out);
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
      // 창구의 지난 날 메모가 백업에 남지 않게. 지우지 못해도 백업은 한다.
      await clearPastCounter(pool, at).catch((err: unknown) => opts.logError?.(err));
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

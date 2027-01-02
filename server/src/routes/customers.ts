import express, { Router, type Request } from "express";
import { z } from "zod";
import { audit } from "../access.js";
import { assertNoBlocked, batchDone, batchRequestId, batchRows, MAX_BATCH, parseBatch, type BlockedRow } from "../batch.js";
import { chosungPattern, chosungSql } from "../chosung.js";
import {
  customerInput,
  diffFields,
  digestWithoutNote,
  FIELD_NAMES,
  fieldsOf,
  LIST_HIDDEN_FIELDS,
  listFields,
  NAME_NORM_SQL,
  nameNormSql,
  normalizeName,
  parseBirth,
  STATUSES,
  type Changes,
  type FieldName,
} from "../customer-data.js";
import { applyImport, assertApplicable, importBody, planImport, planView, stopView, sameSummary, summarySchema } from "../customer-import.js";
import {
  deleteCustomer,
  duplicateError,
  findDuplicates,
  insertCustomer,
  lockCustomer,
  notFound,
  requestApproval,
  sameCustomers,
  stale,
  updateCustomer,
  type CustomerWithVersion,
} from "../customer-store.js";
import type { Pool, Queryable } from "../db.js";
import { withTx } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, type AccessDeps } from "../gate.js";
import { idParam, list, rowId } from "../input.js";
import { dayKey, kstDate, monthRange, quarterKey } from "../kst.js";
import { escapeLike } from "./products.js";
import { text } from "../text.js";

export { NAME_NORM_SQL, normalizeName };

const LIST_PAGE_SIZE = 50;
/** 내보내기 한 번에 넣는 최대 줄 수. */
const EXPORT_LIMIT = 20000;
const SORTS = { name: 'c.name COLLATE "C"', birth: "c.birth", region1: 'c.region1 COLLATE "C"', lastVisit: "lv.last_visit" } as const;

const listQuery = z.object({
  q: text().pipe(z.string().trim().max(60)).default(""),
  /** 1이면 이름을 초성으로도 찾는다(고객 탭의 찾기 칸). 전체 찾기도 이 주소를 쓰는데 거기서는 초성으로 찾지 않는다(#104). */
  chosung: z.enum(["", "1"]).default(""),
  /** 책임자만. 빈 값은 모든 상태. 담당자는 늘 '지원'. */
  status: z.enum(["", ...STATUSES]).default(""),
  sort: z.enum(["name", "birth", "region1", "lastVisit"]).default("name"),
  dir: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  /** 맨 앞에 둘 고객 번호(쉼표로). 정렬과 상관없이 적힌 차례 그대로다. 방금 여러 명을 추가한 뒤 새 고객이 바로 보이게(#38). */
  first: z.string().regex(/^\d{1,15}(,\d{1,15}){0,49}$/).optional(),
});
const createBody = (today: () => string) => z.object({ customer: customerInput(today), allowDuplicate: z.boolean().default(false) });
const updateBody = (today: () => string) =>
  z.object({
    version: z.string().min(1).max(64),
    customer: customerInput(today, { emptyBirth: true }),
    allowDuplicate: z.boolean().default(false),
    /** 화면에서 고친 칸. 적혀 있으면 그 칸만 본다. */
    fields: list(z.enum(FIELD_NAMES as [FieldName, ...FieldName[]]), 1, FIELD_NAMES.length).optional(),
  });
/** seen: 점검에서 이미 본, 이름·생년월일이 같은 고객. 그사이 더 생겼으면 저장하지 않고 다시 보게 한다. */
const batchBody = z.object({
  requestId: batchRequestId,
  customers: batchRows,
  seen: list(list(rowId, 0, 1000), 0, MAX_BATCH).default([]),
});
/** 점검은 덜 적은 줄도 함께 보낸다(빈 칸·형식은 화면이 본다). */
const batchCheckBody = z.object({ customers: batchRows.pipe(z.array(z.object({ name: text().pipe(z.string().max(200)), birth: z.string().max(40) }))) });
const deleteBody = z.object({ version: z.string().min(1).max(64) });
/** 엑셀 올리기 본문(5,000줄)은 다른 요청보다 크게 받는다. 신원·권한 확인을 지난 뒤에만 읽는다. */
const importJson = express.json({ limit: "8mb" });
/** 파일 이름은 담당자의 승인 요청에 남겨 책임자가 어느 명단인지 알아보게 한다. */
const commitBody = importBody.extend({ expected: summarySchema, fileName: text().pipe(z.string().trim().max(200)).optional() });


const searchQuery = z.object({ q: text().pipe(z.string().trim().min(1).max(30)) });

interface CustomerRow {
  id: number;
  name: string;
  birth: string | null;
  gender: string | null;
  status: string;
  region1: string;
  phone_primary: string | null;
  note: string;
}

/** 이번 달(날짜 범위) 방문 가운데 가장 이른 날. 옛 기록은 방문표에만 있거나 제공표에만 있을 수 있어 둘 다 본다. 인자는 SQL 조각. */
const monthVisitSql = (customer: string, start: string, end: string) => `SELECT day FROM (
        SELECT visit_date AS day FROM visits WHERE customer_id = ${customer} AND visit_date >= ${start}::date AND visit_date < ${end}::date
        UNION ALL
        SELECT (provided_at AT TIME ZONE 'Asia/Seoul')::date FROM provisions
         WHERE customer_id = ${customer}
           AND provided_at >= (${start}::date)::timestamp AT TIME ZONE 'Asia/Seoul'
           AND provided_at <  (${end}::date)::timestamp AT TIME ZONE 'Asia/Seoul'
     ) v ORDER BY day LIMIT 1`;

/** 이번 달 방문(제공)한 날. 없으면 null. */
export async function monthVisit(db: Queryable, customerId: number, now: Date): Promise<string | null> {
  const { start, end } = monthRange(kstDate(now));
  const { rows } = await db.query<{ day: string }>(monthVisitSql("$1", "$2", "$3"), [customerId, start, end]);
  return rows[0]?.day ?? null;
}

/** 창구에 보일 고객 정보. GET /:id/provision-status의 답이고, 창구 대기(counter-store.ts)에도 이 모양 그대로 실린다. */
export interface ProvisionStatus {
  customer: ReturnType<typeof searchView> & { address: string; status: string; note: string };
  lastVisit: string | null;
  visitedThisMonth: string | null;
  lifeloveThisQuarter: boolean;
  quarter: string;
  lastProvision: { providedAt: string; total: number } | null;
}

/**
 * 창구에 보일 고객 정보: 인적 사항과 고객 비고, 이번 달 방문, 이번 분기 생명사랑, 지난 제공. 없는 고객은 결과에 없다.
 * 이용자구분·분류는 담당자에게 숨기는 열이라 싣지 않는다. 볼 수 있는 고객인지는 부르는 쪽이 본다(담당자는 지원 고객만).
 */
export async function provisionStatuses(db: Queryable, ids: readonly number[], at: Date): Promise<Map<number, ProvisionStatus>> {
  const kd = kstDate(at);
  const { start, end } = monthRange(kd);
  const quarter = quarterKey(kd);
  const { rows } = await db.query<
    CustomerRow & { address: string; last_visit: string | null; visited_on: string | null; lifelove: boolean; last_at: Date | null; last_total: string | null }
  >(
    `SELECT c.id, c.name, c.birth, c.gender, c.status, c.region1, c.address, c.phone_primary, c.note, lv.last_visit,
            (${monthVisitSql("c.id", "$2", "$3")}) AS visited_on,
            EXISTS (SELECT 1 FROM provisions p WHERE p.customer_id = c.id AND p.lifelove AND p.quarter_key = $4) AS lifelove,
            lp.provided_at AS last_at, lp.total AS last_total
       FROM customers c
       CROSS JOIN LATERAL (${LAST_VISIT_SQL}) lv
       LEFT JOIN LATERAL (SELECT provided_at, total FROM provisions p WHERE p.customer_id = c.id ORDER BY provided_at DESC LIMIT 1) lp ON true
      WHERE c.id = ANY($1::bigint[])`,
    [ids, start, end, quarter],
  );
  return new Map(
    rows.map((c) => [
      c.id,
      {
        customer: { ...searchView(c), address: c.address, status: c.status, note: c.note },
        lastVisit: c.last_visit,
        visitedThisMonth: c.visited_on,
        lifeloveThisQuarter: c.lifelove,
        quarter,
        lastProvision: c.last_at ? { providedAt: c.last_at.toISOString(), total: Number(c.last_total) } : null,
      },
    ]),
  );
}

export async function lifeloveInQuarter(db: Queryable, customerId: number, quarter: string): Promise<boolean> {
  const { rows } = await db.query("SELECT 1 FROM provisions WHERE customer_id = $1 AND lifelove AND quarter_key = $2 LIMIT 1", [
    customerId,
    quarter,
  ]);
  return rows.length > 0;
}

export function customersRouter(pool: Pool, deps: AccessDeps, now: () => Date): Router {
  const r = Router();
  r.use(requireAccess(deps));

  // 물품 제공용 고객 찾기: 지원 중인 고객만, 이름 앞부분으로(초성도 됨). 동명이인은 화면에서 생년월일·전화로 고른다.
  r.get("/search", async (req, res) => {
    const { q } = searchQuery.parse(req.query);
    const norm = normalizeName(q);
    if (!norm) {
      res.json({ customers: [] });
      return;
    }
    const initials = chosungPattern(q);
    const { rows } = await pool.query<CustomerRow>(
      `SELECT id, name, birth, gender, status, region1, phone_primary, note
         FROM customers
        WHERE status = '지원' AND (${NAME_NORM_SQL} LIKE $1 || '%'${initials ? ` OR ${chosungSql("name", "$3")}` : ""})
        ORDER BY ${NAME_NORM_SQL} = $2 DESC, name COLLATE "C", birth NULLS LAST, id
        LIMIT 20`,
      [escapeLike(norm), norm, ...(initials ? [`^${initials}`] : [])],
    );
    res.json({ customers: rows.map(searchView) });
  });

  // 제공 화면에 띄울 고객 정보와 이번 달 방문·이번 분기 생명사랑 여부.
  r.get("/:id/provision-status", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const s = (await provisionStatuses(pool, [id], now())).get(id);
    // 담당자는 지원 중인 고객만 본다(설계 3장).
    if (!s || (s.customer.status !== "지원" && req.access!.user.role !== "manager")) throw notFound();
    res.json(s);
  });

  const today = () => dayKey(kstDate(now()));
  const manager = (req: Request) => req.access!.user.role === "manager";
  const actor = (req: Request) => req.access!.user.tailscale_login;

  // 고객 목록. 검색어는 띄어쓰기로 나눠 모두 맞는 고객만(이름·행정구역·주소·비고, 숫자는 전화번호·생년월일).
  r.get("/", async (req, res) => {
    const qy = listQuery.parse(req.query);
    const { where, params } = listFilter(qy, manager(req) ? qy.status : "지원", manager(req));
    const order = `${SORTS[qy.sort]} ${qy.dir === "asc" ? "ASC" : "DESC"} NULLS LAST, c.name COLLATE "C", c.id`;
    params.push(LIST_PAGE_SIZE, (qy.page - 1) * LIST_PAGE_SIZE);
    const paging = `LIMIT $${params.length - 1} OFFSET $${params.length}`;
    const first = qy.first?.split(",").map(Number);
    const { rows } = await pool.query<ListRow>(
      `${listSql(where)} ORDER BY ${first ? `array_position($${params.length + 1}::bigint[], c.id) NULLS LAST, ` : ""}${order} ${paging}`,
      first ? [...params, first] : params,
    );
    const total = rows[0]?.total ?? (qy.page > 1 ? await countList(pool, where, params.slice(0, -2)) : 0);
    res.json({ customers: rows.map((c) => listView(c, manager(req))), total, page: qy.page, pageSize: LIST_PAGE_SIZE });
  });

  // 엑셀 내보내기용 전체 목록(화면이 파일을 만든다). 담당자는 숨기는 칸 없이. 감사 기록에는 건수만.
  r.get("/export", async (req, res) => {
    const qy = listQuery.parse(req.query);
    const { where, params } = listFilter(qy, manager(req) ? qy.status : "지원", manager(req));
    params.push(EXPORT_LIMIT + 1);
    const { rows } = await pool.query<ListRow>(`${listSql(where)} ORDER BY c.name COLLATE "C", c.birth NULLS LAST, c.id LIMIT $${params.length}`, params);
    if (rows.length > EXPORT_LIMIT) {
      throw new HttpError(400, "EXPORT_TOO_LARGE", `한 번에 ${EXPORT_LIMIT.toLocaleString("ko-KR")}명까지 내보낼 수 있어요. 찾는 조건으로 좁혀 주세요.`);
    }
    await audit(pool, "customer_export", actor(req), { count: rows.length });
    res.json({ customers: rows.map((c) => listView(c, manager(req))) });
  });

  // 엑셀 올리기 미리 보기: 새로 넣을 고객, 고칠 고객, 그대로인 고객, 오류 줄, 중단될 고객.
  r.post("/import/preview", importJson, async (req, res) => {
    const body = importBody.parse(req.body);
    const plan = await deps.hub.imports.run(() => planImport(pool, body.rows, body.mode, today(), { staff: !manager(req) }));
    res.json(planView(plan));
  });

  // 엑셀 올리기 반영. 미리 본 결과(expected)와 지금 결과가 다르면 다시 보게 한다. 담당자는 승인 요청으로.
  r.post("/import", importJson, async (req, res) => {
    const body = commitBody.parse(req.body);
    const out = await deps.hub.imports.run(() => withTx(pool, async (c) => {
      // 미리 보기와 반영 사이에 다른 자리에서 고객을 바꾸지 못하게 표를 잠근다(읽기는 된다).
      await c.query("LOCK TABLE customers IN SHARE ROW EXCLUSIVE MODE");
      const plan = await planImport(c, body.rows, body.mode, today(), { staff: !manager(req) });
      if (!sameSummary(plan.summary, body.expected)) {
        throw new HttpError(409, "PREVIEW_STALE", "미리 본 뒤 고객 정보가 바뀌었어요. 다시 미리 보고 올리세요.", { summary: plan.summary });
      }
      if (plan.summary.new + plan.summary.update + plan.summary.stop === 0) {
        throw new HttpError(400, "NOTHING_TO_IMPORT", "새로 넣거나 고칠 고객이 없어요.");
      }
      if (!manager(req)) {
        assertApplicable(plan, body.mode);
        const id = await requestApproval(
          c,
          { type: "customer_bulk_upload", payload: { rows: body.rows, mode: body.mode, summary: plan.summary, stop: stopView(plan), ...(body.fileName ? { fileName: body.fileName } : {}) } },
          actor(req),
        );
        return { status: 202, body: { approval: { id } } };
      }
      const result = await applyImport(c, plan, body.mode, actor(req));
      await audit(c, "customer_import", actor(req), { ...result, skipped: plan.summary.error, mode: body.mode });
      return { status: 200, body: { result } };
    }));
    res.status(out.status).json(out.body);
  });

  r.get("/:id", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { rows } = await pool.query<ListRow>(`${listSql("c.id = $1")}`, [id]);
    const c = rows[0];
    if (!c || (!manager(req) && c.status !== "지원")) throw notFound();
    res.json({ customer: detailView(c) });
  });

  // 한 명 추가. 이름·생년월일이 같은 고객이 있으면 확인을 받는다. 담당자는 적은 칸 모두(상태·구분·분류·비고까지) 승인 요청으로.
  r.post("/", async (req, res) => {
    const body = createBody(today).parse(req.body);
    const v = body.customer;
    const out = await withTx(pool, async (c) => {
      if (!body.allowDuplicate) {
        const dups = await findDuplicates(c, v.name, v.birth, { supportOnly: !manager(req) });
        if (dups.length) throw duplicateError(dups);
      }
      if (!manager(req)) {
        const id = await requestApproval(c, { type: "customer_add", payload: { customer: v, allowDuplicate: body.allowDuplicate } }, actor(req));
        return { status: 202, body: { approval: { id } } };
      }
      const id = await insertCustomer(c, v, actor(req));
      await audit(c, "customer_create", actor(req), { customerId: id, duplicate: body.allowDuplicate });
      return { status: 201, body: { customer: { id } } };
    });
    res.status(out.status).json(out.body);
  });

  // 이어서 적은 고객을 저장하기 전 점검(#38): 줄마다 이름·생년월일이 같은 고객. 담당자는 지원 고객만 견준다. 아무것도 바꾸지 않는다.
  r.post("/batch/check", async (req, res) => {
    const { customers } = batchCheckBody.parse(req.body);
    const people = customers.map((p) => ({ name: p.name, birth: parseBirth(p.birth, today()) }));
    const found = await sameCustomers(pool, people, !manager(req));
    res.json({ rows: found.map((same) => ({ same })) });
  });

  // 여러 명을 한 번에 추가(#38). 책임자는 바로, 담당자는 한 명씩 승인 요청(한 트랜잭션이라 요청 시각이 같아 함께 보낸 것으로 묶인다).
  // 하나라도 막히면 아무것도 저장하지 않는다. 같은 고객은 막지 않지만, 점검에서 보지 못한 고객이 생겼으면(DUPLICATE) 다시 보게 한다.
  r.post("/batch", async (req, res) => {
    const body = batchBody.parse(req.body);
    const people = parseBatch(customerInput(today), body.customers);
    const isManager = manager(req);
    const out = await withTx(pool, async (c) => {
      const reply = (ids: number[]) => (isManager ? { status: 201, body: { ids } } : { status: 202, body: { approvals: ids } });
      const done = await batchDone(c, body.requestId, actor(req), isManager ? "customer_create" : "approval_requested", isManager ? "customerId" : "approvalId");
      if (done) return reply(done);
      // 고객을 바꾸는 다른 일과 같은 순서(표 → 이름·생년월일). 이름은 늘 같은 순서로 잠가 두 묶음이 엇갈려 기다리지 않게 한다.
      if (isManager) await c.query("LOCK TABLE customers IN ROW EXCLUSIVE MODE");
      const dups = new Map<number, number[]>();
      const order = people.map((p, i) => ({ i, key: `${normalizeName(p.name)}|${p.birth}` })).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.i - b.i));
      for (const { i } of order) dups.set(i, await findDuplicates(c, people[i]!.name, people[i]!.birth, { supportOnly: !isManager }));
      const blocked: BlockedRow[] = [];
      people.forEach((_, i) => {
        const unseen = dups.get(i)!.filter((id) => !body.seen[i]?.includes(id));
        if (unseen.length) blocked.push({ row: i + 1, code: "DUPLICATE", customerIds: dups.get(i)! });
      });
      assertNoBlocked(blocked);
      const ids: number[] = [];
      const extra = { request_id: body.requestId };
      for (const [i, v] of people.entries()) {
        const duplicate = dups.get(i)!.length > 0;
        if (!isManager) {
          ids.push(await requestApproval(c, { type: "customer_add", payload: { customer: v, allowDuplicate: duplicate } }, actor(req), extra));
          continue;
        }
        const id = await insertCustomer(c, v, actor(req));
        await audit(c, "customer_create", actor(req), { customerId: id, duplicate, ...extra });
        ids.push(id);
      }
      return reply(ids);
    });
    res.status(out.status).json(out.body);
  });

  // 고치기. 불러온 뒤 다른 자리에서 고쳤으면(version) 막는다.
  // 담당자는 나눠 처리한다(#34): 비고는 바로 저장하고, 나머지 바뀐 칸만 승인 요청으로. 한 트랜잭션이라 한쪽만 되지 않는다.
  r.patch("/:id", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = updateBody(today).parse(req.body);
    const out = await withTx(pool, async (c) => {
      const cur = await lockCustomer(c, id);
      if (!cur || (!manager(req) && cur.status !== "지원")) throw notFound();
      if (cur.version !== body.version) throw stale();
      const before = fieldsOf(cur);
      const after = { ...body.customer };
      // 업데이트 전에 열어 둔 담당자 화면은 fields를 보내지 않고, 보이지 않던 상태·구분·분류를 빈 값으로 보낸다. 그 칸은 지금 값을 둔다.
      const phone = (k: FieldName) => k === "phonePrimary" || k === "phoneSecondary";
      // 대표 번호를 비우면 보조가 올라오니 두 전화 칸은 늘 함께 본다.
      const sent = (k: FieldName) => body.fields!.includes(k) || (phone(k) && body.fields!.some(phone));
      const keep = body.fields ? FIELD_NAMES.filter((k) => !sent(k)) : manager(req) ? [] : LIST_HIDDEN_FIELDS;
      for (const k of keep) Object.assign(after, { [k]: before[k] });
      // 생년월일이 없던 옛 고객은 비운 채로 고칠 수 있지만(비고만 고칠 때 등), 있던 것을 비우지는 못한다.
      if (before.birth && !after.birth) throw new HttpError(400, "BIRTH_REQUIRED", "생년월일을 적어 주세요.");
      const changes = diffFields(before, after);
      if (Object.keys(changes).length === 0) throw new HttpError(400, "NO_CHANGES", "바뀐 내용이 없어요.");
      if ((changes.name || changes.birth) && !body.allowDuplicate) {
        const dups = await findDuplicates(c, after.name, after.birth, { exceptId: id, supportOnly: !manager(req) });
        if (dups.length) throw duplicateError(dups);
      }
      if (!manager(req)) {
        const { note, ...rest }: Changes = changes;
        let version = cur.version;
        if (note) {
          version = await updateCustomer(c, id, { note }, actor(req));
          // 승인을 거치지 않으니 누가 무엇을 무엇으로 바꿨는지 값까지 남긴다(제공 비고와 같은 예외).
          await audit(c, "customer_note_changed", actor(req), { customerId: id, from: note.from, to: note.to });
        }
        if (Object.keys(rest).length === 0) return { status: 200, body: { customer: { id }, noteSaved: true } };
        const aid = await requestApproval(
          c,
          {
            type: "customer_update",
            targetId: id,
            payload: {
              version,
              allowDuplicate: body.allowDuplicate,
              rest: digestWithoutNote(before),
              // 보낸 사람 화면(내 요청)에 '비고는 바로 저장'을 알릴 표시만. 비고의 내용은 요청에 담지 않는다.
              ...(note ? { noteSaved: true } : {}),
            },
            changes: rest,
          },
          actor(req),
        );
        return { status: 202, body: { approval: { id: aid }, noteSaved: note !== undefined } };
      }
      await updateCustomer(c, id, changes, actor(req));
      await audit(c, "customer_update", actor(req), { customerId: id, fields: Object.keys(changes) });
      return { status: 200, body: { customer: { id } } };
    });
    res.status(out.status).json(out.body);
  });

  // 지우기. 책임자는 바로, 담당자는 승인 요청. 제공·방문 기록은 남는다.
  r.post("/:id/delete", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = deleteBody.parse(req.body);
    const out = await withTx(pool, async (c) => {
      const cur = await lockCustomer(c, id);
      if (!cur || (!manager(req) && cur.status !== "지원")) throw notFound();
      if (cur.version !== body.version) throw stale();
      if (!manager(req)) {
        const aid = await requestApproval(
          c,
          { type: "customer_delete", targetId: id, payload: { version: cur.version, name: cur.name, birth: cur.birth } },
          actor(req),
        );
        return { status: 202, body: { approval: { id: aid } } };
      }
      await deleteCustomer(c, id);
      await audit(c, "customer_delete", actor(req), { customerId: id });
      return { status: 200, body: { deleted: id } };
    });
    res.status(out.status).json(out.body);
  });

  return r;
}

/** NAME_NORM_SQL과 같은 식(별칭 c를 붙인 것). */
const C_NAME_NORM = nameNormSql("c.name");

/** 고객 한 명의 최근 방문일(방문표와 제공표 중 늦은 날, KST). 바깥 쿼리의 고객 별칭은 c. */
export const LAST_VISIT_SQL = `SELECT GREATEST(
    (SELECT max(v.visit_date) FROM visits v WHERE v.customer_id = c.id),
    (SELECT max((p.provided_at AT TIME ZONE 'Asia/Seoul')::date) FROM provisions p WHERE p.customer_id = c.id)
  ) AS last_visit`;

interface ListRow extends CustomerWithVersion {
  last_visit: string | null;
  total: number;
}

function listSql(where: string): string {
  return `SELECT c.id, c.name, c.birth, c.gender, c.status, c.region1, c.address, c.phone_primary, c.phone_secondary,
                 c.user_type, c.category, c.note, c.updated_at::text AS version, lv.last_visit, count(*) OVER () AS total
            FROM customers c, LATERAL (${LAST_VISIT_SQL}) lv
           WHERE ${where}`;
}

async function countList(db: Queryable, where: string, params: unknown[]): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`SELECT count(*) AS n FROM customers c WHERE ${where}`, params);
  return rows[0]?.n ?? 0;
}

/** 검색 조건. 낱말마다 이름·행정구역·주소·비고(책임자는 구분·분류도)에 들어 있거나, 숫자면 전화·생년월일에 들어 있어야 한다. 초성은 이름에서만 본다. */
function listFilter({ q, chosung }: { q: string; chosung: string }, status: string, isManager: boolean): { where: string; params: unknown[] } {
  const params: unknown[] = [];
  const conds: string[] = [];
  if (status) {
    params.push(status);
    conds.push(`c.status = $${params.length}`);
  }
  const terms = q.split(/\s+/).filter(Boolean).slice(0, 5);
  for (const t of terms) {
    const ors: string[] = [];
    const nameNorm = normalizeName(t);
    if (nameNorm) {
      params.push(escapeLike(nameNorm));
      ors.push(`${C_NAME_NORM} LIKE '%' || $${params.length} || '%'`);
    }
    const initials = chosung ? chosungPattern(t) : null;
    if (initials) {
      params.push(initials);
      ors.push(chosungSql("c.name", `$${params.length}`));
    }
    params.push(escapeLike(t.toLowerCase()));
    const p = `$${params.length}`;
    const cols = ["c.region1", "c.address", "c.note", ...(isManager ? ["c.user_type", "c.category"] : [])];
    for (const col of cols) ors.push(`lower(${col}) LIKE '%' || ${p} || '%'`);
    const digits = t.replace(/\D/g, "");
    if (digits.length >= 2) {
      params.push(digits);
      const d = `$${params.length}`;
      ors.push(`c.phone_primary LIKE '%' || ${d} || '%'`, `c.phone_secondary LIKE '%' || ${d} || '%'`, `to_char(c.birth, 'YYYYMMDD') LIKE '%' || ${d} || '%'`);
    }
    conds.push(`(${ors.join(" OR ")})`);
  }
  return { where: conds.length ? conds.join(" AND ") : "TRUE", params };
}

function listView(c: ListRow, isManager: boolean) {
  return { ...listFields(detailView(c), isManager) };
}

/** 고객 정보 판. 담당자도 모든 칸을 본다(#35). 볼 수 있는 고객인지는 부르는 쪽이 먼저 본다. */
function detailView(c: CustomerWithVersion & { last_visit: string | null }) {
  return { id: c.id, ...fieldsOf(c), lastVisit: c.last_visit, version: c.version };
}

function searchView(c: CustomerRow) {
  return { id: c.id, name: c.name, birth: c.birth, gender: c.gender, region1: c.region1, phone: c.phone_primary };
}

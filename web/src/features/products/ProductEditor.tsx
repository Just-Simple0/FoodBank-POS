import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { createProduct, deleteProduct, policyBoardKey, productsKey, updateProduct, useProduct, type ProductInput, type ProductView } from "../../api/products";
import { useCategories, type Product } from "../../api/provision";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Modal } from "../../components/Modal";
import { toastSuccess } from "../../components/toast";
import { formatDateTime } from "../../lib/format";
import { isEan13 } from "../../lib/points";
import { Field, inputClass } from "../provision/Field";

export type ProductTarget = { kind: "new" } | { kind: "edit"; id: number };

interface Form {
  name: string;
  category: string;
  price: string;
  barcode: string;
}
type Errors = Partial<Record<keyof Form, string>>;

type Problem = { kind: "barcode"; other: Product } | { kind: "stale" } | { kind: "error"; message: string };

const emptyForm = (): Form => ({ name: "", category: "", price: "", barcode: "" });
const formOf = (p: ProductView): Form => ({ name: p.name, category: p.category, price: String(p.price), barcode: p.barcode ?? "" });

export const PRICE_HINT = "점수는 0부터 999.5까지 0.5점 단위로 적으세요(예: 1, 1.5).";

/**
 * 입력을 확인한다. 서버도 같은 규칙으로 다시 본다.
 * 고치기에서 이름·분류를 불러온 그대로 두면 정리하지 않고 원래 글자를 보낸다. 옛 데이터의 분류(겹친 띄어쓰기 등)에
 * 분류 정책이 걸려 있을 수 있어서, 점수만 고쳐도 분류가 바뀌면 정책이 끊긴다.
 */
export function validateProduct(f: Form, base?: Form): { input?: ProductInput; errors: Errors } {
  const errors: Errors = {};
  const keepName = base !== undefined && f.name === base.name;
  const keepCategory = base !== undefined && f.category === base.category;
  const name = keepName ? f.name : f.name.trim().replace(/\s+/g, " ");
  const category = keepCategory ? f.category : f.category.trim().replace(/\s+/g, " ");
  const price = Number(f.price.trim());
  const barcode = f.barcode.replace(/[\s-]/g, "");
  if (!name.trim()) errors.name = "상품 이름을 적으세요.";
  else if (!keepName && name.length > 60) errors.name = "상품 이름은 60자까지예요.";
  if (!keepCategory && category.length > 30) errors.category = "분류는 30자까지예요.";
  if (f.price.trim() === "" || !Number.isFinite(price) || price < 0 || price > 999.5 || !Number.isInteger(price * 2)) errors.price = PRICE_HINT;
  if (barcode && !isEan13(barcode)) errors.barcode = "바코드는 13자리 숫자(EAN-13)예요. 비워 둘 수도 있어요.";
  if (Object.keys(errors).length > 0) return { errors };
  return { errors, input: { name, category, price, barcode: barcode || null } };
}

/**
 * 상품 추가·고치기 창. 사무직도 추가·고치기는 바로 된다(예전 앱과 같음).
 * 지우기는 관리직은 바로, 사무직은 승인 요청(기능 추가 12).
 */
export function ProductEditor({
  target,
  manager,
  onClose,
  onOpen,
}: {
  target: ProductTarget | null;
  manager: boolean;
  onClose: () => void;
  onOpen: (id: number) => void;
}) {
  const qc = useQueryClient();
  const detail = useProduct(target?.kind === "edit" ? target.id : null);
  const categories = useCategories();
  const listId = useId();
  const [form, setForm] = useState<Form>(emptyForm);
  const [base, setBase] = useState<{ form: Form; version: string | null } | null>(null);
  const [loadedFrom, setLoadedFrom] = useState<string | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<Problem | null>(null);
  const [pending, setPending] = useState(false);
  // 고친 내용을 버리고 할 일(닫기, 다른 상품 열기). 있으면 확인 창을 띄운다.
  const [discardThen, setDiscardThen] = useState<(() => void) | null>(null);
  // 닫히는 동안에도 버튼 글자가 바뀌지 않게 따로 둔다.
  const [discardLabel, setDiscardLabel] = useState("버리고 닫기");
  function askDiscard(run: () => void, label: string) {
    setDiscardThen(() => run);
    setDiscardLabel(label);
  }
  const [confirmDelete, setConfirmDelete] = useState(false);
  const saving = useRef(false);
  // 지운 뒤에는 돌아갈 줄이 없어 찾기 칸으로 간다.
  const deleted = useRef(false);
  const nameRef = useRef<HTMLInputElement>(null);
  // 새 정보를 받아 오는 동안에는 입력·저장을 막는다. 받아 온 값으로 채울 때 그사이 적은 값이 사라지지 않게.
  const reloading = useRef(false);
  const [reloadPending, setReloadPending] = useState(false);
  const currentKey = useRef<string | null>(null);

  function seed(key: string, p: ProductView | null) {
    const f = p ? formOf(p) : emptyForm();
    setForm(f);
    setBase({ form: f, version: p?.version ?? null });
    setLoadedFrom(key);
    setErrors({});
    setProblem(null);
  }

  // 창을 열 때, 상품을 바꿀 때만 채운다. 열린 동안 다시 받아 와도 고친 내용을 덮지 않는다.
  // 캐시에 남은 옛 정보로 채우지 않게, 이 창에서 새로 받아 오기에 성공한 뒤에 처음 채운다.
  const editKey = target?.kind === "edit" ? `edit:${target.id}` : null;
  currentKey.current = editKey;
  const freshDetail = detail.isSuccess && detail.isFetchedAfterMount && !detail.isFetching;
  const sourceKey = target ? (target.kind === "new" ? "new" : loadedFrom === editKey || freshDetail ? editKey : null) : null;
  useEffect(() => {
    if (!sourceKey || sourceKey === loadedFrom) return;
    seed(sourceKey, target?.kind === "edit" ? (detail.data ?? null) : null);
    // 열린 창에서 다른 상품으로 바꿨으면("그 상품 열기") 이름 칸으로 간다. 처음 열 때는 창이 알아서 옮긴다.
    if (loadedFrom !== null) requestAnimationFrame(() => nameRef.current?.focus());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey, loadedFrom]);
  useEffect(() => {
    if (!target) {
      setLoadedFrom(null);
      setBase(null);
    }
  }, [target]);

  const dirty = base !== null && loadedFrom !== null && JSON.stringify(form) !== JSON.stringify(base.form);
  const set = (k: keyof Form, v: string) => {
    if (saving.current || reloading.current) return;
    setForm((f) => ({ ...f, [k]: v }));
    if (errors[k]) setErrors((e) => ({ ...e, [k]: undefined }));
    if (k === "barcode") setProblem((p) => (p?.kind === "barcode" ? null : p));
  };

  function finish(message: string) {
    void qc.invalidateQueries({ queryKey: productsKey });
    // 분류 정책 판의 분류별 상품 수도 바뀐다.
    void qc.invalidateQueries({ queryKey: policyBoardKey });
    toastSuccess(message);
    onClose();
  }

  async function save() {
    if (pending || reloading.current || !target) return;
    const v = validateProduct(form, target.kind === "edit" ? base?.form : undefined);
    setErrors(v.errors);
    if (!v.input) {
      const first = Object.keys(v.errors)[0];
      if (first) document.getElementById(`product-${first}`)?.focus();
      return;
    }
    saving.current = true;
    setPending(true);
    setProblem(null);
    try {
      if (target.kind === "new") {
        await createProduct(v.input);
        finish("상품을 추가했어요.");
      } else {
        if (!base?.version) {
          setProblem({ kind: "stale" });
          return;
        }
        await updateProduct(target.id, base.version, v.input);
        finish("상품을 저장했어요.");
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === "BARCODE_EXISTS" && err.details?.product) {
        setProblem({ kind: "barcode", other: err.details.product as Product });
        setErrors((e) => ({ ...e, barcode: "이미 다른 상품이 쓰는 바코드예요." }));
        document.getElementById("product-barcode")?.focus();
      } else if (err instanceof ApiError && err.code === "STALE") {
        setProblem({ kind: "stale" });
      } else if (err instanceof ApiError && err.code === "NO_CHANGES") {
        toastSuccess("바뀐 내용이 없어요.");
        onClose();
      } else {
        setProblem({ kind: "error", message: err instanceof ApiError ? err.message : "저장하지 못했어요. 잠시 뒤 다시 시도하세요." });
      }
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  async function reload() {
    if (target?.kind !== "edit" || reloading.current) return;
    const key = `edit:${target.id}`;
    reloading.current = true;
    setReloadPending(true);
    try {
      const r = await detail.refetch();
      // 그사이 창을 닫거나 다른 상품으로 바꿨으면 채우지 않는다.
      if (currentKey.current !== key) return;
      // 다시 받아 오기에 실패하면 남아 있는 옛 캐시로 채우지 않는다(적던 내용을 지우고 옛 판으로 돌아가므로).
      if (r.status === "success" && r.data) {
        seed(key, r.data);
        requestAnimationFrame(() => nameRef.current?.focus());
      } else setProblem({ kind: "error", message: "상품 정보를 불러오지 못했어요. 잠시 뒤 다시 시도하세요." });
    } finally {
      reloading.current = false;
      setReloadPending(false);
    }
  }

  function requestClose() {
    if (pending) return;
    if (dirty) askDiscard(onClose, "버리고 닫기");
    else onClose();
  }

  function openOther(id: number) {
    if (dirty) askDiscard(() => onOpen(id), "버리고 그 상품 열기");
    else onOpen(id);
  }

  const open = target !== null;
  const isNew = target?.kind === "new";
  const loadFailed = !isNew && loadedFrom !== editKey && detail.isError;
  const loading = !isNew && loadedFrom !== editKey && !detail.isError;

  return (
    <>
      <Modal
        open={open}
        onOpenChange={(o) => !o && requestClose()}
        title={isNew ? "상품 추가" : "상품 정보"}
        className="w-[min(94vw,34rem)]"
        initialFocus={() => nameRef.current}
        restoreFocus={
          deleted.current
            ? () => {
                deleted.current = false;
                document.getElementById("product-q")?.focus();
              }
            : undefined
        }
        footer={
          !loading &&
          !loadFailed && (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div>
                {!isNew && (
                  <Button variant="ghost" className="text-danger hover:bg-danger-soft hover:text-danger-strong" disabled={reloadPending} onClick={() => setConfirmDelete(true)}>
                    {manager ? "상품 지우기" : "지우기 승인 요청"}
                  </Button>
                )}
              </div>
              <div className="flex gap-2">
                <Button onClick={requestClose}>취소</Button>
                <Button variant="primary" pending={pending} disabled={reloadPending} onClick={() => void save()}>
                  {isNew ? "추가" : "저장"}
                </Button>
              </div>
            </div>
          )
        }
      >
        {loading ? (
          <p role="status" className="py-10 text-center text-ink-soft">
            불러오는 중…
          </p>
        ) : loadFailed ? (
          <div role="alert" className="rounded-ctl bg-danger-soft px-4 py-3 text-danger-strong">
            <p className="font-medium">{detail.error instanceof ApiError ? detail.error.message : "상품 정보를 불러오지 못했어요."}</p>
            <Button size="sm" className="mt-3" onClick={() => void detail.refetch()}>
              다시 불러오기
            </Button>
          </div>
        ) : (
          <form
            noValidate
            aria-busy={pending || undefined}
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
            className="grid gap-4"
          >
            <ProblemBox problem={problem} reloading={reloadPending} onOpen={openOther} onReload={() => void reload()} />
            <fieldset disabled={reloadPending} className="contents">
            <Field id="product-name" label="상품 이름" error={errors.name}>
              <input
                ref={nameRef}
                id="product-name"
                name="product-name"
                autoComplete="off"
                maxLength={80}
                value={form.name}
                onChange={(e) => set("name", e.target.value)}
                aria-invalid={!!errors.name || undefined}
                aria-describedby={errors.name ? "product-name-error" : undefined}
                className={inputClass(!!errors.name)}
              />
            </Field>
            <div className="grid grid-cols-[1fr_8rem] gap-3">
              <Field id="product-category" label="분류" hint="비워 둘 수 있어요" error={errors.category}>
                <input
                  id="product-category"
                  name="product-category"
                  autoComplete="off"
                  list={listId}
                  maxLength={40}
                  value={form.category}
                  onChange={(e) => set("category", e.target.value)}
                  aria-invalid={!!errors.category || undefined}
                  aria-describedby={errors.category ? "product-category-error" : undefined}
                  className={inputClass(!!errors.category)}
                />
                <datalist id={listId}>
                  {categories.data?.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </Field>
              <Field id="product-price" label="점수" error={errors.price ? (form.price.trim() === "" ? "적어 주세요" : "0.5점 단위로") : undefined}>
                <input
                  id="product-price"
                  name="product-price"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="예: 1.5"
                  value={form.price}
                  onChange={(e) => set("price", e.target.value)}
                  aria-invalid={!!errors.price || undefined}
                  aria-describedby={errors.price ? "product-price-error product-price-hint" : undefined}
                  className={inputClass(!!errors.price, "num")}
                />
              </Field>
            </div>
            {errors.price && (
              <p id="product-price-hint" className="-mt-2 text-sm text-ink-soft">
                {PRICE_HINT}
              </p>
            )}
            <Field id="product-barcode" label="바코드" hint="13자리, 비워 둘 수 있어요" error={errors.barcode}>
              <input
                id="product-barcode"
                name="product-barcode"
                inputMode="numeric"
                autoComplete="off"
                spellCheck={false}
                value={form.barcode}
                onChange={(e) => set("barcode", e.target.value.replace(/[^\d\s-]/g, "").slice(0, 17))}
                onKeyDown={(e) => {
                  // 바코드 리더기는 번호 끝에 Enter를 보낸다. 다른 칸이 비었으면 저장하지 않고 빈 칸으로 간다.
                  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                  const empty = form.name.trim() === "" ? "product-name" : form.price.trim() === "" ? "product-price" : null;
                  if (empty) {
                    e.preventDefault();
                    document.getElementById(empty)?.focus();
                  }
                }}
                aria-invalid={!!errors.barcode || undefined}
                aria-describedby={errors.barcode ? "product-barcode-error" : undefined}
                className={inputClass(!!errors.barcode, "num")}
              />
            </Field>
            {!isNew && detail.data?.duplicateBarcode && (
              <p className="rounded-ctl bg-grain px-3 py-2 text-sm text-grain-ink">
                이 바코드를 쓰는 상품이 또 있어요(옛 데이터). 바코드를 찍으면 어느 상품이 담길지 알 수 없으니, 하나만 남기고 정리해 주세요.
              </p>
            )}
            {!isNew && detail.data && <p className="text-sm text-ink-soft">등록: {formatDateTime(detail.data.createdAt)}</p>}
            </fieldset>
            <button type="submit" hidden tabIndex={-1} aria-hidden />
          </form>
        )}
      </Modal>

      <ConfirmDialog
        open={discardThen !== null}
        onOpenChange={(o) => !o && setDiscardThen(null)}
        title="고친 내용을 버릴까요?"
        description="저장하지 않은 내용은 사라져요."
        confirmLabel={discardLabel}
        cancelLabel="계속 고치기"
        destructive
        onConfirm={() => discardThen?.()}
      />

      {target?.kind === "edit" && detail.data && (
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={manager ? `${detail.data.name} 상품을 지울까요?` : `${detail.data.name} 상품을 지우도록 요청할까요?`}
          description={
            manager
              ? "상품만 지워지고 이미 남은 제공 기록은 그대로예요. 지운 상품은 되돌릴 수 없어요."
              : "관리직이 승인하면 지워져요. 이미 남은 제공 기록은 그대로예요."
          }
          confirmLabel={manager ? "상품 지우기" : "승인 요청"}
          destructive={manager}
          onConfirm={async () => {
            const r = await deleteProduct(target.id, base?.version ?? detail.data!.version);
            if (r.kind === "requested") {
              finish("승인 요청을 보냈어요. 관리직이 승인하면 지워져요.");
              return;
            }
            deleted.current = true;
            finish("상품을 지웠어요.");
          }}
        />
      )}
    </>
  );
}

function ProblemBox({
  problem,
  reloading,
  onOpen,
  onReload,
}: {
  problem: Problem | null;
  reloading: boolean;
  onOpen: (id: number) => void;
  onReload: () => void;
}) {
  return (
    <div role="alert" className="empty:hidden">
      {problem?.kind === "barcode" && (
        <div className="rounded-ctl border border-grain-ink/25 bg-grain px-4 py-3 text-grain-ink">
          <p className="font-semibold">
            이 바코드는 <span className="break-words">{problem.other.name}</span> 상품이 쓰고 있어요.
          </p>
          <p className="mt-1 text-sm">같은 상품이면 그 상품을 고쳐 주세요. 바코드를 잘못 적었으면 고친 뒤 다시 저장하세요.</p>
          <Button size="sm" className="mt-3" onClick={() => onOpen(problem.other.id)}>
            그 상품 열기
          </Button>
        </div>
      )}
      {problem?.kind === "stale" && (
        <div className="rounded-ctl bg-danger-soft px-4 py-3 text-danger-strong">
          <p className="font-semibold">다른 자리에서 이 상품을 먼저 고쳤어요.</p>
          <p className="mt-1 text-sm">새 정보를 불러온 뒤 다시 고쳐 주세요. 지금 적은 내용은 사라져요.</p>
          <Button size="sm" className="mt-3" pending={reloading} onClick={onReload}>
            {reloading ? "불러오는 중…" : "새 정보 불러오기"}
          </Button>
        </div>
      )}
      {problem?.kind === "error" && <p className="rounded-ctl bg-danger-soft px-3 py-2 font-medium text-danger-strong">{problem.message}</p>}
    </div>
  );
}

import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { api } from "../../api/client";
import { productKey, type ProductView } from "../../api/products";
import type { Product } from "../../api/provision";
import { toastInfo } from "../../components/toast";
import { formatPoints, toTenths } from "../../lib/points";
import type { CartLine } from "./cart";

const fetchProduct = (id: number) => api.get<{ product: ProductView }>(`/api/products/${id}`).then((r) => r.product);

/** 담은 줄과 지금 상품이 다른 것. price는 점수가 달라졌는지. */
function differs(lines: readonly CartLine[], now: readonly Product[]) {
  return now.flatMap((p) => {
    const l = lines.find((x) => x.productId === p.id);
    if (!l) return [];
    const price = toTenths(l.price) !== toTenths(p.price);
    return price || l.name !== p.name || l.category !== p.category ? [{ was: l, now: p, price }] : [];
  });
}
const changeText = (d: ReturnType<typeof differs>) =>
  d.filter((x) => x.price).map((x) => `${x.now.name} ${formatPoints(x.was.price)}점 → ${formatPoints(x.now.price)}점`).join(", ");

/**
 * 담은 줄을 지금 상품에 맞춘다. 서버는 담을 때가 아니라 기록하는 순간의 이름·분류·점수로 적으므로,
 * 담은 뒤 상품을 고치면(이 PC에서든 다른 PC에서든) 화면의 점수와 기록이 달라진다.
 * - 이 PC에서 고치면 바로, 다른 PC에서 고친 것은 창으로 돌아올 때 새로 받아 줄을 고치고 알린다.
 * - 기록하기 바로 전에 check()로 한 번 더 본다. 점수가 달라졌으면 줄을 고치고 달라진 것을 적은 글을 돌려준다.
 * except는 그때 값으로 세는 상품(교환에서 원래 받은 것).
 */
export function useCurrentProducts({
  lines,
  except,
  onChange,
}: {
  lines: readonly CartLine[];
  except?: ReadonlySet<number>;
  onChange: (products: Product[]) => void;
}) {
  const qc = useQueryClient();
  const ids = lines.flatMap((l) => (l.productId !== null && !except?.has(l.productId) ? [l.productId] : []));
  const queries = useQueries({ queries: ids.map((id) => ({ queryKey: productKey(id), queryFn: () => fetchProduct(id) })) });
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });

  // 새로 받은 것이 담은 줄과 다르면 고친다. 다른 것이 없으면 아무 일도 없다.
  useEffect(() => {
    const changed = differs(
      lines,
      queries.flatMap((q) => (q.data ? [q.data] : [])),
    );
    if (!changed.length) return;
    latest.current(changed.map((c) => c.now));
    const text = changeText(changed);
    if (text) toastInfo(`담은 상품의 점수가 바뀌었어요: ${text}`);
  }, [lines, queries]);

  return {
    /** 방금 찾거나 찍어 받은 상품. 앞서 받아 둔 옛 값으로 되돌아가지 않게 그것도 고친다. */
    seen(p: Product) {
      qc.setQueryData<ProductView>(productKey(p.id), (old) => old && { ...old, ...p });
    },
    /** 기록하기 전 확인. 점수가 달라진 것이 있으면 그 글, 없으면 null. 받지 못하면 넘어간다(기록은 서버가 다시 본다). */
    async check(): Promise<string | null> {
      const got = (await Promise.allSettled(ids.map(fetchProduct))).flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      const changed = differs(lines, got);
      if (changed.length) latest.current(changed.map((c) => c.now));
      for (const p of got) qc.setQueryData(productKey(p.id), p);
      return changeText(changed) || null;
    },
  };
}

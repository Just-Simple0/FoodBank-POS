import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import type { Product } from "../../api/provision";
import { chosungRegex, plainName } from "../../lib/chosung";

/**
 * 창구가 미리 받아 두는 상품 전체. 바코드와 이름을 이 안에서 바로 찾아, 찍거나 칠 때마다 서버의 답을 기다리지 않는다.
 * 브라우저 메모리에만 둔다(디스크에 남기지 않음). 상품이 바뀌면 지문(tag)이 달라져 새로 받는다:
 * 물품 제공은 창구를 볼 때마다 함께 오는 지문으로(ProvideTab), 물품 교환은 화면을 열 때 확인한다.
 */
export interface Catalog {
  tag: string;
  products: Product[];
  byBarcode: ReadonlyMap<string, Product>;
  /** 찾기용 이름(소문자). products와 같은 차례. */
  names: readonly string[];
}

export const CATALOG_KEY = ["products", "catalog"] as const;

export function makeCatalog(tag: string, products: Product[]): Catalog {
  const byBarcode = new Map<string, Product>();
  // 옛 데이터에 같은 바코드가 둘 있으면 먼저 만든 것(앞의 것)을 쓴다. 서버의 바코드 찾기와 같다.
  for (const p of products) if (p.barcode && !byBarcode.has(p.barcode)) byBarcode.set(p.barcode, p);
  return { tag, products, byBarcode, names: products.map((p) => p.name.toLowerCase()) };
}

/** check: 화면을 열 때 그대로인지 확인한다(물품 교환). 물품 제공은 창구를 보며 함께 확인하므로 고객을 고를 때마다 묻지 않는다. */
export function useCatalog(check = false): Catalog | undefined {
  const qc = useQueryClient();
  return useQuery({
    queryKey: CATALOG_KEY,
    queryFn: async () => {
      const had = qc.getQueryData<Catalog>(CATALOG_KEY);
      const r = await api.get<{ tag: string; products?: Product[] }>(`/api/products/catalog${had ? `?tag=${encodeURIComponent(had.tag)}` : ""}`);
      return r.products ? makeCatalog(r.tag, r.products) : had!;
    },
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnMount: check ? "always" : true,
    networkMode: "always",
    structuralSharing: false,
  }).data;
}

const FOUND_MAX = 10;
/** 이름 어디든 들어 있는(초성도 됨) 상품 10개까지. 이름이 같은 것, 그 말로 시작하는 것, 나머지 차례이고 그 안에서는 이름 차례(서버의 찾기와 같다). */
export function searchCatalog(c: Catalog, q: string): Product[] {
  const term = q.trim().toLowerCase();
  if (!term) return [];
  const initials = chosungRegex(term);
  const starts = chosungRegex(term, "^");
  const rank = (name: string) => (name === term ? 0 : name.startsWith(term) || starts?.test(plainName(name)) ? 1 : 2);
  const found: { p: Product; r: number }[] = [];
  c.names.forEach((name, i) => {
    const p = c.products[i]!;
    if (name.includes(term) || initials?.test(plainName(name)) || (term.length >= 2 && p.barcode?.startsWith(term))) found.push({ p, r: rank(name) });
  });
  return found
    .sort((a, b) => a.r - b.r || (a.p.name < b.p.name ? -1 : a.p.name > b.p.name ? 1 : a.p.id - b.p.id))
    .slice(0, FOUND_MAX)
    .map((f) => f.p);
}

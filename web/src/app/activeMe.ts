import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import type { ActiveMe } from "../api/me";

export const MeContext = createContext<ActiveMe | null>(null);

/** Gate 안에서만 쓴다. */
export function useActiveMe(): ActiveMe {
  const me = useContext(MeContext);
  if (!me) throw new Error("useActiveMe는 Gate 안에서만 쓸 수 있어요.");
  return me;
}

/** 내 상태(meKey)를 든 QueryClient. 직원마다 자료를 따로 두므로(app/desk.ts), 책상 안에서 useQueryClient로는 내 상태에 닿지 않는다. */
export const MeClientContext = createContext<QueryClient | null>(null);

export function useMeClient(): QueryClient {
  const nearest = useQueryClient();
  return useContext(MeClientContext) ?? nearest;
}

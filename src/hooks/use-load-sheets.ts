"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";

import type { ItemsLoaded, OpeningLoaded, Sheet } from "@/lib/load-sheets";

import { approvalsKey } from "@/hooks/use-approvals";
import { controlledDrugsKey } from "@/hooks/use-controlled-drugs";
import { priceListKey } from "@/hooks/use-desk";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { alertsKey, deliveriesKey, stockItemsKey, stockKey } from "@/hooks/use-stores";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER } from "@/lib/api/repeat-safe";

/** Every check of a sheet: made again after a load, whichever sheet it was, as each is checked against what the other set up. */
const checksKey = ["sheet-checks"] as const;

/** Asked once for each choice of a file, and never because the window was looked at: a sheet may be long. It writes nothing, and names no patient. */
const ONCE = { networkMode: "always", staleTime: 0, gcTime: 60_000, refetchOnWindowFocus: false, refetchOnReconnect: false } as const;

/** What loading the item list would do, row by row (`POST /stock-items/import/preview`), its prices compared with those of the day they would start. */
export function useItemsCheck(sheet: Sheet | null, effectiveFrom: string | null) {
  return useQuery({
    queryKey: [...checksKey, "items", sheet?.id, effectiveFrom],
    queryFn: async ({ signal }) => unwrap(api.POST("/stock-items/import/preview", { body: { csv: sheet!.csv, ...(effectiveFrom && { effectiveFrom }) }, signal })),
    enabled: sheet !== null,
    ...ONCE,
  });
}

/** What loading a store's opening stock would do, row by row (`POST /stores/{id}/opening-stock/preview`). */
export function useOpeningCheck(sheet: Sheet | null, storeId: string) {
  return useQuery({
    queryKey: [...checksKey, "opening", storeId, sheet?.id],
    queryFn: async ({ signal }) => unwrap(api.POST("/stores/{id}/opening-stock/preview", { params: { path: { id: storeId } }, body: { csv: sheet!.csv }, signal })),
    enabled: sheet !== null,
    ...ONCE,
  });
}

/** Loading the item list, and the opening stock, as actions. */
export const LOAD_ITEMS = "load-items";
export const LOAD_OPENING = "load-opening-stock";

export interface LoadItems { sheet: Sheet; effectiveFrom: string | null }
export interface LoadOpening { sheet: Sheet; storeId: string }

/** Loads the item list, whole or not at all (`POST /stock-items/import`): its prices wait in Approvals as one change. */
export function useLoadItems() {
  const queryClient = useQueryClient();
  return useRepeatSafe<LoadItems, ItemsLoaded>(LOAD_ITEMS, async ({ key, body }, signal) => {
    try {
      return await unwrap(api.POST("/stock-items/import", {
        body: { csv: body.sheet.csv, ...(body.effectiveFrom && { effectiveFrom: body.effectiveFrom }) },
        headers: { [IDEMPOTENCY_HEADER]: key },
        signal,
      }));
    }
    finally {
      for (const queryKey of [checksKey, stockItemsKey, priceListKey, approvalsKey])
        void queryClient.invalidateQueries({ queryKey });
    }
  });
}

/** Loads a store's opening stock, whole or not at all, once (`POST /stores/{id}/opening-stock`). */
export function useLoadOpening() {
  const queryClient = useQueryClient();
  return useRepeatSafe<LoadOpening, OpeningLoaded>(LOAD_OPENING, async ({ key, body }, signal) => {
    try {
      return await unwrap(api.POST("/stores/{id}/opening-stock", {
        params: { path: { id: body.storeId } },
        body: { csv: body.sheet.csv },
        headers: { [IDEMPOTENCY_HEADER]: key },
        signal,
      }));
    }
    finally {
      for (const queryKey of [checksKey, stockKey(body.storeId), alertsKey(body.storeId), deliveriesKey(body.storeId), controlledDrugsKey])
        void queryClient.invalidateQueries({ queryKey });
    }
  });
}

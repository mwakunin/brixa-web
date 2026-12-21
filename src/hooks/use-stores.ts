"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";

import type { Take, TakeListed } from "@/lib/counts";
import type { ItemListed } from "@/lib/stores";

import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer } from "@/lib/api/repeat-safe";
import { pharmacyStore } from "@/lib/stores";

/*
 * What the stores desks read: none of it names a patient, so none of it is
 * audited, and it is read again when the window is looked at.
 */

export const storesKey = ["stores"] as const;
export const stockKey = (storeId: string) => ["stores", storeId, "stock"] as const;
export const alertsKey = (storeId: string) => ["stores", storeId, "alerts"] as const;
export const stockItemsKey = ["stock-items"] as const;
export const deliveriesKey = (storeId: string) => ["stores", storeId, "deliveries"] as const;
export const deliveryKey = (id: string) => ["deliveries", id] as const;
export const countsKey = (storeId: string) => ["stores", storeId, "counts"] as const;
export const countKey = (id: string) => ["counts", id] as const;
export const stockAdjustmentsKey = (storeId: string) => ["stores", storeId, "adjustments"] as const;
export const itemBatchesKey = (stockItemId: string) => ["stock-items", stockItemId, "batches"] as const;

/** How often an open count is read again: others may be counting with you. */
const COUNT_CHECK_MS = 30_000;

/** The store the pharmacy's stock is in (`GET /stores`): null when none is set up. */
export function usePharmacyStore() {
  return useQuery({
    queryKey: storesKey,
    queryFn: async () => (await unwrap(api.GET("/stores"))).stores,
    select: pharmacyStore,
  });
}

/** What a store holds (`GET /stores/{id}/stock`): each item with its batches, earliest expiry first, and its reorder level. */
export function useStock(storeId: string | undefined) {
  return useQuery({
    queryKey: stockKey(storeId ?? ""),
    queryFn: async () => (await unwrap(api.GET("/stores/{id}/stock", { params: { path: { id: storeId! } } }))).items,
    enabled: storeId !== undefined,
  });
}

/** What needs attention in a store (`GET /stock-alerts`): expired batches, those expiring soon, and items running low. */
export function useStockAlerts(storeId: string | undefined) {
  return useQuery({
    queryKey: alertsKey(storeId ?? ""),
    queryFn: async () => unwrap(api.GET("/stock-alerts", { params: { query: { storeId: storeId! } } })),
    enabled: storeId !== undefined,
  });
}

/** The facility's stock items (`GET /stock-items`), the active ones, by name: what a delivery may bring. */
export function useStockItems() {
  return useQuery({
    queryKey: stockItemsKey,
    queryFn: async () => (await unwrap(api.GET("/stock-items"))).items,
    select: items => items.filter(item => item.isActive).sort((a, b) => a.name.localeCompare(b.name)),
  });
}

/** Every stock item, retired ones too (`GET /stock-items`): for what a drug is counted in, and the items it is stocked as. */
export function useAllStockItems() {
  return useQuery({
    queryKey: stockItemsKey,
    queryFn: async () => (await unwrap(api.GET("/stock-items"))).items,
  });
}

/** The stock items that are controlled drugs here, retired ones too (`GET /stock-items`): asked for by a pharmacist, before a witness. */
export function useControlledItems() {
  return useQuery({
    queryKey: stockItemsKey,
    queryFn: async () => (await unwrap(api.GET("/stock-items"))).items,
    select: controlledIds,
  });
}

const controlledIds = (items: readonly ItemListed[]) => new Set(items.filter(item => item.drug?.controlled).map(item => item.id));

/** A store's deliveries, newest first (`GET /goods-received`): the latest 50. */
export function useDeliveries(storeId: string | undefined) {
  return useQuery({
    queryKey: deliveriesKey(storeId ?? ""),
    queryFn: async () => (await unwrap(api.GET("/goods-received", { params: { query: { storeId: storeId! } } }))).notes,
    enabled: storeId !== undefined,
  });
}

/** One delivery's note, with its lines (`GET /goods-received/{id}`). */
export function useDelivery(id: string | null) {
  return useQuery({
    queryKey: deliveryKey(id ?? ""),
    queryFn: async () => unwrap(api.GET("/goods-received/{id}", { params: { path: { id: id! } } })),
    enabled: id !== null,
  });
}

/** A store's counts, newest first (`GET /stock-takes`): the latest 50. */
export function useCounts(storeId: string | undefined) {
  return useQuery({
    queryKey: countsKey(storeId ?? ""),
    queryFn: async () => (await unwrap(api.GET("/stock-takes", { params: { query: { storeId: storeId! } } }))).takes,
    enabled: storeId !== undefined,
  });
}

/**
 * A count's sheet (`GET /stock-takes/{id}`), read again every half minute
 * while it is counted: blind until it is finished. Found finished or
 * cancelled by someone else, since it was read or listed, the store's counts and corrections are read
 * again too, for the next one to be started.
 */
export function useCount(id: string | null) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: countKey(id ?? ""),
    queryFn: async () => {
      const take = await unwrap(api.GET("/stock-takes/{id}", { params: { path: { id: id! } } }));
      const known = queryClient.getQueryData<Take>(countKey(take.id));
      const listed = queryClient.getQueryData<TakeListed[]>(countsKey(take.storeId))?.find(one => one.id === take.id);
      if (take.status !== "counting" && [known?.status, listed?.status].includes("counting")) {
        void queryClient.invalidateQueries({ queryKey: countsKey(take.storeId) });
        void queryClient.invalidateQueries({ queryKey: stockAdjustmentsKey(take.storeId) });
      }
      return take;
    },
    enabled: id !== null,
    refetchInterval: query => (query.state.data?.status === "counting" ? COUNT_CHECK_MS : false),
  });
}

/** What was asked to be put right in a store's stock, newest first (`GET /stock-adjustments`): the latest 50, for the Write-offs desk and for where a count's correction stands. */
export function useStockAdjustments(storeId: string | undefined) {
  return useQuery({
    queryKey: stockAdjustmentsKey(storeId ?? ""),
    queryFn: async () => (await unwrap(api.GET("/stock-adjustments", { params: { query: { storeId: storeId! } } }))).adjustments,
    enabled: storeId !== undefined,
  });
}

/** Every batch of an item received here, those with none left too (`GET /stock-items/{id}/batches`): never how many. */
export function useItemBatches(stockItemId: string) {
  return useQuery({
    queryKey: itemBatchesKey(stockItemId),
    queryFn: async () => (await unwrap(api.GET("/stock-items/{id}/batches", { params: { path: { id: stockItemId } } }))).batches,
    enabled: stockItemId !== "",
  });
}

/** What a count starts with: the items to count, or the whole store when none are named. */
export interface StartCount { stockItemIds?: string[] }

/**
 * Starts a count of the store, one item's (`about` it), a few or all of it.
 * One is open at a time: the API refuses another, and the list read again
 * shows the one open.
 */
export function useStartCount(storeId: string, about: string) {
  const queryClient = useQueryClient();
  return useRepeatSafe<StartCount, Take>(`start-count:${storeId}:${about}`, async ({ key, body }, signal) => {
    try {
      const take = await unwrap(api.POST("/stock-takes", { body: { storeId, ...body }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
      await putAnswer<Take>(queryClient, key, countKey(take.id), take);
      return take;
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: countsKey(storeId) });
    }
  });
}

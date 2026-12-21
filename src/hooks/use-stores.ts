"use client";

import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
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

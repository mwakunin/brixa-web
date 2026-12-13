import type { QueryClient } from "@tanstack/react-query";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { endClosed, endLapsed, keepOpening, openingOf, readsWithheld, watchOpenings } from "./use-openings";

/** A query client that only says which reads it was told to forget, among two visits' and a patient's. */
function client() {
  const reset = vi.fn<(filters: { predicate: (query: { queryKey: readonly unknown[] }) => boolean }) => Promise<void>>(async () => {});
  const forgotten = () => reset.mock.calls.map(([filters]) =>
    [["encounters", "e-1", "consultation"], ["encounters", "e-2", "consultation"], ["patients", "p-1"]].filter(queryKey => filters.predicate({ queryKey })).map(key => key[1]));
  return { queryClient: { resetQueries: reset } as unknown as QueryClient, forgotten };
}

describe("an opening kept for every screen", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T08:00:00.000Z"));
  });
  afterEach(() => {
    // Whatever a test left open lapses, so the next starts with none.
    vi.setSystemTime(new Date("2027-01-01T00:00:00.000Z"));
    endLapsed();
    vi.useRealTimers();
  });

  it("forgets every visit's read a second after it lapses, whatever screen is shown, and is said no more", () => {
    const { queryClient, forgotten } = client();
    keepOpening(queryClient, { patientId: "p-1", encounterId: "e-1", expiresAt: "2026-12-10T08:10:00.000Z" });
    expect(openingOf("p-1", new Date())).toMatchObject({ encounterId: "e-1" });
    vi.advanceTimersByTime(10 * 60_000);
    expect(forgotten()).toEqual([]);
    vi.advanceTimersByTime(1000);
    expect(forgotten()).toEqual([["e-1", "e-2"]]);
    expect(openingOf("p-1", new Date())).toBeNull();
  });

  it("withholds every visit's read from the moment it lapses, though what it showed goes a second later, and says so to the screens", () => {
    const { queryClient, forgotten } = client();
    const told = vi.fn();
    const stop = watchOpenings(told);
    keepOpening(queryClient, { patientId: "p-4", encounterId: "e-1", expiresAt: "2026-12-10T08:10:00.000Z" });
    told.mockClear();
    vi.advanceTimersByTime(10 * 60_000 - 1);
    expect(readsWithheld(new Date())).toBe(false);
    vi.advanceTimersByTime(1);
    expect([readsWithheld(new Date()), told.mock.calls.length > 0, forgotten()]).toEqual([true, true, []]);
    vi.advanceTimersByTime(1000);
    expect([readsWithheld(new Date()), forgotten()]).toEqual([false, [["e-1", "e-2"]]]);
    stop();
  });

  it("withholds them though its timer is late, as a hidden page's are", () => {
    const { queryClient, forgotten } = client();
    keepOpening(queryClient, { patientId: "p-5", encounterId: null, expiresAt: "2026-12-10T08:01:00.000Z" });
    vi.setSystemTime(new Date("2026-12-10T09:00:00.000Z"));
    expect([readsWithheld(new Date()), forgotten()]).toEqual([true, []]);
    endLapsed();
    expect([readsWithheld(new Date()), forgotten()]).toEqual([false, [["e-1", "e-2"]]]);
  });

  it("tells no screen when an opening kept is kept again, as each read of the visit gives it", () => {
    const { queryClient } = client();
    const open = { patientId: "p-6", encounterId: "e-1", expiresAt: "2026-12-10T09:00:00.000Z" };
    keepOpening(queryClient, open);
    const told = vi.fn();
    const stop = watchOpenings(told);
    keepOpening(queryClient, { ...open });
    expect(told).not.toHaveBeenCalled();
    keepOpening(queryClient, { ...open, expiresAt: "2026-12-10T09:30:00.000Z" });
    expect(told).toHaveBeenCalled();
    stop();
  });

  it("forgets the other visits' reads once a read shows its visit closed, and nothing more when it would have lapsed", () => {
    const { queryClient, forgotten } = client();
    keepOpening(queryClient, { patientId: "p-2", encounterId: "e-2", expiresAt: "2026-12-10T12:00:00.000Z" });
    endClosed({ encounter: { id: "e-1", status: "closed" } });
    endClosed({ encounter: { id: "e-2", status: "open" } });
    expect(forgotten()).toEqual([]);
    endClosed({ encounter: { id: "e-2", status: "closed" } });
    expect(forgotten()).toEqual([["e-1"]]);
    expect(openingOf("p-2", new Date())).toBeNull();
    vi.advanceTimersByTime(5 * 60 * 60_000);
    expect(forgotten()).toHaveLength(1);
  });

  it("looks again when told to, as when the screen is looked at after its timers were held back", () => {
    const { queryClient, forgotten } = client();
    keepOpening(queryClient, { patientId: "p-3", encounterId: null, expiresAt: "2026-12-10T08:01:00.000Z" });
    vi.setSystemTime(new Date("2026-12-10T08:30:00.000Z"));
    endLapsed();
    expect(forgotten()).toEqual([["e-1", "e-2"]]);
  });
});

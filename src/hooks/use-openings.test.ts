import type { QueryClient } from "@tanstack/react-query";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { begunAt, endAbsent, endClosed, endLapsed, keepOpening, mayShow, openingOf, overtaken, readAnswered, readBegins, readStart, readsWithheld, watchOpenings } from "./use-openings";

type Query = { queryKey: readonly unknown[]; state: { data?: unknown } };

/**
 * A query client that only says which reads it holds and which it was told
 * to forget: two of the patient's visits, another patient's, one not read
 * yet, the patient, and any `more`, or any added to `queries` later.
 */
function client(patientId: string, more: Query[] = []) {
  const reset = vi.fn<(filters: { predicate: (query: Query) => boolean }) => Promise<void>>(async () => {});
  const queries: Query[] = [
    { queryKey: ["encounters", "e-1", "consultation"], state: { data: { patient: { id: patientId } } } },
    { queryKey: ["encounters", "e-2", "consultation"], state: { data: { patient: { id: patientId } } } },
    { queryKey: ["encounters", "e-3", "consultation"], state: { data: { patient: { id: "p-other" } } } },
    { queryKey: ["encounters", "e-4", "consultation"], state: {} },
    { queryKey: ["patients", patientId], state: { data: { id: patientId } } },
    ...more,
  ];
  const held = (filters: { predicate: (query: Query) => boolean }) => queries.filter(query => filters.predicate(query)).map(query => [query.queryKey, query.state.data]);
  const forgotten = () => reset.mock.calls.map(([filters]) => queries.filter(query => filters.predicate(query)).map(query => query.queryKey[1]));
  return { queryClient: { resetQueries: reset, getQueriesData: held } as unknown as QueryClient, forgotten, queries };
}

/** A read of the patient's visit, open, giving the opening it was read under, or saying there is none. */
const readOf = (patientId: string, encounterId: string, breakGlass: { encounterId: string | null; expiresAt: string } | null) =>
  ({ patient: { id: patientId }, encounter: { id: encounterId, status: "open" }, breakGlass });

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

  it("forgets the patient's visits' reads a second after it lapses, whatever screen is shown, and is said no more", () => {
    const { queryClient, forgotten } = client("p-1");
    keepOpening(queryClient, { patientId: "p-1", encounterId: "e-1", expiresAt: "2026-12-10T08:10:00.000Z" });
    expect(openingOf("p-1", new Date())).toMatchObject({ encounterId: "e-1" });
    vi.advanceTimersByTime(10 * 60_000);
    expect(forgotten()).toEqual([]);
    vi.advanceTimersByTime(1000);
    expect(forgotten()).toEqual([["e-1", "e-2", "e-4"]]);
    expect(openingOf("p-1", new Date())).toBeNull();
  });

  it("withholds the patient's visits' reads from the moment it lapses, though what it showed goes a second later, and says so to the screens", () => {
    const { queryClient, forgotten } = client("p-4");
    const told = vi.fn();
    const stop = watchOpenings(told);
    keepOpening(queryClient, { patientId: "p-4", encounterId: "e-1", expiresAt: "2026-12-10T08:10:00.000Z" });
    told.mockClear();
    vi.advanceTimersByTime(10 * 60_000 - 1);
    expect(readsWithheld(new Date(), "p-4")).toBe(false);
    vi.advanceTimersByTime(1);
    expect([readsWithheld(new Date(), "p-4"), told.mock.calls.length > 0, forgotten()]).toEqual([true, true, []]);
    vi.advanceTimersByTime(1000);
    expect([readsWithheld(new Date(), "p-4"), forgotten()]).toEqual([false, [["e-1", "e-2", "e-4"]]]);
    stop();
  });

  it("withholds them though its timer is late, as a hidden page's are", () => {
    const { queryClient, forgotten } = client("p-5");
    keepOpening(queryClient, { patientId: "p-5", encounterId: null, expiresAt: "2026-12-10T08:01:00.000Z" });
    vi.setSystemTime(new Date("2026-12-10T09:00:00.000Z"));
    expect([readsWithheld(new Date(), "p-5"), forgotten()]).toEqual([true, []]);
    endLapsed();
    expect([readsWithheld(new Date(), "p-5"), forgotten()]).toEqual([false, [["e-1", "e-2", "e-4"]]]);
  });

  it("tells no screen when an opening kept is kept again, as each read of the visit gives it", () => {
    const { queryClient } = client("p-6");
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

  it("forgets the patient's other visits' reads once a read shows its visit closed, and nothing more when it would have lapsed", () => {
    const { queryClient, forgotten } = client("p-2");
    keepOpening(queryClient, { patientId: "p-2", encounterId: "e-2", expiresAt: "2026-12-10T12:00:00.000Z" });
    endClosed({ encounter: { id: "e-1", status: "closed" } });
    endClosed({ encounter: { id: "e-2", status: "open" } });
    expect(forgotten()).toEqual([]);
    endClosed({ encounter: { id: "e-2", status: "closed" } });
    expect(forgotten()).toEqual([["e-1", "e-4"]]);
    expect(openingOf("p-2", new Date())).toBeNull();
    vi.advanceTimersByTime(5 * 60 * 60_000);
    expect(forgotten()).toHaveLength(1);
  });

  it("ends it on time though this computer's clock is put back meanwhile, by its steady timer", () => {
    const { queryClient, forgotten } = client("p-7");
    keepOpening(queryClient, { patientId: "p-7", encounterId: "e-1", expiresAt: "2026-12-10T08:10:00.000Z" });
    vi.setSystemTime(new Date("2026-12-10T07:00:00.000Z"));
    vi.advanceTimersByTime(10 * 60_000);
    expect([readsWithheld(new Date(), "p-7"), openingOf("p-7", new Date())]).toEqual([true, null]);
    vi.advanceTimersByTime(1000);
    expect([readsWithheld(new Date(), "p-7"), forgotten()]).toEqual([false, [["e-1", "e-2", "e-4"]]]);
  });

  it("shows no read given with an opening that has ended, though it came too late to be kept", () => {
    const patient = { id: "p-10" };
    expect(mayShow({ patient, breakGlass: { expiresAt: "2026-12-10T08:00:00.000Z" } }, new Date(), readBegins())).toBe(false);
    expect(mayShow({ patient, breakGlass: { expiresAt: "2026-12-10T08:00:01.000Z" } }, new Date(), readBegins())).toBe(true);
    expect(mayShow({ patient, breakGlass: null }, new Date(), readBegins())).toBe(true);
  });

  it("ends the patient's openings kept before a read that gives none began, and not one kept since, nor another patient's", () => {
    const { queryClient, forgotten } = client("p-8");
    keepOpening(queryClient, { patientId: "p-8", encounterId: "e-1", expiresAt: "2026-12-10T09:00:00.000Z" });
    keepOpening(queryClient, { patientId: "p-9", encounterId: null, expiresAt: "2026-12-10T09:00:00.000Z" });
    const since = readBegins();
    keepOpening(queryClient, { patientId: "p-8", encounterId: null, expiresAt: "2026-12-10T10:00:00.000Z" });

    endAbsent({ patient: { id: "p-8" }, encounter: { id: "e-2" } }, since);

    expect(forgotten()).toEqual([["e-1", "e-4"]]);
    expect([openingOf("p-8", new Date())?.encounterId, openingOf("p-9", new Date())?.encounterId]).toEqual([null, null]);
    endAbsent({ patient: { id: "p-8" }, encounter: { id: "e-2" } }, readBegins());
    expect([forgotten(), openingOf("p-8", new Date())]).toEqual([[["e-1", "e-4"], ["e-1", "e-4"]], null]);
  });

  it("neither keeps nor shows an opening a slow read gives once a read of the patient begun after it gave none, and tells the screens", () => {
    const none = { patient: { id: "p-11" }, encounter: { id: "e-1" }, breakGlass: null };
    const read = { ...none, breakGlass: { expiresAt: "2026-12-10T09:00:00.000Z" } };
    const slow = readBegins();
    const later = readBegins();
    const told = vi.fn();
    const stop = watchOpenings(told);
    expect(overtaken(read, slow)).toBe(false);

    endAbsent(none, later);

    expect([overtaken(read, slow), mayShow(read, new Date(), slow), told.mock.calls.length > 0]).toEqual([true, false, true]);
    expect([overtaken(read, readBegins()), overtaken({ ...read, patient: { id: "p-12" } }, slow), overtaken(none, slow)]).toEqual([false, false, false]);
    told.mockClear();
    endAbsent(none, slow);
    expect([overtaken(read, slow), told.mock.calls.length]).toEqual([true, 0]);
    stop();
  });

  it("looks again when told to, as when the screen is looked at after its timers were held back", () => {
    const { queryClient, forgotten } = client("p-3");
    keepOpening(queryClient, { patientId: "p-3", encounterId: null, expiresAt: "2026-12-10T08:01:00.000Z" });
    vi.setSystemTime(new Date("2026-12-10T08:30:00.000Z"));
    endLapsed();
    expect(forgotten()).toEqual([["e-1", "e-2", "e-4"]]);
  });

  it("withholds and forgets only the reads of the patient whose opening ended, and those not read yet", () => {
    const { queryClient, forgotten } = client("p-13");
    keepOpening(queryClient, { patientId: "p-13", encounterId: null, expiresAt: "2026-12-10T08:10:00.000Z" });
    keepOpening(queryClient, { patientId: "p-14", encounterId: null, expiresAt: "2026-12-10T09:00:00.000Z" });
    vi.advanceTimersByTime(10 * 60_000);
    const other = { patient: { id: "p-14" }, breakGlass: { expiresAt: "2026-12-10T09:00:00.000Z" } };
    expect([readsWithheld(new Date(), "p-13"), readsWithheld(new Date(), "p-14"), mayShow(other, new Date(), readBegins())]).toEqual([true, false, true]);
    vi.advanceTimersByTime(1000);
    expect([forgotten(), openingOf("p-14", new Date())?.patientId]).toEqual([[["e-1", "e-2", "e-4"]], "p-14"]);
  });

  it("judges a read kept by when it began, though a read of the visit begun since gave none and was put aside, and one read since that gives the opening again is shown", () => {
    const { queryClient } = client("p-15");
    const open = { encounterId: "e-15", expiresAt: "2026-12-10T09:00:00.000Z" };
    const shown = begunAt(readOf("p-15", "e-15", open), readBegins());
    readAnswered(queryClient, shown, readStart(shown));
    expect(mayShow(shown, new Date(), readStart(shown))).toBe(true);

    readAnswered(queryClient, readOf("p-15", "e-15", null), readBegins());
    expect([overtaken(shown, readStart(shown)), mayShow(shown, new Date(), readStart(shown))]).toEqual([true, false]);

    const again = begunAt(readOf("p-15", "e-15", open), readBegins());
    readAnswered(queryClient, again, readStart(again));
    expect([mayShow(again, new Date(), readStart(again)), readStart({ ...again })]).toEqual([true, 0]);
  });

  it("ends an opening a read gave once a read of the patient begun after that one, though answered later, gives none; one a later read gave again stands", () => {
    const { queryClient, forgotten } = client("p-16");
    const open = { encounterId: "e-1", expiresAt: "2026-12-10T09:00:00.000Z" };
    const first = readBegins();
    const second = readBegins();
    readAnswered(queryClient, readOf("p-16", "e-1", open), first);
    expect(openingOf("p-16", new Date())).toMatchObject(open);
    readAnswered(queryClient, readOf("p-16", "e-2", null), second);
    expect([openingOf("p-16", new Date()), forgotten()]).toEqual([null, [["e-1", "e-4"]]]);

    const before = readBegins();
    const absent = readBegins();
    const after = readBegins();
    readAnswered(queryClient, readOf("p-16", "e-1", open), before);
    readAnswered(queryClient, readOf("p-16", "e-1", open), after);
    readAnswered(queryClient, readOf("p-16", "e-2", null), absent);
    expect(openingOf("p-16", new Date())).toMatchObject(open);
  });

  it("keeps no opening a read gives that has ended by the time it answers, and reads that visit again once, a second after it ended, if it still holds that read", () => {
    const ended = { encounterId: "e-5", expiresAt: "2026-12-10T07:59:59.500Z" };
    const standing = { encounterId: null, expiresAt: "2026-12-10T09:00:00.000Z" };
    const { queryClient, forgotten } = client("p-17", [
      { queryKey: ["encounters", "e-5", "consultation"], state: { data: readOf("p-17", "e-5", ended) } },
      { queryKey: ["encounters", "e-6", "consultation"], state: { data: readOf("p-17", "e-6", standing) } },
    ]);
    readAnswered(queryClient, readOf("p-17", "e-5", ended), readBegins());
    expect(openingOf("p-17", new Date())).toBeNull();
    vi.advanceTimersByTime(499);
    expect(forgotten()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(forgotten()).toEqual([["e-5"]]);

    readAnswered(queryClient, readOf("p-17", "e-5", ended), readBegins());
    vi.advanceTimersByTime(2000);
    expect([openingOf("p-17", new Date()), forgotten()]).toEqual([null, [["e-5"]]]);
  });

  it("reads that visit again when a later read gives the ended opening, if none held it a second after it ended, as when its answer was put aside", () => {
    const ended = { encounterId: "e-7", expiresAt: "2026-12-10T07:59:59.500Z" };
    const { queryClient, forgotten, queries } = client("p-18");
    readAnswered(queryClient, readOf("p-18", "e-7", ended), readBegins());
    vi.advanceTimersByTime(500);
    expect(forgotten()).toEqual([]);

    queries.push({ queryKey: ["encounters", "e-7", "consultation"], state: { data: readOf("p-18", "e-7", ended) } });
    readAnswered(queryClient, readOf("p-18", "e-7", ended), readBegins());
    vi.advanceTimersByTime(0);
    expect(forgotten()).toEqual([["e-7"]]);
  });
});

import type { QueryClient } from "@tanstack/react-query";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Consultation } from "@/lib/consultation";

import { chooseFacility, workIn } from "@/lib/facility";

import { changeConsultation, readConsultation } from "./use-consultation";
import { endLapsed, mayShow, readAnswered, readBegins, readStart } from "./use-openings";

const open = { encounterId: "e-c1", expiresAt: "2026-12-10T09:00:00.000Z" };

/** The visit read, under the reader's opening, or saying they have none. */
const readOf = (breakGlass: typeof open | null, patientId = "p-c1") =>
  ({ patient: { id: patientId }, encounter: { id: "e-c1", status: "open" }, breakGlass }) as unknown as Consultation;

/** A query client holding one consultation read, as the doctor's writes change it. */
function cached() {
  const cache: { read?: Consultation } = {};
  const queryClient = {
    resetQueries: vi.fn(async () => {}),
    setQueryData: (_key: unknown, update: (known?: Consultation) => Consultation | undefined) => {
      cache.read = update(cache.read);
    },
  } as unknown as QueryClient;
  return { cache, queryClient };
}

/** Answers each send in turn. */
const sends = (...answers: (() => Promise<Consultation>)[]) => () => answers.shift()!();

describe("the consultation read", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T08:00:00.000Z"));
  });
  afterEach(() => {
    vi.setSystemTime(new Date("2027-01-01T00:00:00.000Z"));
    endLapsed();
    vi.useRealTimers();
  });

  it("shown, is hidden once a read begun after it gives none, though that answer was put aside for a note saved under it and the read sent after it fails", async () => {
    const { cache, queryClient } = cached();
    cache.read = await readConsultation(queryClient, "e-c1", sends(async () => readOf(open)));
    expect(mayShow(cache.read, new Date(), readStart(cache.read))).toBe(true);

    const again = readConsultation(queryClient, "e-c1", sends(
      async () => {
        changeConsultation(queryClient, "e-c1", known => ({ ...known }), null);
        return readOf(null);
      },
      async () => {
        throw new Error("No connection");
      },
    ));

    await expect(again).rejects.toThrow("No connection");
    expect(mayShow(cache.read, new Date(), readStart(cache.read))).toBe(false);
  });

  it("is weighed from when the send that gave it began, not the first put aside, and a change the doctor makes keeps that", async () => {
    const { cache, queryClient } = cached();
    const read = readConsultation(queryClient, "e-c1", sends(
      async () => {
        changeConsultation(queryClient, "e-c1", known => ({ ...known }), null);
        // Meanwhile a read of another of the patient's visits says the doctor has no opening: then they open the record again.
        readAnswered(queryClient, { ...readOf(null, "p-c2"), encounter: { id: "e-c2", status: "open" } } as Consultation, readBegins());
        return readOf(open, "p-c2");
      },
      async () => readOf(open, "p-c2"),
    ));
    cache.read = await read;
    expect(mayShow(cache.read, new Date(), readStart(cache.read))).toBe(true);

    const begun = readStart(cache.read);
    changeConsultation(queryClient, "e-c1", known => ({ ...known }), null);
    expect([readStart(cache.read), mayShow(cache.read, new Date(), readStart(cache.read))]).toEqual([begun, true]);
  });

  it("takes no answer to a write made at a facility the tab has left since, and takes them again once it is back", async () => {
    workIn("f-main");
    try {
      const { cache, queryClient } = cached();
      cache.read = await readConsultation(queryClient, "e-c1", sends(async () => readOf(open)));
      workIn("f-west");
      changeConsultation(queryClient, "e-c1", known => ({ ...known, breakGlass: null }), "f-main");
      expect(cache.read.breakGlass).toEqual(open);
      workIn("f-main");
      changeConsultation(queryClient, "e-c1", known => ({ ...known, breakGlass: null }), "f-main");
      expect(cache.read.breakGlass).toBeNull();
    }
    finally {
      chooseFacility(null);
    }
  });
});

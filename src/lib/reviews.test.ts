import { describe, expect, it } from "vitest";

import type { Consultation } from "./consultation";

import { ApiError } from "./api/refusal";
import { actionNeeded, allPages, asRead, diagnosisWords, notNormal, phoneOf, resultedWhen, reviewAction, reviewBody, reviewOver, reviewProblem, visitWords } from "./reviews";

const flags = (abnormal: boolean, hasCritical: boolean, visitOpen: boolean) => ({ abnormal, hasCritical, visitOpen });

describe("a result to review", () => {
  it("is not normal when a value is out of range or critical", () => {
    expect(notNormal(flags(false, false, true))).toBe(false);
    expect(notNormal(flags(true, false, true))).toBe(true);
    expect(notNormal(flags(false, true, true))).toBe(true);
  });

  it("needs what was done only when it is not normal and the patient has gone home", () => {
    expect(actionNeeded(flags(true, false, false))).toBe(true);
    expect(actionNeeded(flags(false, true, false))).toBe(true);
    expect(actionNeeded(flags(true, true, true))).toBe(false);
    expect(actionNeeded(flags(false, false, false))).toBe(false);
  });

  it("is still here only while both reads say so: the visit closes for good, and either read may be the later one", () => {
    const listed = { ...flags(true, false, true), resultId: "r-1" };
    expect(asRead(listed, undefined)).toBe(listed);
    expect(asRead(listed, { encounter: { status: "closed" } })).toEqual({ ...listed, visitOpen: false });
    expect(asRead({ ...listed, visitOpen: false }, { encounter: { status: "open" } }).visitOpen).toBe(false);
    expect(actionNeeded(asRead(listed, { encounter: { status: "closed" } }))).toBe(true);
  });

  it("needs what was done once the API refused it without, the visit having closed since it was read", () => {
    const refused = (code: string) => new ApiError({ kind: "refused", code, message: "", fields: {} }, 409);
    expect(actionNeeded(flags(true, false, true), refused("action_needed"))).toBe(true);
    expect(actionNeeded(flags(true, false, true), refused("already_reviewed"))).toBe(false);
    expect(actionNeeded(flags(true, false, true), null)).toBe(false);
  });

  it("is marked read by one action, the result's own", () => {
    expect(reviewAction("r-1")).toBe("review:r-1");
  });
});

describe("marking it read", () => {
  const nothing = { code: null, note: "" };

  it("asks what was done only when it is needed", () => {
    expect(reviewProblem(nothing, false)).toBeNull();
    expect(reviewProblem(nothing, true)).toBe("choose");
    expect(reviewProblem({ code: "called_back", note: "" }, true)).toBeNull();
  });

  it("asks for words with Something else", () => {
    expect(reviewProblem({ code: "other", note: "  " }, false)).toBe("say");
    expect(reviewProblem({ code: "other", note: "Sent to the district hospital" }, true)).toBeNull();
  });

  it("sends only what was said, trimmed", () => {
    expect(reviewBody(nothing)).toEqual({});
    expect(reviewBody({ code: null, note: "  Seen  " })).toEqual({ note: "Seen" });
    expect(reviewBody({ code: "advised_by_phone", note: " " })).toEqual({ action: "advised_by_phone" });
    expect(reviewBody({ code: "other", note: "Sent on" })).toEqual({ action: "other", note: "Sent on" });
  });
  it("is over once someone else marked it read, not when the API answers 404 or another refusal", () => {
    const refused = (code: string) => new ApiError({ kind: "refused", code, message: "", fields: {} }, 409);
    expect(reviewOver(refused("already_reviewed"))).toBe(true);
    expect(reviewOver(refused("not_reviewable"))).toBe(true);
    expect(reviewOver(refused("action_needed"))).toBe(false);
    expect(reviewOver(new ApiError({ kind: "not_found" }, 404))).toBe(false);
  });
});

describe("what the list and the panel say", () => {
  const today = "2026-12-10";

  it("says when the lab sent it: the time today, else the day too", () => {
    expect(resultedWhen("2026-12-10T06:05:00.000Z", today)).toBe("09:05");
    expect(resultedWhen("2026-12-09T17:30:00.000Z", today)).toBe("yesterday, 20:30");
    expect(resultedWhen("2026-12-05T08:00:00.000Z", today)).toBe("5 December, 11:00");
    // Past midnight in Nairobi is the next day, whatever the device says.
    expect(resultedWhen("2026-12-09T21:10:00.000Z", today)).toBe("00:10");
  });

  it("says the visit's day, kind and whether it is closed", () => {
    expect(visitWords({ id: "e1", kind: "opd", status: "closed", startedAt: "2026-12-09T05:00:00.000Z" } as Consultation["encounter"], today))
      .toBe("Yesterday, outpatient, closed");
    expect(visitWords({ id: "e2", kind: "emergency", status: "open", startedAt: "2026-12-10T05:00:00.000Z" } as Consultation["encounter"], today))
      .toBe("Today, emergency, still open");
  });

  it("gives the diagnoses still standing, the main one first", () => {
    const diagnosis = (title: string, rank: "principal" | "secondary", certainty: "provisional" | "confirmed", endedAt: string | null = null) =>
      ({ title, rank, certainty, endedAt }) as Consultation["diagnoses"][number];
    expect(diagnosisWords([])).toBe("None given");
    expect(diagnosisWords([
      diagnosis("Anaemia", "secondary", "provisional"),
      diagnosis("Malaria", "principal", "confirmed"),
      diagnosis("Typhoid", "secondary", "provisional", "2026-12-10T06:00:00.000Z"),
    ])).toBe("Malaria; Anaemia, not confirmed yet");
  });

  it("gives the patient's phone, else a contact's, else says there is none", () => {
    const kin = { id: "c1", name: "Juma Otieno", relationship: "Brother", phone: "+254711222333", idDocument: null, addedAt: "2026-11-01T06:00:00.000Z" };
    expect(phoneOf({ phone: "+254700100200", contacts: [kin] })).toEqual({ label: "Phone", phone: "0700 100 200" });
    expect(phoneOf({ phone: null, contacts: [{ ...kin, phone: null }, kin] }))
      .toEqual({ label: "Phone, brother Juma Otieno", phone: "0711 222 333" });
    expect(phoneOf({ phone: null, contacts: [] })).toEqual({ label: "Phone", phone: "None recorded" });
  });
});

describe("the list, read page by page", () => {
  /** The API's pages of `size` rows, each row seen or held back from the reader, held back once taken from its page. */
  const pages = (rows: ("seen" | "held")[], size: number) => {
    const offsets: number[] = [];
    const read = async (offset: number) => {
      offsets.push(offset);
      const page = rows.slice(offset, offset + size);
      return { results: page.filter(row => row === "seen"), restricted: page.filter(row => row === "held").length };
    };
    return { read, offsets };
  };

  it("goes on after a page full of rows, some held back, from after both, and counts every page's held back", async () => {
    const { read, offsets } = pages([...Array.from({ length: 99 }, () => "seen" as const), "held", "seen", "held"], 100);
    expect(await allPages(read, 100)).toEqual({ results: Array.from({ length: 100 }, () => "seen"), restricted: 2 });
    expect(offsets).toEqual([0, 100]);
  });

  it("goes on after a page of rows all held back", async () => {
    const { read, offsets } = pages([...Array.from({ length: 3 }, () => "held" as const), "seen"], 3);
    expect(await allPages(read, 3)).toEqual({ results: ["seen"], restricted: 3 });
    expect(offsets).toEqual([0, 3]);
  });
});


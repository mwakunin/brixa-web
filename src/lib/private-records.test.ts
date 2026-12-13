import { describe, expect, it } from "vitest";

import { closedBy, datesWords, glassProblem, glassReason, glassReasons, lapsed, nextLapse, openWords, stillOpen, withheld } from "./private-records";

describe("glassReasons", () => {
  it("offers the board's reasons, Other last", () => {
    expect(glassReasons.map(reason => reason.label)).toEqual(["Unconscious or cannot say", "Drug interactions", "Deciding on treatment", "Other"]);
  });
});

describe("glassProblem and glassReason", () => {
  it("asks for a reason, then words for Other", () => {
    expect(glassProblem({ code: null, note: "" })).toBe("choose");
    expect(glassProblem({ code: "other", note: "  " })).toBe("say");
    expect(glassProblem({ code: "interactions", note: "" })).toBeNull();
  });

  it("keeps the choice in words, with what was typed after it, on one line", () => {
    expect(glassReason({ code: "unconscious", note: "" })).toBe("Unconscious or cannot say");
    expect(glassReason({ code: "unconscious", note: " Found  collapsed.\nOn what medicines? " })).toBe("Unconscious or cannot say: Found collapsed. On what medicines?");
    expect(glassReason({ code: "other", note: "Asked by the family" })).toBe("Asked by the family");
  });
});

describe("withheld", () => {
  const record = (recordedAt: string) => ({ recordedAt });
  const lastVisit = (restricted: boolean) => ({ encounterId: "e0", startedAt: "2026-03-03T06:00:00.000Z", restricted, clinic: null, diagnoses: [], medicines: [] });

  it("counts each record not shown, and a private last visit, by Nairobi's day, oldest first", () => {
    // 22:30 UTC on 9 December is 01:30 on the 10th in Nairobi.
    const seen = withheld({ restricted: [record("2026-12-10T08:00:00.000Z"), record("2026-12-09T22:30:00.000Z")], lastVisit: lastVisit(true) });
    expect(seen).toEqual({ count: 3, dates: ["2026-03-03", "2026-12-10"] });
  });

  it("leaves out a last visit that is shown, and finds nothing withheld when nothing is", () => {
    expect(withheld({ restricted: [], lastVisit: lastVisit(false) })).toEqual({ count: 0, dates: [] });
    expect(withheld({ restricted: [], lastVisit: null })).toEqual({ count: 0, dates: [] });
  });
});

describe("datesWords", () => {
  const today = "2026-12-10";

  it("says one day, two with and, more with commas", () => {
    expect(datesWords(["2026-12-10"], today)).toBe("Today");
    expect(datesWords(["2026-03-03", "2026-12-10"], today)).toBe("3 March and today");
    expect(datesWords(["2025-05-12", "2026-06-03", "2026-08-03"], today)).toBe("12 May 2025, 3 June and 3 August");
  });
});

describe("stillOpen and openWords", () => {
  const open = { patientId: "p-1", encounterId: "e-1", expiresAt: "2026-12-10T11:32:00.000Z" };

  it("stands until it ends", () => {
    expect(stillOpen(open, new Date("2026-12-10T11:31:59.000Z"))).toBe(true);
    expect(stillOpen(open, new Date("2026-12-10T11:32:00.000Z"))).toBe(false);
    expect(stillOpen(null, new Date())).toBe(false);
  });

  it("says until when, in Nairobi's time, and the visit when it ends with it", () => {
    expect(openWords(open)).toBe("Private records open to you until 14:32, or until this visit closes. Each one you read is recorded.");
    expect(openWords({ ...open, encounterId: null })).toBe("Private records open to you until 14:32. Each one you read is recorded.");
  });
});

describe("the openings kept", () => {
  const one = { patientId: "p-1", encounterId: "e-1", expiresAt: "2026-12-10T11:32:00.000Z" };
  const other = { patientId: "p-2", encounterId: null, expiresAt: "2026-12-10T12:00:00.000Z" };

  it("are looked at again when they end, then a second after, when what they showed goes: a read again then is not given them in its last moment", () => {
    expect(lapsed([one, other], new Date("2026-12-10T11:32:00.999Z"))).toEqual([]);
    expect(lapsed([one, other], new Date("2026-12-10T11:32:01.000Z"))).toEqual([one]);
    expect(nextLapse([other, one], new Date("2026-12-10T11:00:00.000Z"))).toBe(new Date("2026-12-10T11:32:00.000Z").getTime());
    expect(nextLapse([other, one], new Date("2026-12-10T11:32:00.000Z"))).toBe(new Date("2026-12-10T11:32:01.000Z").getTime());
    expect(nextLapse([], new Date())).toBeNull();
  });

  it("end with their visit once a read shows it closed, and not for another visit's", () => {
    expect(closedBy([one, other], { encounter: { id: "e-1", status: "closed" } })).toEqual([one]);
    expect(closedBy([one, other], { encounter: { id: "e-1", status: "cancelled" } })).toEqual([one]);
    expect(closedBy([one, other], { encounter: { id: "e-1", status: "open" } })).toEqual([]);
    expect(closedBy([one, other], { encounter: { id: "e-9", status: "closed" } })).toEqual([]);
  });
});

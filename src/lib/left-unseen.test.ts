import { describe, expect, it } from "vitest";

import type { Visit } from "./visits";

import { choicesFor, closedWords, closingGroups, cameWords, leaveBody, type Left, leftWords, type OpenVisit, openVisitFlags, openVisitLine, stillToDo, visitHere, whereWords } from "./left-unseen";
import { NO_REASON } from "./reasons";

const today = "2026-12-14";
const none = { testsToCollect: 0, resultsToCome: 0, medicinesToGive: 0, servicesToDo: 0 };

function visit(overrides: Partial<Visit>): Visit {
  return {
    id: "e-1",
    patientId: "p-1",
    kind: "opd",
    status: "open",
    startedAt: "2026-12-14T06:05:00.000Z",
    endedAt: null,
    closedHow: null,
    cancelReason: null,
    parentEncounterId: null,
    queue: { entryId: "q-1", servicePointId: "sp-1", servicePointName: "Triage", status: "waiting", joinedAt: "2026-12-14T06:05:00.000Z", servingAt: null },
    attending: null,
    admission: null,
    ...overrides,
  };
}

function open(overrides: Partial<OpenVisit>): OpenVisit {
  return {
    encounterId: "e-1",
    startedAt: "2026-12-14T06:05:00.000Z",
    patient: { id: "p-1", name: "John Kariuki", opNumber: "OP-000377" },
    queue: { entryId: "q-1", servicePointId: "sp-1", servicePointName: "Triage", status: "waiting", joinedAt: "2026-12-14T06:05:00.000Z", servingAt: null },
    seenAt: null,
    unfinished: none,
    owedCents: 0,
    state: "waiting",
    closesAt: "2026-12-15T06:05:00.000Z",
    ...overrides,
  };
}

function left(status: "open" | "closed", unfinished = none, owedCents = 0): Left {
  return { encounter: { ...visit({ status, queue: null }), closedHow: status === "closed" ? "left_unseen" : null }, unfinished, owedCents };
}

describe("what keeps a visit open", () => {
  it("is each kind of work still to do, by count, then the money owed", () => {
    expect(stillToDo({ testsToCollect: 1, resultsToCome: 2, medicinesToGive: 1, servicesToDo: 3 }, 50_000))
      .toEqual(["1 sample to collect", "2 results to come", "1 medicine to give", "3 services to do", "KES 500 owed"]);
  });

  it("is nothing when nothing is left", () => {
    expect(stillToDo(none, 0)).toEqual([]);
  });
});

describe("a patient marked as having left", () => {
  it("says the visit closed when it did", () => {
    expect(leftWords("John", left("closed"))).toEqual({ title: "John left without being seen.", detail: "The visit is closed, and stays on the record." });
  });

  it("says what keeps the visit open when it did not close", () => {
    expect(leftWords("John", left("open", { ...none, resultsToCome: 1 }, 50_000)))
      .toEqual({ title: "John is out of the queue.", detail: "The visit stays open: 1 result to come, KES 500 owed." });
  });
});

describe("the front desk's choices", () => {
  it("are all three while the patient waits", () => {
    expect(choicesFor(visit({}))).toEqual(["left", "queued", "opened"]);
  });

  it("are none while the patient is being seen: the clinician's", () => {
    expect(choicesFor(visit({ queue: { ...visit({}).queue!, status: "serving", servingAt: "2026-12-14T07:00:00.000Z" } }))).toEqual([]);
  });

  it("are only a visit opened by mistake, for a patient in no queue", () => {
    expect(choicesFor(visit({ queue: null }))).toEqual(["opened"]);
  });

  it("find the visit open here, an outpatient visit or an emergency, never an admission", () => {
    const admitted = visit({ id: "e-ipd", kind: "ipd" });
    const emergency = visit({ id: "e-em", kind: "emergency" });

    expect(visitHere([admitted, visit({ id: "e-old", status: "closed" }), emergency])).toBe(emergency);
    expect(visitHere([admitted])).toBeNull();
  });
});

describe("what the front desk sends", () => {
  // The visit as shown goes with what is sent: read again while the answer is awaited, it may be closed already.
  it("is the visit alone for a patient who left", () => {
    expect(leaveBody(visit({}), "left", NO_REASON)).toEqual({ ok: true, body: { how: "left", visit: visit({}) } });
  });

  it("is the queue's entry for a patient queued by mistake, with the queue's name for the Done", () => {
    expect(leaveBody(visit({}), "queued", NO_REASON)).toEqual({ ok: true, body: { how: "queued", visit: visit({}), entryId: "q-1", point: "Triage" } });
  });

  it("asks again for a patient queued by mistake who is in no queue now", () => {
    expect(leaveBody(visit({ queue: null }), "queued", NO_REASON)).toEqual({ ok: false, problem: "choose" });
  });

  it("is the reason as one line for a visit opened by mistake", () => {
    const wrong = { code: "wrong_patient" as const, note: "  meant  his brother " };
    const other = { code: "other" as const, note: "Test visit" };

    expect(leaveBody(visit({}), "opened", wrong))
      .toEqual({ ok: true, body: { how: "opened", visit: visit({}), reason: "Opened for the wrong patient: meant his brother", pick: wrong } });
    expect(leaveBody(visit({}), "opened", other))
      .toEqual({ ok: true, body: { how: "opened", visit: visit({}), reason: "Test visit", pick: other } });
  });

  it("asks for a reason, and for a few words with Other", () => {
    expect(leaveBody(visit({}), "opened", NO_REASON)).toEqual({ ok: false, problem: "choose" });
    expect(leaveBody(visit({}), "opened", { code: "other", note: " " })).toEqual({ ok: false, problem: "say" });
    // The API keeps 3 characters at least.
    expect(leaveBody(visit({}), "opened", { code: "other", note: " ab " })).toEqual({ ok: false, problem: "say" });
  });
});

describe("the visit, as the front desk says it", () => {
  it("says when it began, on Nairobi's clock", () => {
    expect(cameWords(visit({}), today)).toBe("Today at 09:05, outpatient visit");
    expect(cameWords(visit({ startedAt: "2026-12-13T15:00:00.000Z", kind: "emergency" }), today)).toBe("Yesterday at 18:00, emergency");
  });

  it("says where the patient is", () => {
    expect(whereWords(visit({}))).toBe("Waiting for Triage");
    expect(whereWords(visit({ queue: { ...visit({}).queue!, servicePointName: "General OPD", status: "serving" } }))).toBe("Being seen at General OPD");
    expect(whereWords(visit({ queue: null }))).toBe("In no queue");
  });
});

describe("the list at closing", () => {
  it("groups the visits by what the API says of each, keeping its order", () => {
    const a = open({ encounterId: "a" });
    const b = open({ encounterId: "b", state: "unfinished" });
    const c = open({ encounterId: "c", state: "nothing_left" });
    const d = open({ encounterId: "d" });

    expect(closingGroups([a, b, c, d])).toEqual({ waiting: [a, d], unfinished: [b], nothingLeft: [c] });
  });

  it("says where a patient never called in waits, and since when", () => {
    expect(openVisitLine(open({}), today)).toBe("Waiting for Triage since 09:05");
    expect(openVisitLine(open({ queue: { ...open({}).queue!, joinedAt: "2026-12-13T12:40:00.000Z" } }), today)).toBe("Waiting for Triage since 13 December, 15:40");
  });

  it("says what keeps a visit with work not finished open", () => {
    const owes = open({ state: "unfinished", queue: null, seenAt: "2026-12-14T07:20:00.000Z", owedCents: 50_000 });
    const sample = open({ state: "unfinished", queue: null, unfinished: { ...none, testsToCollect: 1 } });
    const serving = open({ state: "unfinished", queue: { ...open({}).queue!, servicePointName: "General OPD", status: "serving", servingAt: "2026-12-14T08:00:00.000Z" } });

    expect(openVisitLine(owes, today)).toBe("Seen at 10:20 · KES 500 owed");
    expect(openVisitLine(sample, today)).toBe("Came at 09:05 · 1 sample to collect");
    expect(openVisitLine(serving, today)).toBe("With General OPD since 11:00");
  });

  it("flags work not finished and money owed in words", () => {
    expect(openVisitFlags(open({ state: "unfinished", owedCents: 50_000 }))).toEqual(["Owes money"]);
    expect(openVisitFlags(open({ state: "unfinished", unfinished: { ...none, medicinesToGive: 1 }, owedCents: 50_000 }))).toEqual(["Not finished", "Owes money"]);
    expect(openVisitFlags(open({ state: "unfinished", queue: { ...open({}).queue!, status: "serving" } }))).toEqual(["Not finished"]);
  });

  it("says when a visit with nothing left closes by itself", () => {
    const seen = open({ state: "nothing_left", queue: null, seenAt: "2026-12-14T08:00:00.000Z" });
    const never = open({ state: "nothing_left", queue: null });
    const older = open({ state: "nothing_left", queue: null, startedAt: "2026-12-13T06:05:00.000Z", closesAt: "2026-12-14T06:05:00.000Z" });
    const later = open({ state: "nothing_left", queue: null, closesAt: "2026-12-16T06:05:00.000Z" });

    expect(openVisitLine(seen, today)).toBe("Seen at 11:00 · closes by itself within 15 minutes");
    expect(openVisitLine(never, today)).toBe("Came at 09:05 · closes by itself at 09:05 tomorrow");
    expect(openVisitLine(older, today)).toBe("Came at 13 December, 09:05 · closes by itself at 09:05");
    expect(openVisitLine(later, today)).toBe("Came at 09:05 · closes by itself on 16 December at 09:05");
  });
});

describe("closing the visits of those who left", () => {
  it("says how many closed, and each that did not, and why", () => {
    const words = closedWords([
      { encounterId: "a", name: "John", kind: "closed" },
      { encounterId: "b", name: "Peter", kind: "open", what: ["KES 500 owed"] },
      { encounterId: "c", name: "Mary", kind: "refused", why: "The patient is being seen; the clinician finishes with them first" },
      { encounterId: "d", name: "Grace", kind: "closed" },
    ]);

    expect(words).toEqual({
      title: "2 visits closed: left without being seen.",
      lines: ["Peter's visit stays open: KES 500 owed.", "Mary: not closed. The patient is being seen; the clinician finishes with them first"],
    });
  });

  it("says when none closed", () => {
    expect(closedWords([{ encounterId: "a", name: "John", kind: "open", what: [] }])).toEqual({ title: "No visit was closed.", lines: ["John's visit stays open."] });
  });
});

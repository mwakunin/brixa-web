import { describe, expect, it, vi } from "vitest";

import type { Acted, AnalyteToGive, CheckGroup, LabResult, Specimen } from "./lab";
import type { CheckDraft, EnterSent, LabDone, Pressed, ReleaseSent, ResultDraft, VerifySent } from "./lab-press";

import { apiTime } from "./api/clock";
import { ApiError } from "./api/refusal";
import { type Action, READY, settle, toSend, waitingIn, type WriteState } from "./api/repeat-safe";
import { clockTime } from "./dates";
import { reasonText } from "./lab";
import { actedHere, checkWork, emptyCheckDraft, emptyResultDraft, markSaid, pressCheck, pressOutcome, pressResults, refusalSaid, resultWork, toldCovering, typedAsSent, wasSaid } from "./lab-press";

const me = { membershipId: "m-peter", name: "Peter Njoroge" };
const patient = { id: "p-1", name: "Amina Njeri", opNumber: "OP1", sex: "female" as const, ageYears: 29 };
const analyte = (item: string): AnalyteToGive => ({ id: `a-${item}`, code: "X", name: "Value", resultType: "numeric", unit: null, choices: null, required: true, range: null });

/** Numbers that look random and are the same on every run, so a failure is the same failure again. */
function numbers(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** `missing` is a 404 that says nothing of the result: the API answers one for a membership or a facility it does not know. */
type Outcome = "ok" | "lost" | "dropped" | "failed" | "missing";

/** The API's rules for results, with its Idempotency-Key: a repeated key answers as it first did. */
class Lab {
  readonly results = new Map<string, LabResult>();
  readonly broken: string[] = [];
  /** Which results each call to a doctor was about, by the name it was recorded under. */
  readonly calls = new Map<string, string[]>();
  /** A minute on at each release or verification, so each has a time of its own. */
  private minutes = 0;
  outcome: () => Outcome = () => "ok";
  private readonly answers = new Map<string, unknown>();
  private readonly states = new Map<string, WriteState<unknown, unknown>>();

  constructor(readonly critical: (item: string) => boolean) {}

  add(item: string, over: Partial<LabResult> = {}): LabResult {
    const result: LabResult = {
      id: `r-${item}`, orderId: "o-1", encounterId: "e-1", patient, requestedBy: null, orderItemId: item, specimenId: "s-1",
      accessionNumber: "L-1", code: item, name: item, version: 1, correctionReason: null, status: "entered",
      enteredAt: "2026-11-30T07:00:00.000Z", enteredBy: me, releasedAt: null, releaseReason: null, verifiedAt: null,
      verifiedBy: null, hasCritical: this.critical(item), told: null, values: [], ...over,
    };
    this.results.set(item, result);
    return result;
  }

  byId(id: string): LabResult {
    return [...this.results.values()].find(result => result.id === id)!;
  }

  enter({ body }: EnterSent): LabResult {
    if (this.results.has(body.orderItemId)) {
      this.broken.push(`entered ${body.orderItemId} twice`);
      throw refusal("reason_needed");
    }
    return this.add(body.orderItemId);
  }

  act(to: "released" | "verified", { resultId, body }: ReleaseSent | VerifySent): Acted {
    const result = this.byId(resultId);
    if (result.status === "verified" || (to === "released" && result.status !== "entered"))
      throw refusal("not_pending");
    if (to === "released" && !("reason" in body && body.reason))
      this.broken.push(`released ${resultId} with no reason`);
    if (result.hasCritical && !result.told) {
      if (!body.told)
        throw refusal("told_needed");
      if (!this.calls.get(body.told.name)?.includes(resultId))
        this.broken.push(`${resultId} went out with a call that was not about it`);
    }
    const at = new Date(Date.UTC(2026, 10, 30, 6, this.minutes++)).toISOString();
    const acted = {
      ...result,
      status: to,
      ...(to === "released" ? { releasedAt: at, releaseReason: "reason" in body ? body.reason : null } : { verifiedAt: at }),
      told: body.told ? { ...body.told, at: "" } : result.told,
      report: null,
    };
    this.results.set(result.orderItemId, acted);
    return acted;
  }

  waiting<Body>(name: string): Body | null {
    return (waitingIn(this.states.get(name) ?? READY)?.body as Body | undefined) ?? null;
  }

  /** One repeat-safe write, as `useRepeatSafe` sends it, whose answer may be lost on the way there or back. */
  async send<Body, Result>(name: string, body: Body, write: (body: Body) => Result): Promise<WriteState<Body, Result>> {
    const action = toSend((waitingIn(this.states.get(name) ?? READY) as Action<Body> | null), body, null);
    const outcome = this.outcome();
    let state: WriteState<Body, Result>;
    try {
      if (outcome === "dropped")
        throw new TypeError("offline");
      if (outcome === "failed" && !this.answers.has(action.key))
        throw new ApiError({ kind: "failed", requestId: "1" }, 500);
      if (outcome === "missing" && !this.answers.has(action.key))
        throw new ApiError({ kind: "not_found" }, 404);
      if (!this.answers.has(action.key))
        this.answers.set(action.key, write(action.body));
      if (outcome === "lost")
        throw new TypeError("offline");
      state = settle(action, { ok: true, result: this.answers.get(action.key) as Result });
    }
    catch (error) {
      state = settle<Body, Result>(action, { ok: false, error });
    }
    if (state.kind === "refused" && state.error instanceof ApiError && state.error.refusal.kind === "refused" && state.error.refusal.code === "told_needed")
      this.broken.push("sent a critical result with nobody told");
    this.states.set(name, state);
    return state;
  }
}

/**
 * What a desk has said it did, checked against the API as it is said: each
 * result once, with the time and the reason that are its own.
 */
class Said {
  readonly tests = new Set<string>();
  constructor(readonly lab: Lab) {}

  hear({ did }: Pressed) {
    for (const message of did) {
      if (message.kind === "collected")
        continue;
      for (const test of message.tests) {
        const result = this.lab.results.get(test)!;
        if (message.kind === "saved")
          continue;
        if (this.tests.has(test))
          this.lab.broken.push(`said ${test} twice`);
        this.tests.add(test);
        const own = message.kind === "released" ? [result.releasedAt, result.releaseReason] : [result.verifiedAt, null];
        if (message.at !== clockTime(new Date(own[0]!)) || (message.kind === "released" && message.reason !== own[1]))
          this.lab.broken.push(`said ${test} was ${message.kind} at ${message.at}${message.kind === "released" ? `, ${message.reason}` : ""}, not ${own}`);
      }
    }
  }

  /** Of the results known to be released or verified from here, the ones nothing was said of. */
  unsaid(known: Record<string, LabResult>) {
    return Object.values(known).filter(result => result.status !== "entered" && !this.tests.has(result.name)).map(result => result.name);
  }
}

let given = 0;
/** A reason no other press was given. */
const aReason = () => ({ kind: "other" as const, text: `Alone ${++given}` });
const refusal = (code: string) => new ApiError({ kind: "refused", code, message: code, fields: {} }, 409);
const called = (lab: Lab, about: LabResult[]) => {
  const name = `call ${lab.calls.size + 1}`;
  lab.calls.set(name, about.map(result => result.id));
  return { name, how: "phone" as const, when: { kind: "now" as const, at: null } };
};

/** The result panel, driven as its controls allow: nothing held is changed, and only an enabled button is pressed. */
class ResultDesk {
  draft: ResultDraft = emptyResultDraft;
  specimen: Specimen;
  readonly said: Said;
  /** What may happen at other desks, and the list be read again, while a press runs. */
  meanwhile: () => void = () => {};
  constructor(readonly lab: Lab, readonly items: string[]) {
    this.said = new Said(lab);
    this.specimen = {
      id: "s-1", accessionNumber: "L-1", orderId: "o-1", encounterId: "e-1", urgency: "routine", specimenType: "blood", status: "received", collectedAt: "",
      collectedBy: me, receivedAt: null, rejectedAt: null, rejectionReason: null, rejectionNote: null, recollectionOf: null, patient, requestedBy: null,
      tests: items.map(item => ({ orderItemId: item, code: item, name: item, unpaid: false, analytes: [analyte(item)], result: null })),
    };
  }

  waiting = () => ({ enter: this.lab.waiting<EnterSent>("enter"), release: this.lab.waiting<ReleaseSent>("release") });
  work = () => resultWork(this.specimen, this.draft, this.waiting());
  refresh() {
    this.specimen = { ...this.specimen, tests: this.specimen.tests.map((test) => {
      const result = this.lab.results.get(test.orderItemId);
      return { ...test, result: result ? { id: result.id, status: result.status } : null };
    }) };
  }

  enabled(intent: "release" | "save") {
    const { finished, tryAgain } = this.work();
    return !finished && (tryAgain === null || tryAgain === intent);
  }

  type(item: string) {
    if (!this.work().held && this.work().open.some(test => test.orderItemId === item))
      this.draft = { ...this.draft, typed: { ...this.draft.typed, [`a-${item}`]: "5" } };
  }

  giveReason() {
    if (!this.work().held && !this.work().finished)
      this.draft = { ...this.draft, reason: aReason() };
  }

  tell() {
    const { asked, held } = this.work();
    if (!held && asked.length > 0)
      this.draft = { ...this.draft, told: called(this.lab, asked), toldFor: asked.map(result => result.id) };
  }

  async press(intent: "release" | "save") {
    if (!this.enabled(intent))
      return null;
    const sent = async <Body, Result>(name: string, body: Body, write: (body: Body) => Result) => {
      this.meanwhile();
      const ended = await this.lab.send(name, body, write);
      this.meanwhile();
      return ended;
    };
    const ended = await pressResults(intent, { latest: () => this.specimen, draft: this.draft, waiting: this.waiting() }, {
      enter: body => sent("enter", body, body => this.lab.enter(body)),
      release: body => sent("release", body, body => this.lab.act("released", body)),
    }, (update) => {
      this.draft = update(this.draft);
    });
    if (ended.kind === "done" && (this.draft.reason !== null || this.draft.told.name !== ""))
      this.lab.broken.push("a reason or a call was carried over a Done");
    for (const message of ended.did) {
      for (const name of message.kind === "saved" ? message.tests : []) {
        this.accounted.add(name);
        if (["released", "verified"].includes(this.specimen.tests.find(test => test.name === name)?.result?.status ?? ""))
          this.lab.broken.push(`said ${name} was saved for a second person, when the list showed it dealt with`);
      }
    }
    this.said.hear(ended);
    const unsaid = this.said.unsaid(this.draft.results);
    if (unsaid.length > 0)
      this.lab.broken.push(`released ${unsaid.join(", ")}, and said nothing of it`);
    return ended;
  }

  /** Results the desk said were saved for a second person, or that were left behind with the desk: the list's to bring back. */
  readonly accounted = new Set<string>();
  /** Results the API still holds as entered that nothing here accounts for: work the panel has lost sight of. */
  forgotten = () => [...this.lab.results.values()].filter(result => result.status === "entered" && !this.accounted.has(result.name)).map(result => result.name);

  /** Whether any work begun here is still unfinished. */
  begun = () => this.work().waits !== null || this.work().toRelease.length > 0 || this.work().typed.length > 0;
}

/** The check panel, driven the same way. */
class CheckDesk {
  draft: CheckDraft = emptyCheckDraft;
  group: CheckGroup;
  readonly said: Said;
  constructor(readonly lab: Lab, readonly mode: "verify" | "release", items: string[]) {
    this.said = new Said(lab);
    items.forEach(item => lab.add(item));
    this.group = { specimenId: "s-1", mode, results: [...lab.results.values()] };
  }

  waiting = () => this.lab.waiting<ReleaseSent | VerifySent>("act");
  work = () => checkWork(this.group, this.draft, this.waiting()?.resultId ?? null);
  /** The worklist read again; once it lists none of them, the panel keeps what it showed. */
  refresh() {
    const results = [...this.lab.results.values()].filter(result => result.status === "entered");
    if (results.length > 0)
      this.group = { ...this.group, results };
  }

  giveReason() {
    if (!this.work().held && !this.work().finished)
      this.draft = { ...this.draft, reason: aReason() };
  }

  tell() {
    const { asked, held } = this.work();
    if (!held && asked.length > 0)
      this.draft = { ...this.draft, told: called(this.lab, asked), toldFor: asked.map(result => result.id) };
  }

  async press() {
    if (this.work().finished)
      return null;
    const ended = await pressCheck({ group: this.group, draft: this.draft, waiting: this.waiting() }, sent =>
      this.lab.send("act", sent, body => this.lab.act(this.mode === "verify" ? "verified" : "released", body)), (update) => {
      this.draft = update(this.draft);
    });
    if (ended.kind === "done" && (this.draft.reason !== null || this.draft.told.name !== ""))
      this.lab.broken.push("a reason or a call was carried over a Done");
    this.said.hear(ended);
    const unsaid = this.said.unsaid(this.draft.acted);
    if (unsaid.length > 0)
      this.lab.broken.push(`${this.mode} of ${unsaid.join(", ")}, and said nothing of it`);
    return ended;
  }
}

const RUNS = 4_000;
/** Seconds on a busy machine, past the five a test is given. */
const PATIENCE_MS = 30_000;

describe("whatever answers are lost, dropped or refused, in whatever order", () => {
  it("a specimen's results can always be finished, each entered once, and each critical one with a call about it", async () => {
    for (let seed = 1; seed <= RUNS; seed++) {
      const next = numbers(seed);
      const chance = (of: number) => next() < of;
      const items = ["A", "B", "C"].slice(0, 1 + Math.floor(next() * 3));
      const criticals = new Set(items.filter(() => chance(0.5)));
      const lab = new Lab(item => criticals.has(item));
      const desk = new ResultDesk(lab, items);
      const trail: string[] = [];
      const doing = (what: string) => trail.push(what);
      lab.outcome = () => (chance(0.45) ? "ok" : chance(0.5) ? "lost" : chance(0.5) ? "dropped" : chance(0.5) ? "failed" : "missing");
      desk.meanwhile = () => {
        for (const [item, result] of lab.results) {
          if (chance(0.1))
            lab.results.set(item, { ...result, status: "verified" });
        }
        if (chance(0.2))
          desk.refresh();
      };

      for (let turn = 0; turn < 14; turn++) {
        const item = items[Math.floor(next() * items.length)]!;
        const [what, act] = ([
          [`type ${item}`, () => desk.type(item)],
          [`type ${item}`, () => desk.type(item)],
          ["reason", () => desk.giveReason()],
          ["reason", () => desk.giveReason()],
          ["tell", () => desk.tell()],
          ["refresh", () => desk.refresh()],
          ["release", () => desk.press("release")],
          ["release", () => desk.press("release")],
          ["release", () => desk.press("release")],
          ["save", () => desk.press("save")],
          ["another verifies", () => {
            const result = lab.results.get(item);
            if (result && chance(0.4))
              lab.results.set(item, { ...result, status: "verified" });
          }],
          // Another desk and back: what was typed here is gone, and what waits for its answer is not. The worklist is
          // read again, as the desk has it read after every press.
          ["left and back", () => {
            if (chance(0.3)) {
              lab.results.forEach(result => desk.accounted.add(result.name));
              desk.draft = emptyResultDraft;
              desk.refresh();
            }
          }],
        ] as [string, () => unknown][])[Math.floor(next() * 12)]!;
        doing(what);
        await act();
      }

      // The connection is back: filling in what is asked, and pressing what is enabled, must finish it.
      lab.outcome = () => "ok";
      desk.meanwhile = () => {};
      for (let turn = 0; turn < 10 && desk.begun(); turn++) {
        doing("finish");
        desk.refresh();
        desk.giveReason();
        if (toldCovering(desk.draft.told, desk.draft.toldFor, desk.work().asked).name === "")
          desk.tell();
        await desk.press(desk.work().tryAgain ?? "release");
      }
      expect({ seed, trail, left: desk.begun(), forgotten: desk.forgotten(), broken: lab.broken }).toEqual({ seed, trail, left: false, forgotten: [], broken: [] });
    }
  }, PATIENCE_MS);

  it("a group to check can always be finished, whatever joins or leaves it meanwhile, and each critical one with a call about it", async () => {
    for (let seed = 1; seed <= RUNS; seed++) {
      const next = numbers(seed);
      const chance = (of: number) => next() < of;
      const criticals = new Set(["A", "B", "C", "D"].filter(() => chance(0.5)));
      const lab = new Lab(item => criticals.has(item));
      const desk = new CheckDesk(lab, chance(0.5) ? "verify" : "release", chance(0.5) ? ["A"] : ["A", "B"]);
      const trail: string[] = [];
      lab.outcome = () => (chance(0.45) ? "ok" : chance(0.5) ? "lost" : chance(0.5) ? "dropped" : chance(0.5) ? "failed" : "missing");

      for (let turn = 0; turn < 12; turn++) {
        const item = ["A", "B", "C", "D"][Math.floor(next() * 4)]!;
        const [what, act] = ([
          ["reason", () => desk.giveReason()],
          ["tell", () => desk.tell()],
          ["refresh", () => desk.refresh()],
          ["press", () => desk.press()],
          ["press", () => desk.press()],
          ["press", () => desk.press()],
          [`${item} joins`, () => lab.results.has(item) || lab.add(item)],
          [`another verifies ${item}`, () => {
            const result = lab.results.get(item);
            if (result && chance(0.4))
              lab.results.set(item, { ...result, status: "verified" });
          }],
          ["left and back", () => {
            if (chance(0.3))
              desk.draft = emptyCheckDraft;
          }],
        ] as [string, () => unknown][])[Math.floor(next() * 9)]!;
        trail.push(what);
        await act();
      }

      lab.outcome = () => "ok";
      desk.refresh();
      for (let turn = 0; turn < 10 && !desk.work().finished; turn++) {
        trail.push("finish");
        desk.refresh();
        desk.giveReason();
        if (toldCovering(desk.draft.told, desk.draft.toldFor, desk.work().asked).name === "")
          desk.tell();
        await desk.press();
      }
      const forgotten = [...lab.results.values()].filter(result => result.status === "entered").map(result => result.name);
      expect({ seed, trail, finished: desk.work().finished, forgotten, broken: lab.broken }).toEqual({ seed, trail, finished: true, forgotten: [], broken: [] });
    }
  }, PATIENCE_MS);
});

describe("what the review found", () => {
  /** A desk whose next answers come out as listed, then well. */
  function scripted(items: string[], criticals: string[], outcomes: Outcome[]) {
    const lab = new Lab(item => criticals.includes(item));
    lab.outcome = () => outcomes.shift() ?? "ok";
    return { lab, desk: new ResultDesk(lab, items) };
  }

  it("the last test's lost entry keeps Try again, though the worklist now shows its result", async () => {
    const { lab, desk } = scripted(["A"], [], ["lost"]);
    desk.type("A");
    desk.giveReason();
    await desk.press("release");
    desk.refresh();
    expect([desk.work().open, desk.work().finished, desk.enabled("release"), desk.enabled("save")]).toEqual([[], false, true, false]);
    expect(desk.work().shown[0]!.sent && typedAsSent(desk.work().shown[0]!.sent!)).toEqual({ "a-A": "5" });
    expect(await desk.press("release")).toMatchObject({ kind: "done", did: [{ kind: "released", tests: ["A"] }] });
    expect(lab.results.get("A")!.status).toBe("released");
  });

  it("a lost entry is sent again before who was told of the one entered before it is asked, its form being held till then", async () => {
    const { desk } = scripted(["A", "B"], ["A"], ["ok", "lost"]);
    desk.type("A");
    desk.type("B");
    desk.giveReason();
    await desk.press("release");
    expect([desk.work().asked.map(result => result.name), desk.work().held]).toEqual([["A"], true]);
    expect(await desk.press("release")).toEqual({ kind: "stopped", refused: false, did: [] });
    expect([desk.work().toRelease.map(result => result.name), desk.work().held]).toEqual([["A", "B"], false]);
    desk.tell();
    expect(await desk.press("release")).toMatchObject({ kind: "done", did: [{ tests: ["A"] }, { tests: ["B"] }] });
  });

  it("a critical value entered before an interrupted press is never covered by an earlier call", async () => {
    const { lab, desk } = scripted(["A", "B", "C"], ["A", "B"], []);
    desk.type("A");
    desk.giveReason();
    await desk.press("release");
    desk.tell();
    desk.type("B");
    desk.type("C");
    const script: Outcome[] = ["ok", "ok", "lost"];
    lab.outcome = () => script.shift() ?? "ok";
    // A went out with its call; B is entered, C waits; nothing yet says anyone was told of B.
    expect(await desk.press("release")).toMatchObject({ kind: "stopped", did: [{ kind: "released", tests: ["A"] }] });
    expect([lab.results.get("A")!.status, lab.results.get("B")!.status]).toEqual(["released", "entered"]);
    expect(await desk.press("release")).toEqual({ kind: "stopped", refused: false, did: [] });
    expect(desk.work().told.name).toBe("");
    expect(lab.results.get("B")!.status).toBe("entered");
    desk.tell();
    expect(await desk.press("release")).toMatchObject({ kind: "done", did: [{ tests: ["B"] }, { tests: ["C"] }] });
    expect([lab.results.get("A")!.told?.name, lab.results.get("B")!.told?.name]).toEqual(["call 1", "call 2"]);
    expect(lab.broken).toEqual([]);
  });

  it("a verification with no answer is sent again, though a critical result has joined the group", async () => {
    const lab = new Lab(item => item === "C");
    const script: Outcome[] = ["dropped"];
    lab.outcome = () => script.shift() ?? "ok";
    const desk = new CheckDesk(lab, "verify", ["A"]);
    await desk.press();
    lab.add("C");
    desk.refresh();
    expect([desk.work().asked.map(result => result.name), desk.work().held]).toEqual([["C"], true]);
    expect(await desk.press()).toMatchObject({ kind: "stopped", did: [{ kind: "verified", tests: ["A"] }] });
    expect([lab.results.get("A")!.status, desk.work().held]).toEqual(["verified", false]);
    desk.tell();
    expect(await desk.press()).toMatchObject({ kind: "done", did: [{ kind: "verified", tests: ["C"] }] });
  });

  it("a release another panel began is sent again with no reason asked, its form being held", async () => {
    const lab = new Lab(() => false);
    const desk = new CheckDesk(lab, "release", ["A"]);
    lab.outcome = () => "dropped";
    desk.giveReason();
    await desk.press();
    desk.draft = emptyCheckDraft;
    lab.outcome = () => "ok";
    expect(await desk.press()).toMatchObject({ kind: "done", did: [{ kind: "released", reason: `Alone ${given}` }] });
  });

  it("a result someone else verified meanwhile is dropped, holds up nothing else, and its refusal is still shown beside the Done", async () => {
    const { lab, desk } = scripted(["A", "B"], ["A"], []);
    desk.type("A");
    desk.giveReason();
    await desk.press("release");
    lab.results.set("A", { ...lab.results.get("A")!, status: "verified" });
    desk.tell();
    desk.type("B");
    expect(await desk.press("release")).toMatchObject({ kind: "done", did: [{ kind: "released", tests: ["B"] }] });
    expect(desk.draft.refused).toMatchObject({ test: "A" });
  });

  it("results to release of which one was dealt with: the Done names the one released, and the panel is finished", async () => {
    const { lab, desk } = scripted(["A", "B"], ["A", "B"], []);
    desk.type("A");
    desk.type("B");
    desk.giveReason();
    await desk.press("release");
    lab.results.set("B", { ...lab.results.get("B")!, status: "verified" });
    desk.tell();
    expect(await desk.press("release")).toMatchObject({ kind: "done", did: [{ kind: "released", tests: ["A"] }] });
    expect([desk.draft.refused, desk.work().toRelease]).toMatchObject([{ test: "B" }, []]);
  });

  it("a group of which one was dealt with: the Done names the one verified, its refusal beside it", async () => {
    const lab = new Lab(() => false);
    const desk = new CheckDesk(lab, "verify", ["A", "B"]);
    lab.results.set("B", { ...lab.results.get("B")!, status: "verified" });
    expect(await desk.press()).toMatchObject({ kind: "done", did: [{ kind: "verified", tests: ["A"] }] });
    expect([desk.draft.refused, desk.work().finished]).toMatchObject([{ test: "B" }, true]);
  });

  it("a result not found is never taken for one dealt with: it stays, to be tried again", async () => {
    const { lab, desk } = scripted(["A"], [], ["ok", "missing"]);
    desk.type("A");
    desk.giveReason();
    expect(await desk.press("release")).toEqual({ kind: "stopped", refused: true, did: [] });
    expect([desk.work().toRelease.map(result => result.name), desk.work().finished]).toEqual([["A"], false]);
    expect(await desk.press("release")).toMatchObject({ kind: "done", did: [{ tests: ["A"] }] });
    const other = new Lab(() => false);
    const check = new CheckDesk(other, "verify", ["A"]);
    const script: Outcome[] = ["missing"];
    other.outcome = () => script.shift() ?? "ok";
    expect(await check.press()).toEqual({ kind: "stopped", refused: true, did: [] });
    expect([check.work().left.map(result => result.name), check.work().finished]).toEqual([["A"], false]);
    expect(await check.press()).toMatchObject({ kind: "done", did: [{ tests: ["A"] }] });
    expect(lab.broken).toEqual([]);
  });

  it("Save never says a result was saved for a second person that the worklist shows dealt with", async () => {
    const { lab, desk } = scripted(["A", "B"], ["A"], []);
    desk.type("A");
    desk.giveReason();
    await desk.press("release");
    lab.results.set("A", { ...lab.results.get("A")!, status: "verified" });
    desk.refresh();
    desk.type("B");
    expect(await desk.press("save")).toMatchObject({ kind: "done", did: [{ kind: "saved", tests: ["B"] }] });
  });

  it("nor one the list, read while the press ran, shows dealt with", async () => {
    const { lab, desk } = scripted(["A", "B"], ["A"], []);
    desk.type("A");
    desk.giveReason();
    await desk.press("release");
    desk.type("B");
    desk.meanwhile = () => {
      lab.results.set("A", { ...lab.results.get("A")!, status: "verified" });
      desk.refresh();
    };
    expect(await desk.press("save")).toMatchObject({ kind: "done", did: [{ kind: "saved", tests: ["B"] }] });
    expect(lab.broken).toEqual([]);
  });

  it("nor does a save with nothing typed, whose one result was dealt with: it says nothing, and the panel is finished", async () => {
    const { lab, desk } = scripted(["A"], ["A"], []);
    desk.type("A");
    desk.giveReason();
    await desk.press("release");
    lab.results.set("A", { ...lab.results.get("A")!, status: "verified" });
    desk.refresh();
    expect([desk.work().finished, desk.enabled("save")]).toEqual([true, false]);
  });

  it("a time given for the call keeps its day, though the press that sends it comes after midnight", async () => {
    const told = { name: "Dr Daniel Kamau", how: "phone" as const, when: { kind: "at" as const, time: "23:55", date: "2026-11-29" } };
    const sent: string[] = [];
    const lab = new Lab(() => true);
    const desk = new ResultDesk(lab, ["A", "B"]);
    desk.type("A");
    desk.type("B");
    desk.giveReason();
    await desk.press("release");
    let failed = false;
    const release = async (body: ReleaseSent) => {
      sent.push(body.body.told?.at ?? "");
      if (sent.length === 2 && !failed) {
        failed = true;
        return { kind: "refused", error: new ApiError({ kind: "failed", requestId: "1" }, 500) } as WriteState<ReleaseSent, Acted>;
      }
      return { kind: "done", result: { ...desk.work().toRelease.find(result => result.id === body.resultId)!, status: "released", report: null } } as WriteState<ReleaseSent, Acted>;
    };
    desk.draft = { ...desk.draft, told, toldFor: ["r-A", "r-B"] };
    for (let press = 0; press < 2; press++) {
      await pressResults("release", { latest: () => desk.specimen, draft: desk.draft, waiting: { enter: null, release: null } }, { enter: () => Promise.reject(new Error("nothing to enter")), release }, (update) => {
        desk.draft = update(desk.draft);
      });
    }
    expect(sent).toEqual(["2026-11-29T23:55:00+03:00", "2026-11-29T23:55:00+03:00", "2026-11-29T23:55:00+03:00"]);

    const check = new CheckDesk(new Lab(() => true), "verify", ["A"]);
    await pressCheck({ group: check.group, draft: { ...check.draft, told, toldFor: ["r-A"] }, waiting: null }, async (body) => {
      sent.push(body.body.told?.at ?? "");
      return { kind: "refused", error: new ApiError({ kind: "failed", requestId: "1" }, 500) } as WriteState<ReleaseSent | VerifySent, Acted>;
    }, () => {});
    expect(sent.at(-1)).toBe("2026-11-29T23:55:00+03:00");
  });

  it("a time given while the API's was not known has one day for all the press and the next: the first worked out", async () => {
    const told = { name: "Dr Daniel Kamau", how: "phone" as const, when: { kind: "at" as const, time: "00:01", date: null } };
    const failedOnce = () => ({ kind: "refused", error: new ApiError({ kind: "failed", requestId: "1" }, 500) }) as WriteState<never, never>;
    const now = vi.spyOn(apiTime, "now");
    try {
      const sent: string[] = [];
      const desk = new ResultDesk(new Lab(() => true), ["A", "B"]);
      desk.type("A");
      desk.type("B");
      desk.giveReason();
      await desk.press("release");
      desk.draft = { ...desk.draft, told, toldFor: ["r-A", "r-B"] };
      for (const at of ["2026-11-30T23:59:00+03:00", "2026-12-01T00:03:00+03:00"]) {
        now.mockReturnValue(new Date(at));
        await pressResults("release", { latest: () => desk.specimen, draft: desk.draft, waiting: { enter: null, release: null } }, {
          enter: () => Promise.reject(new Error("nothing to enter")),
          release: async (body) => {
            sent.push(body.body.told?.at ?? "");
            return sent.length === 2
              ? failedOnce()
              : { kind: "done", result: { ...desk.work().toRelease.find(result => result.id === body.resultId)!, status: "released", report: null } } as WriteState<ReleaseSent, Acted>;
          },
        }, (update) => {
          desk.draft = update(desk.draft);
        });
      }
      expect(sent).toEqual(["2026-11-30T00:01:00+03:00", "2026-11-30T00:01:00+03:00", "2026-11-30T00:01:00+03:00"]);

      const checked: string[] = [];
      const check = new CheckDesk(new Lab(() => true), "verify", ["A"]);
      check.draft = { ...check.draft, told, toldFor: ["r-A"] };
      for (const at of ["2026-11-30T23:59:00+03:00", "2026-12-01T00:03:00+03:00"]) {
        now.mockReturnValue(new Date(at));
        await pressCheck({ group: check.group, draft: check.draft, waiting: null }, async (body) => {
          checked.push(body.body.told?.at ?? "");
          return failedOnce();
        }, (update) => {
          check.draft = update(check.draft);
        });
      }
      expect(checked).toEqual(["2026-11-30T00:01:00+03:00", "2026-11-30T00:01:00+03:00"]);
    }
    finally {
      now.mockRestore();
    }
  });

  it("that day is kept too when the API's time is first known from the answer to a step sent again", async () => {
    const told = { name: "Dr Daniel Kamau", how: "phone" as const, when: { kind: "at" as const, time: "00:01", date: null } };
    const refusedOnce = { kind: "refused", error: new ApiError({ kind: "failed", requestId: "1" }, 500) } as WriteState<never, never>;
    const now = vi.spyOn(apiTime, "now");
    const answered = (at: string) => now.mockReturnValue(new Date(at));
    try {
      const sent: string[] = [];
      const desk = new ResultDesk(new Lab(() => true), ["A", "B"]);
      desk.type("A");
      desk.type("B");
      desk.giveReason();
      await desk.press("release");
      desk.draft = { ...desk.draft, told, toldFor: ["r-A", "r-B"] };
      const released = (id: string) => ({ kind: "done", result: { ...desk.work().toRelease.find(result => result.id === id)!, status: "released", report: null } }) as WriteState<ReleaseSent, Acted>;
      const press = (waiting: ReleaseSent | null, release: (body: ReleaseSent) => WriteState<ReleaseSent, Acted>) =>
        pressResults("release", { latest: () => desk.specimen, draft: desk.draft, waiting: { enter: null, release: waiting } }, {
          enter: () => Promise.reject(new Error("nothing to enter")),
          release: async body => release(body),
        }, (update) => {
          desk.draft = update(desk.draft);
        });
      now.mockReturnValue(null);
      // The answer to the one sent again says the API's time; the next is then sent, and fails.
      await press({ resultId: "r-B", body: { reason: "Alone on duty" } }, (body) => {
        answered("2026-11-30T23:59:00+03:00");
        if (body.resultId === "r-B")
          return released("r-B");
        sent.push(body.body.told?.at ?? "");
        return refusedOnce;
      });
      expect(desk.draft.told.when).toEqual({ kind: "at", time: "00:01", date: "2026-11-30" });
      answered("2026-12-01T00:03:00+03:00");
      await press(null, (body) => {
        sent.push(body.body.told?.at ?? "");
        return released(body.resultId);
      });

      const check = new CheckDesk(new Lab(() => true), "verify", ["A", "B"]);
      const [a, b] = check.group.results;
      check.draft = { ...check.draft, told, toldFor: [a!.id, b!.id] };
      now.mockReturnValue(null);
      await pressCheck({ group: check.group, draft: check.draft, waiting: { resultId: a!.id, body: {} } }, async (body) => {
        answered("2026-11-30T23:59:00+03:00");
        return body.resultId === a!.id ? { kind: "done", result: { ...a!, status: "verified", report: null } } as WriteState<ReleaseSent | VerifySent, Acted> : refusedOnce;
      }, (update) => {
        check.draft = update(check.draft);
      });
      answered("2026-12-01T00:03:00+03:00");
      await pressCheck({ group: check.group, draft: check.draft, waiting: null }, async (body) => {
        sent.push(body.body.told?.at ?? "");
        return refusedOnce;
      }, () => {});
      expect(sent).toEqual(["2026-11-30T00:01:00+03:00", "2026-11-30T00:01:00+03:00", "2026-11-30T00:01:00+03:00"]);
    }
    finally {
      now.mockRestore();
    }
  });

  it("the day kept is the one sent, though the screen takes its changes in later: after midnight, or once the API's time is not known", async () => {
    const told = { name: "Dr Daniel Kamau", how: "phone" as const, when: { kind: "at" as const, time: "00:01", date: null } };
    const refusedOnce = { kind: "refused", error: new ApiError({ kind: "failed", requestId: "1" }, 500) } as WriteState<never, never>;
    const now = vi.spyOn(apiTime, "now");
    try {
      for (const later of [new Date("2026-12-01T00:03:00+03:00"), null]) {
        const sent: string[] = [];
        const desk = new ResultDesk(new Lab(() => true), ["A", "B"]);
        desk.type("A");
        desk.type("B");
        desk.giveReason();
        await desk.press("release");
        desk.draft = { ...desk.draft, told, toldFor: ["r-A", "r-B"] };
        const changes: ((known: ResultDraft) => ResultDraft)[] = [];
        now.mockReturnValue(new Date("2026-11-30T23:59:00+03:00"));
        await pressResults("release", { latest: () => desk.specimen, draft: desk.draft, waiting: { enter: null, release: null } }, {
          enter: () => Promise.reject(new Error("nothing to enter")),
          release: async (body) => {
            sent.push(body.body.told?.at ?? "");
            return refusedOnce;
          },
        }, update => changes.push(update));
        const check = new CheckDesk(new Lab(() => true), "verify", ["A"]);
        check.draft = { ...check.draft, told, toldFor: ["r-A"] };
        const checkChanges: ((known: CheckDraft) => CheckDraft)[] = [];
        await pressCheck({ group: check.group, draft: check.draft, waiting: null }, async (body) => {
          sent.push(body.body.told?.at ?? "");
          return refusedOnce;
        }, update => checkChanges.push(update));
        now.mockReturnValue(later);
        const drafts = [changes.reduce((draft, change) => change(draft), desk.draft), checkChanges.reduce((draft, change) => change(draft), check.draft)];
        expect([later, sent, drafts.map(draft => draft.told.when)]).toEqual([later, ["2026-11-30T00:01:00+03:00", "2026-11-30T00:01:00+03:00"], [{ ...told.when, date: "2026-11-30" }, { ...told.when, date: "2026-11-30" }]]);
      }
    }
    finally {
      now.mockRestore();
    }
  });

  it("a critical value holds back everything entered with it, until who was told is recorded", async () => {
    const { lab, desk } = scripted(["A", "B"], ["B"], []);
    desk.type("A");
    desk.type("B");
    desk.giveReason();
    expect(await desk.press("release")).toEqual({ kind: "stopped", refused: false, did: [] });
    expect([...lab.results.values()].map(result => result.status)).toEqual(["entered", "entered"]);
    expect(await desk.press("release")).toMatchObject({ kind: "problems", problems: { told: { name: "Say who you told." } } });
    desk.tell();
    expect(await desk.press("release")).toMatchObject({ kind: "done", did: [{ tests: ["A"] }, { tests: ["B"] }] });
  });

  it("a group is not finished while a step on it waits for its answer, whatever else is done", () => {
    const desk = new CheckDesk(new Lab(() => false), "verify", ["A"]);
    const acted = { ...desk.group.results[0]!, report: null };
    expect(checkWork(desk.group, { ...emptyCheckDraft, acted: { [acted.id]: acted } }, "r-B").finished).toBe(false);
    expect(checkWork(desk.group, { ...emptyCheckDraft, acted: { [acted.id]: acted } }, null).finished).toBe(true);
  });

  it("a refusal shows until the next press, and not after it", async () => {
    const { desk } = scripted(["A"], [], ["failed"]);
    desk.type("A");
    desk.giveReason();
    await desk.press("release");
    expect(desk.draft.refused).toMatchObject({ test: "A" });
    await desk.press("release");
    expect(desk.draft.refused).toBe("none");
  });

  describe("a press says what it did, however it ended", () => {
    const messages = async (pressed: Promise<Pressed | null>) => (await pressed)?.did.map((message: LabDone) => (message.kind === "collected" ? [message.kind] : [message.kind, ...message.tests]));

    it("a release refused its second result says the first was released, and the next press says only its own, with its own reason", async () => {
      const { lab, desk } = scripted(["A", "B", "C"], [], ["ok", "ok", "ok", "failed"]);
      desk.type("A");
      desk.type("B");
      desk.giveReason();
      const first = await desk.press("release");
      expect(first).toMatchObject({ kind: "stopped", did: [{ kind: "released", tests: ["A"], reason: `Alone ${given}` }] });
      expect(await messages(desk.press("save"))).toEqual([["saved", "B"]]);
      desk.type("C");
      desk.giveReason();
      expect(await desk.press("release")).toMatchObject({ kind: "done", did: [{ kind: "released", tests: ["C"], reason: `Alone ${given}` }] });
      expect(actedHere(desk.draft.results)).toEqual({ kind: "released", tests: ["A", "C"], at: clockTime(new Date(lab.results.get("C")!.releasedAt!)) });
      expect(lab.broken).toEqual([]);
    });

    it("a release sent again says so, though the press then asks for something to be put right", async () => {
      const { lab, desk } = scripted(["A", "B"], [], ["ok", "lost"]);
      desk.type("A");
      desk.giveReason();
      await desk.press("release");
      desk.draft = { ...desk.draft, typed: { "a-B": "not a number" } };
      expect(await desk.press("release")).toMatchObject({ kind: "problems", problems: { values: { "a-B": "Type a number." } }, did: [{ kind: "released", tests: ["A"] }] });
      expect(lab.broken).toEqual([]);
    });

    it("results that went out with different reasons in one press are said apart", async () => {
      const lab = new Lab(() => false);
      const desk = new CheckDesk(lab, "release", ["A", "B"]);
      lab.outcome = () => "dropped";
      desk.giveReason();
      await desk.press();
      const sentWith = `Alone ${given}`;
      // Typed here before another panel of the same specimen began the release that waits.
      desk.draft = { ...desk.draft, reason: aReason() };
      lab.outcome = () => "ok";
      expect(await desk.press()).toMatchObject({ kind: "done", did: [{ tests: ["A"], reason: sentWith }, { tests: ["B"], reason: `Alone ${given}` }] });
      expect(lab.broken).toEqual([]);
    });

    it("results that share their time and reason are said together, and the slip is the last answer's", async () => {
      const lab = new Lab(() => false);
      const desk = new ResultDesk(lab, ["A", "B"]);
      desk.type("A");
      desk.type("B");
      desk.giveReason();
      const ended = await pressResults("release", { latest: () => desk.specimen, draft: desk.draft, waiting: { enter: null, release: null } }, {
        enter: async sent => ({ kind: "done", result: lab.enter(sent) }) as WriteState<EnterSent, LabResult>,
        release: async sent => ({ kind: "done", result: { ...lab.act("released", sent), releasedAt: "2026-11-30T06:00:00.000Z", report: sent.resultId === "r-B" ? { documentId: "d-1", number: "R-1" } : null } }) as WriteState<ReleaseSent, Acted>,
      }, () => {});
      expect(ended).toEqual({ kind: "done", did: [{ kind: "released", tests: ["A", "B"], at: "09:00", reason: `Alone ${given}`, report: { documentId: "d-1", number: "R-1" } }] });
    });

    it("results that went out in the same minute with different reasons are said apart", async () => {
      const lab = new Lab(() => false);
      const desk = new CheckDesk(lab, "release", ["A", "B"]);
      const reason = aReason();
      const ended = await pressCheck({ group: desk.group, draft: { ...desk.draft, reason }, waiting: { resultId: "r-A", body: { reason: "Night duty" } } }, async sent =>
        ({ kind: "done", result: { ...lab.act("released", sent), releasedAt: "2026-11-30T06:00:00.000Z" } }) as WriteState<ReleaseSent | VerifySent, Acted>, () => {});
      expect(ended).toMatchObject({ kind: "done", did: [{ tests: ["A"], at: "09:00", reason: "Night duty" }, { tests: ["B"], at: "09:00", reason: reason.text }] });
    });

    it("a save refused its second result says the first was saved, and the next save only its own", async () => {
      const { lab, desk } = scripted(["A", "B"], [], ["ok", "failed"]);
      desk.type("A");
      desk.type("B");
      expect(await desk.press("save")).toMatchObject({ kind: "stopped", refused: true, did: [{ kind: "saved", tests: ["A"] }] });
      expect(await messages(desk.press("save"))).toEqual([["saved", "B"]]);
      expect(lab.broken).toEqual([]);
    });

    it("a verification refused its second result says the first was verified, though someone else finishes the rest", async () => {
      const lab = new Lab(() => false);
      const script: Outcome[] = ["ok", "failed"];
      lab.outcome = () => script.shift() ?? "ok";
      const desk = new CheckDesk(lab, "verify", ["A", "B"]);
      expect(await desk.press()).toMatchObject({ kind: "stopped", refused: true, did: [{ kind: "verified", tests: ["A"] }] });
      lab.results.set("B", { ...lab.results.get("B")!, status: "verified" });
      expect(await desk.press()).toEqual({ kind: "done", did: [] });
      expect(actedHere(desk.draft.acted)).toMatchObject({ kind: "verified", tests: ["A"] });
      expect(lab.broken).toEqual([]);
    });

    it("nothing was done here where results were only entered", () => {
      expect(actedHere({})).toBeNull();
      expect(actedHere({ A: new Lab(() => false).add("A") })).toBeNull();
    });
  });

  describe("the order's slip may be asked for", () => {
    const released = async (desk: ResultDesk, item: string) => {
      desk.type(item);
      desk.giveReason();
      await desk.press("release");
      desk.refresh();
    };
    const slip = (desk: ResultDesk) => desk.work().slip;

    it("on finished work something was released from here, though the last of it was saved, or verified by someone else since", async () => {
      const lab = new Lab(() => false);
      const desk = new ResultDesk(lab, ["A", "B"]);
      await released(desk, "A");
      desk.type("B");
      await desk.press("save");
      desk.refresh();
      expect(slip(desk)).toBe(true);
      for (const item of ["A", "B"])
        lab.act("verified", { resultId: `r-${item}`, body: {} });
      desk.refresh();
      expect(slip(desk)).toBe(true);
    });

    it("though another desk resulted the rest", async () => {
      const lab = new Lab(() => false);
      const desk = new ResultDesk(lab, ["A", "B"]);
      await released(desk, "A");
      expect(slip(desk)).toBe(false);
      lab.add("B");
      desk.refresh();
      expect([desk.work().finished, slip(desk)]).toEqual([true, true]);
    });

    it("not where nothing was released from here: what was saved is the second person's to release and print", async () => {
      const desk = new ResultDesk(new Lab(() => false), ["A"]);
      expect(slip(desk)).toBe(false);
      desk.type("A");
      await desk.press("save");
      expect([desk.work().finished, slip(desk)]).toEqual([true, false]);
    });

    it("not while this desk still has something to release, such as a critical value stopped for who was told", async () => {
      const desk = new ResultDesk(new Lab(item => item !== "A"), ["A", "B"]);
      await released(desk, "A");
      await released(desk, "B");
      expect([desk.work().asked.length, slip(desk)]).toEqual([1, false]);
    });

    it("not while a press is running or its answer is missing", async () => {
      const lab = new Lab(() => false);
      const desk = new ResultDesk(lab, ["A", "B"]);
      await released(desk, "A");
      lab.outcome = () => "lost";
      await released(desk, "B");
      expect([desk.work().waits, desk.work().open, slip(desk)]).toEqual(["enter", [], false]);
      const pressing = new ResultDesk(new Lab(() => false), ["A"]);
      await released(pressing, "A");
      expect(slip(pressing)).toBe(true);
      pressing.draft = { ...pressing.draft, pressing: true };
      expect(slip(pressing)).toBe(false);
    });
  });

  it("who was told covers only the critical results on the form as it was filled in", () => {
    const lab = new Lab(() => true);
    const [a, b] = [lab.add("A"), lab.add("B")];
    const told = { name: "Dr Daniel Kamau", how: "phone" as const, when: { kind: "now" as const, at: null } };
    expect(toldCovering(told, [a.id, b.id], [a])).toBe(told);
    expect(toldCovering(told, [a.id], [a, b]).name).toBe("");
    expect(reasonText(emptyResultDraft.reason)).toBeNull();
  });
});

describe("what came of a press, for the desk to keep its work", () => {
  it("is refused only when a refusal stopped it; done once done or something is to be put right; else kept as it is", () => {
    expect(pressOutcome({ kind: "stopped", refused: true, did: [] })).toBe("refused");
    expect(pressOutcome({ kind: "stopped", refused: false, did: [] })).toBe("no_answer");
    expect(pressOutcome({ kind: "done", did: [] })).toBe("done");
    expect(pressOutcome({ kind: "problems", problems: { nothing: "Type a result" }, did: [] })).toBe("done");
  });

  it("a refusal a release went on past, as dealt with by someone else, does not make an answer lost after it a refusal", async () => {
    const lab = new Lab(item => ["A", "B"].includes(item));
    const script: Outcome[] = ["ok", "ok", "ok", "lost"];
    lab.outcome = () => script.shift() ?? "ok";
    const desk = new ResultDesk(lab, ["A", "B"]);
    desk.type("A");
    desk.type("B");
    desk.giveReason();
    await desk.press("release");
    lab.results.set("A", { ...lab.results.get("A")!, status: "verified" });
    desk.tell();
    expect(await desk.press("release")).toMatchObject({ kind: "stopped", refused: false });
    expect(desk.draft.refused).toMatchObject({ test: "A" });
  });

  it("nor does one a check went on past", async () => {
    const lab = new Lab(() => false);
    const script: Outcome[] = ["ok", "lost"];
    lab.outcome = () => script.shift() ?? "ok";
    const desk = new CheckDesk(lab, "verify", ["A", "B"]);
    lab.results.set("A", { ...lab.results.get("A")!, status: "verified" });
    expect(await desk.press()).toMatchObject({ kind: "stopped", refused: false });
    expect(desk.draft.refused).toMatchObject({ test: "A" });
  });
});

describe("a refusal is said once", () => {
  const error = new ApiError({ kind: "refused", message: "Each test must be a lab test on this order", code: "not_collectable", fields: {} }, 409);
  const action = toSend<string>(null, "sent", null);
  const refusedState = (): WriteState<unknown, unknown> => settle(action, { ok: false, error });
  const here = () => ({ step: "release" as const, test: "Haemoglobin", error });

  it("what a press here was refused, when it comes while the panel is open, for the action it came to", () => {
    const opened = { states: [READY, READY], refused: null, unseen: [false, false], saidBefore: false };
    const now = here();
    expect(refusalSaid({ states: [READY, refusedState()], refused: now }, opened)).toEqual({ ...now, at: 1 });
  });

  it("what an earlier press was refused, when its answer comes while the panel is open", () => {
    const opened = { states: [{ kind: "sending", action } as WriteState<unknown, unknown>], refused: null, unseen: [false], saidBefore: false };
    expect(refusalSaid({ states: [refusedState()], refused: null }, opened)).toEqual({ step: null, test: null, error, at: 0 });
  });

  it("one there when the panel opened, only if nobody had said it: refused while the lab was with another patient", () => {
    const [state, refused] = [refusedState(), here()];
    expect(refusalSaid({ states: [state], refused }, { states: [state], refused, unseen: [true], saidBefore: false })).toEqual({ ...refused, at: 0 });
    expect(refusalSaid({ states: [state], refused }, { states: [state], refused, unseen: [false], saidBefore: false })).toBeNull();
    expect(refusalSaid({ states: [READY, state], refused: null }, { states: [READY, state], refused: null, unseen: [false, true], saidBefore: false })).toEqual({ step: null, test: null, error, at: 1 });
    expect(refusalSaid({ states: [READY, state], refused: null }, { states: [READY, state], refused: null, unseen: [false, false], saidBefore: false })).toBeNull();
  });

  it("the later step's, when two were refused while the panel was open: rejected, then taken again", () => {
    const opened = { states: [READY, READY], refused: null, unseen: [false, false], saidBefore: false };
    const later = new ApiError({ kind: "refused", message: "This specimen has been taken again", code: "already_recollected", fields: {} }, 409);
    const retaken = settle(toSend<string>(null, "again", null), { ok: false, error: later }) as WriteState<unknown, unknown>;
    expect(refusalSaid({ states: [refusedState(), retaken], refused: null }, opened)).toEqual({ step: null, test: null, error: later, at: 1 });
  });

  it("not because another of the panel's actions came to something nobody saw", () => {
    const [state, refused] = [refusedState(), here()];
    const done: WriteState<unknown, unknown> = { kind: "done", result: null };
    expect(refusalSaid({ states: [done, state], refused }, { states: [done, state], refused, unseen: [true, false], saidBefore: false })).toBeNull();
    expect(refusalSaid({ states: [done, state], refused: null }, { states: [done, state], refused: null, unseen: [true, false], saidBefore: false })).toBeNull();
  });

  it("a press here once its action has moved on, said for no action, unless a screen said it before", () => {
    const refused = here();
    expect(refusalSaid({ states: [READY], refused }, { states: [READY], refused: null, unseen: [false], saidBefore: false })).toEqual({ ...refused, at: -1 });
    expect(refusalSaid({ states: [READY], refused }, { states: [READY], refused, unseen: [true], saidBefore: true })).toBeNull();
  });

  it("a press here said first by another panel sending the same action is not said again once the action has moved on", () => {
    const mine = new ApiError({ kind: "refused", message: "A result must be entered before it is released", code: "not_entered", fields: {} }, 409);
    const refused = { step: "release" as const, test: "Haemoglobin", error: mine };
    expect(wasSaid(refused)).toBe(false);
    const sending = { kind: "sending", action } as WriteState<unknown, unknown>;
    const elsewhere = refusalSaid({ states: [settle(action, { ok: false, error: mine })], refused: null }, { states: [sending], refused: null, unseen: [false], saidBefore: false });
    markSaid(elsewhere?.error);
    expect(refusalSaid({ states: [READY], refused }, { states: [READY], refused, unseen: [false], saidBefore: wasSaid(refused) })).toBeNull();
  });

  it("one refused while the lab was with another patient, though another test's answer came after it", () => {
    const refused = here();
    const done: WriteState<unknown, unknown> = { kind: "done", result: null };
    expect(refusalSaid({ states: [done], refused }, { states: [done], refused, unseen: [true], saidBefore: false })).toEqual({ ...refused, at: -1 });
  });

  it("nothing once a press here was refused nothing, whatever an earlier press was", () => {
    const state = refusedState();
    expect(refusalSaid({ states: [state], refused: "none" }, { states: [READY], refused: null, unseen: [true], saidBefore: false })).toBeNull();
  });
});

describe("a result sent with no answer yet", () => {
  it("shows its values as they were sent, each number in full, never as an exponent", () => {
    expect(typedAsSent({ orderItemId: "item-1", values: [{ analyteId: "a", value: 1e-7 }, { analyteId: "b", value: "Seen" }] }))
      .toEqual({ a: "0.0000001", b: "Seen" });
  });
});

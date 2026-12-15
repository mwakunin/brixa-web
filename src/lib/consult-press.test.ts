import { describe, expect, it } from "vitest";

import type { Booked, ConsultDraft, ConsultSteps, FinishSent, OrderBody, ReviewBody } from "./consult-press";
import type { MedicineDraft, Note, Order, PrescriptionBody, Result } from "./consultation";

import { ApiError } from "./api/refusal";
import { type Action, READY, settle, toSend, waitingIn, type WriteState } from "./api/repeat-safe";
import { emptyConsult, pressConsult, sentAgain } from "./consult-press";
import { labNotSent, labWaiting, sendFor, sendLabel } from "./consultation";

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

type Outcome = "ok" | "lost" | "dropped" | "failed";
const refusal = (code: string) => new ApiError({ kind: "refused", code, message: code, fields: {} }, 409);
const result = (id: string, item: string) => ({ id, orderItemId: item, name: item, hasCritical: false, values: [] }) as unknown as Result;
let lines = 0;
/** A medicine of its own, so one prescribed twice is noticed. */
const medicine = () => ({ line: `l${++lines}` }) as MedicineDraft;

/** The API's side of a visit, with its Idempotency-Key: a repeated key answers as it first did, and a refusal keeps nothing. */
class Visit {
  orders: Order[] = [];
  /** The results released or verified, and those corrected since: withdrawn. */
  results: Result[] = [];
  withdrawn = new Set<string>();
  read = new Map<string, number>();
  note: "none" | "draft" | "signed" = "draft";
  finished: FinishSent | null = null;
  /** The days of the reviews booked. */
  booked: string[] = [];
  /** A day already booked at the clinic, by the front desk. */
  taken: string | null = null;
  /** Whether the API brings the patient back once every result is out, decided as they are sent on. */
  comesBack = false;
  readonly broken: string[] = [];
  /** The results the last screen showed, and those of them this press asked about since, which stood then. */
  onScreen: string[] = [];
  stood = new Set<string>();
  /** What the lab does as each write is on its way. */
  meanwhile: () => void = () => {};
  outcome: () => Outcome = () => "ok";
  private readonly answers = new Map<string, unknown>();
  private readonly states = new Map<string, WriteState<unknown, unknown>>();
  private made = 0;

  order(kind: "lab" | "service", items: number): Order {
    const id = `o-${++this.made}`;
    const placed = { id, prescription: null, items: Array.from({ length: items }, (_, n) => ({ id: `${id}-${n}`, kind, status: "ordered" })) } as unknown as Order;
    this.orders.push(placed);
    return placed;
  }

  /** Whether a test's result is still to come. */
  toCome = () => this.orders.flatMap(order => order.items).some(item => item.kind === "lab" && item.status !== "cancelled" && !this.results.some(result => result.orderItemId === item.id));

  private readonly sent = new Set<string>();
  /** What was asked for is done once, whatever the keys. */
  once(what: string, ids: string[]) {
    for (const id of ids) {
      if (this.sent.has(id))
        this.broken.push(`${what} ${id} twice`);
      this.sent.add(id);
    }
  }

  /** Something done on what the screen showed: only once the press asked about each result on it, and each stood. */
  acted(what: string) {
    const unasked = this.onScreen.filter(id => !this.stood.has(id));
    if (unasked.length > 0)
      this.broken.push(`${what} with ${unasked.join(", ")} not read, or withdrawn and not read again`);
    if (this.finished)
      this.broken.push(`${what} after the patient was sent on`);
  }

  async send<Body, Done>(name: string, body: Body, write: (body: Body) => Done): Promise<WriteState<Body, Done>> {
    const action = toSend(waitingIn(this.states.get(name) ?? READY) as Action<Body> | null, body, null);
    if (name !== "finish" && name !== "read" && this.waiting("finish"))
      this.broken.push(`${name}, with no answer yet to sending the patient on`);
    const outcome = this.outcome();
    this.meanwhile();
    let state: WriteState<Body, Done>;
    try {
      if (outcome === "dropped")
        throw new TypeError("offline");
      if (outcome === "failed" && !this.answers.has(action.key))
        throw new ApiError({ kind: "failed", requestId: "1" }, 500);
      if (!this.answers.has(action.key))
        this.answers.set(action.key, write(action.body));
      if (outcome === "lost")
        throw new TypeError("offline");
      state = settle(action, { ok: true, result: this.answers.get(action.key) as Done });
    }
    catch (error) {
      state = settle<Body, Done>(action, { ok: false, error });
    }
    this.states.set(name, state as WriteState<unknown, unknown>);
    return state;
  }

  waiting<Body>(name: string): Body | null {
    return (waitingIn(this.states.get(name) ?? READY)?.body as Body | undefined) ?? null;
  }

  held = () => [...this.states.values()].some(state => waitingIn(state) !== null);
}

/** The doctor's panel, driven as its controls allow: nothing held is changed. */
class Desk {
  draft: ConsultDraft = emptyConsult;
  /** The consultation as last read or answered. */
  orders: Order[] = [];
  shown: Result[] = [];
  signed = false;
  corrected = false;
  constructor(readonly visit: Visit) {
    this.readAgain();
  }

  readAgain() {
    this.orders = structuredClone(this.visit.orders);
    this.shown = [...this.visit.results];
    this.corrected = false;
  }

  free = (change: Partial<ConsultDraft>) => {
    if (!this.visit.held() && !this.visit.finished)
      this.draft = { ...this.draft, ...change };
  };

  send = () => sendFor({
    picked: this.draft.picked.length,
    notSent: labNotSent(this.orders).length,
    waiting: labWaiting(this.orders, this.shown).length,
    comeBack: !this.draft.noNeedToComeBack,
    medicines: this.draft.medicines.length,
    prescribed: this.draft.progress.prescribed !== null,
    noteHasWords: !this.draft.progress.signed,
  });

  async press() {
    const { visit } = this;
    visit.onScreen = this.shown.map(shown => shown.id);
    visit.stood.clear();
    const send = this.send();
    const signedBefore = this.draft.progress.signed;
    const step = <Body, Done>(name: string, write: (body: Body) => Done) => ({ waiting: visit.waiting<Body>(name), press: (body: Body) => visit.send(name, body, write) });
    const steps: ConsultSteps = {
      save: async () => {
        for (const step of ["sign", "finish"]) {
          if (visit.waiting(step))
            visit.broken.push(`saved the note, with no answer yet to ${step}`);
        }
        return visit.outcome() === "ok";
      },
      read: step("read", ({ resultId }: { resultId: string }) => {
        if (visit.withdrawn.has(resultId))
          throw refusal("not_reviewable");
        visit.stood.add(resultId);
        if (visit.read.has(resultId))
          throw refusal("already_reviewed");
        visit.read.set(resultId, 1);
        return {};
      }),
      order: step("order", (body: OrderBody) => {
        visit.acted("ordered tests");
        visit.once("ordered", body.items.map(item => JSON.stringify(item)));
        return structuredClone(visit.order("lab", body.items.length));
      }),
      procedures: step("procedures", (body: OrderBody) => {
        visit.acted("ordered procedures");
        visit.once("ordered", body.items.map(item => JSON.stringify(item)));
        return structuredClone(visit.order("service", body.items.length));
      }),
      record: step("record", ({ itemId }: { itemId: string }) => {
        visit.acted("recorded a procedure");
        const order = visit.orders.find(placed => placed.items.some(item => item.id === itemId))!;
        const item = order.items.find(item => item.id === itemId)!;
        if (item.status !== "ordered")
          throw refusal("not_ordered");
        item.status = "done";
        return structuredClone(order);
      }),
      prescribe: step("prescribe", (body: PrescriptionBody) => {
        visit.acted("prescribed");
        visit.once("prescribed", body.items.map(item => JSON.stringify(item)));
        const placed = { id: `p-${visit.orders.length}`, prescription: { number: `RX-${visit.orders.length}` }, items: [] } as unknown as Order;
        visit.orders.push(placed);
        return placed;
      }),
      book: step("book", (body: ReviewBody) => {
        visit.acted("booked a review");
        // Before the note is signed by this press: a refused booking stops it while all is still open.
        if (visit.note === "signed" && !signedBefore)
          visit.broken.push("booked a review after this press signed the note");
        if (body.date === visit.taken)
          throw refusal("already_booked");
        visit.booked.push(body.date);
        return { date: body.date } as Booked;
      }),
      sign: step("sign", ({ noteId }: { noteId: string }) => {
        visit.acted("signed the note");
        if (visit.note === "signed" || noteId !== "n")
          visit.broken.push(`signed ${noteId}, with the note ${visit.note}`);
        visit.note = "signed";
        return { id: "n" } as Note;
      }),
      finish: step("finish", (body: FinishSent) => {
        if (body.comeBack === true && !visit.toCome())
          throw refusal("nothing_to_come_back_for");
        visit.acted("sent the patient on");
        visit.comesBack = body.comeBack !== false && visit.toCome();
        visit.finished = body;
        const told = body.to === "lab" || body.to === "wait";
        if (told && !visit.comesBack)
          visit.broken.push(`told to come back (${body.to}), and nobody brings them back`);
        if (!told && this.draft.noNeedToComeBack && visit.comesBack)
          visit.broken.push("brought back, with no need to come back");
        if (body.to === "wait" && visit.note !== "draft" && !this.draft.progress.signed)
          visit.broken.push("sent to wait, with the note signed");
        return { finished: { endedAt: null, comeBackWithResults: visit.comesBack } } as never;
      }),
    };
    const put = (placed: Order) => {
      this.orders = this.orders.some(known => known.id === placed.id) ? this.orders.map(known => (known.id === placed.id ? placed : known)) : [...this.orders, placed];
    };
    const ended = await pressConsult({
      send,
      draft: this.draft,
      shown: this.shown,
      prescription: this.draft.medicines.length > 0 ? visit.waiting<PrescriptionBody>("prescribe") ?? { items: this.draft.medicines.map(({ line }) => ({ line })) as never } : null,
      review: visit.waiting<ReviewBody>("book") ?? (this.draft.review ? { patientId: "p-1", servicePointId: "sp-1", date: this.draft.review.typed } : null),
      entryId: "q-1",
      keepsNote: true,
      noteToSign: !this.draft.progress.signed,
    }, steps, { placed: put, recorded: put, signed: () => {}, draftNote: () => (visit.note === "draft" ? { id: "n" } as Note : null) }, (update) => {
      this.draft = update(this.draft);
    });
    if (ended.kind === "corrected" || ended.kind === "out")
      this.corrected = true;
    if (ended.kind === "sent") {
      const told = ended.to === "lab" || ended.to === "wait" || ended.comesBack;
      if (told !== visit.comesBack)
        visit.broken.push(`comes back: ${visit.comesBack}, and the doctor was told ${told}`);
      if (ended.to !== visit.finished?.to)
        visit.broken.push(`sent to ${visit.finished?.to}, and the doctor was told ${ended.to}`);
    }
    return ended;
  }
}

describe("whatever answers are lost, dropped or refused, in whatever order", () => {
  it("a patient can always be sent on, once, with each thing done once, and nothing ordered, recorded, prescribed, booked or signed, nor they sent on, before each result on the screen was asked about and stood", async () => {
    for (let seed = 1; seed <= 3_000; seed++) {
      const next = numbers(seed);
      const chance = (of: number) => next() < of;
      const visit = new Visit();
      const taken = visit.order("lab", 2);
      taken.items.forEach((item) => {
        item.status = "done";
      });
      if (chance(0.8))
        visit.results.push(result("r-0", taken.items[0]!.id));
      if (chance(0.5))
        visit.results.push(result("r-1", taken.items[1]!.id));
      const desk = new Desk(visit);
      const trail: string[] = [];
      let versions = 0;
      let asked = false;
      const comes = () => {
        const waiting = labWaiting(visit.orders, visit.results)[0];
        if (waiting)
          visit.results.push(result(`r-new-${++versions}`, waiting.id));
      };
      const takesBack = () => {
        const old = visit.results[0];
        if (old) {
          visit.withdrawn.add(old.id);
          visit.results = visit.results.slice(1);
        }
      };
      const corrects = () => {
        const old = visit.results[0];
        if (old) {
          takesBack();
          visit.results = [...visit.results, result(`r-corrected-${++versions}`, old.orderItemId)];
        }
      };
      // The lab works on as a press's writes are on their way: one result out, corrected, or being corrected. A check for
      // results asked for before the press may be answered then too.
      visit.meanwhile = () => {
        if (chance(0.05))
          desk.readAgain();
        if (chance(0.1))
          [comes, corrects, takesBack][Math.floor(next() * 3)]!();
      };
      visit.outcome = () => (chance(0.5) ? "ok" : chance(0.5) ? "lost" : chance(0.5) ? "dropped" : "failed");

      for (let turn = 0; turn < 12 && !visit.finished; turn++) {
        const [what, act] = ([
          ["pick a test", () => desk.free({ picked: [`t-${turn}`] })],
          ["pick a procedure", () => desk.free({ procedures: [`b-${turn}`] })],
          ["write a medicine", () => desk.free({ medicines: [medicine()] })],
          ["no need to come back", () => desk.free({ noNeedToComeBack: chance(0.5) })],
          ["ask for a review", () => {
            if (!desk.draft.progress.booked) {
              desk.free({ review: { by: "date", typed: `2026-12-${20 + turn}` } });
              asked = desk.draft.review !== null;
            }
          }],
          ["press", () => desk.press()],
          ["press", () => desk.press()],
          ["press", () => desk.press()],
          ["check for results", () => {
            if (!visit.held())
              desk.readAgain();
          }],
          // The doctor turns to another patient and back: the panel reads again, whatever waits for its answer.
          ["the panel is shown again", () => desk.readAgain()],
          ["a result comes", comes],
          ["a result is corrected", () => {
            if (chance(0.5))
              (chance(0.5) ? corrects : takesBack)();
          }],
          ["the lab takes the tests", () => visit.orders.forEach(order => order.items.forEach((item) => {
            if (item.kind === "lab")
              item.status = "done";
          }))],
        ] as [string, () => unknown][])[Math.floor(next() * 13)]!;
        trail.push(what);
        await act();
      }

      // The connection is back: reading again what was corrected, and pressing, must send the patient on.
      visit.outcome = () => "ok";
      visit.meanwhile = () => {};
      for (let turn = 0; turn < 8 && !visit.finished; turn++) {
        trail.push("finish");
        if (desk.corrected)
          desk.readAgain();
        await desk.press();
      }
      const unread = visit.onScreen.filter(id => !visit.read.has(id) && !visit.withdrawn.has(id));
      const unrecorded = visit.orders.flatMap(order => order.items).filter(item => item.kind === "service" && item.status !== "done").length;
      expect({ seed, trail, sent: visit.finished !== null, unread, unrecorded, toRecord: desk.draft.progress.toRecord, reviews: visit.booked.length, broken: visit.broken })
        .toEqual({ seed, trail, sent: true, unread: [], unrecorded: 0, toRecord: [], reviews: asked ? 1 : 0, broken: [] });
    }
  }, 30_000);
});

describe("the doctor's one button, with results on the screen", () => {
  function back(results = ["r-0"], outcomes: Outcome[] = []) {
    const visit = new Visit();
    const taken = visit.order("lab", Math.max(results.length, 1));
    taken.items.forEach((item) => {
      item.status = "done";
    });
    visit.results = results.map((id, n) => result(id, taken.items[n]!.id));
    visit.outcome = () => outcomes.shift() ?? "ok";
    return { visit, desk: new Desk(visit) };
  }

  it("marks each read, then prescribes, signs and sends the patient on", async () => {
    const { visit, desk } = back(["r-0", "r-1"]);
    desk.free({ medicines: [medicine()] });
    expect(await desk.press()).toMatchObject({ kind: "sent", prescription: "RX-1" });
    expect([[...visit.read.keys()], visit.note, visit.finished]).toEqual([["r-0", "r-1"], "signed", { entryId: "q-1", comeBack: null, to: "pharmacy" }]);
    // Each was read before anything was done, the prescription included.
    expect(visit.broken).toEqual([]);
  });

  it("says the patient comes back when a result is withdrawn after it was read, as they are sent on", async () => {
    for (const [noNeed, comesBack] of [[false, true], [true, false]] as const) {
      const { visit, desk } = back(["r-0"]);
      desk.free({ medicines: [medicine()], noNeedToComeBack: noNeed });
      let writes = 0;
      // Read, then prescribed on: the lab takes it back as the note is signed.
      visit.meanwhile = () => {
        if (++writes === 3) {
          visit.withdrawn.add("r-0");
          visit.results = [];
        }
      };
      expect(await desk.press()).toMatchObject({ kind: "sent", comesBack });
      expect([noNeed, visit.comesBack, visit.broken]).toEqual([noNeed, comesBack, []]);
    }
  });

  it("sends a patient on again as they were sent, and signs nothing, though the results are all out by then", async () => {
    for (const lost of ["lost", "dropped"] as const) {
      const { visit, desk } = back(["r-0"]);
      const [last] = visit.order("lab", 1).items;
      last!.status = "done";
      desk.readAgain();
      let writes = 0;
      visit.outcome = () => (++writes === 2 + 1 ? lost : "ok");
      expect(await desk.press()).toEqual({ kind: "stopped" });
      expect([lost, visit.waiting("finish")]).toEqual([lost, { entryId: "q-1", comeBack: true, to: "wait" }]);
      // The last comes out, and the panel is shown again with it: the button would now sign the note and finish.
      visit.results.push(result("r-1", last!.id));
      desk.readAgain();
      expect(desk.send()).toMatchObject({ kind: "finish", sign: true });

      const ended = await desk.press();

      // The button said what it did again, not what it would do now.
      expect(sendLabel(sentAgain("wait"), "Amina")).toBe("Send Amina to wait for the results");
      // It had gone through: they wait, and come back. Or it had not: the API refuses, and the results are read.
      expect([lost, ended]).toEqual([lost, lost === "lost" ? expect.objectContaining({ kind: "sent", to: "wait" }) : { kind: "out" }]);
      expect([lost, visit.note, visit.broken]).toEqual([lost, "draft", []]);
    }
  });

  it("sends a signature again before anything else, wherever the patient goes by then", async () => {
    const { visit, desk } = back(["r-0"]);
    let writes = 0;
    visit.outcome = () => (++writes === 3 ? "lost" : "ok");
    expect(await desk.press()).toEqual({ kind: "stopped" });
    expect(visit.waiting("sign")).toEqual({ noteId: "n" });
    // Another clinician's test was taken meanwhile: the patient is to wait for it.
    visit.order("lab", 1).items[0]!.status = "done";
    desk.readAgain();

    expect(await desk.press()).toMatchObject({ kind: "sent", to: "wait" });
    expect([visit.waiting("sign"), desk.draft.progress.signed, visit.broken]).toEqual([null, true, []]);
  });

  it("names where a patient is sent on to again, with nothing else done", () => {
    expect((["lab", "wait", "pharmacy", "finish"] as const).map(to => sendLabel(sentAgain(to), "Amina")))
      .toEqual(["Send Amina to the lab", "Send Amina to wait for the results", "Send Amina to the pharmacy", "Finish with Amina"]);
  });

  it("says nothing more of one nobody brings back", async () => {
    const { desk } = back(["r-0"]);
    expect(await desk.press()).toMatchObject({ kind: "sent", comesBack: false });
  });

  it("stops before anything is prescribed when a result was corrected since, until it is read again", async () => {
    const { visit, desk } = back(["r-0"]);
    desk.free({ medicines: [medicine()] });
    visit.withdrawn.add("r-0");
    visit.results = [result("r-0b", visit.results[0]!.orderItemId)];
    expect(await desk.press()).toEqual({ kind: "corrected" });
    expect([visit.orders.length, visit.note, visit.finished]).toEqual([1, "draft", null]);
    desk.readAgain();
    expect(await desk.press()).toMatchObject({ kind: "sent" });
    expect([...visit.read.keys()]).toEqual(["r-0b"]);
  });

  it("stops too for one read by a press that stopped, and corrected before the next", async () => {
    const { visit, desk } = back(["r-0"], ["ok", "ok", "failed"]);
    desk.free({ medicines: [medicine()] });
    expect(await desk.press()).toEqual({ kind: "stopped" });
    expect([...visit.read.keys()]).toEqual(["r-0"]);
    visit.withdrawn.add("r-0");
    visit.results = [result("r-0b", visit.results[0]!.orderItemId)];
    expect(await desk.press()).toEqual({ kind: "corrected" });
    expect(visit.broken).toEqual([]);
  });

  it("does not take the answer to one sent again, as it first was, for one corrected since", async () => {
    const { visit, desk } = back(["r-0"], ["ok", "lost"]);
    desk.free({ medicines: [medicine()] });
    expect(await desk.press()).toEqual({ kind: "stopped" });
    visit.withdrawn.add("r-0");
    visit.results = [result("r-0b", visit.results[0]!.orderItemId)];
    expect(await desk.press()).toEqual({ kind: "corrected" });
    expect([visit.waiting("read"), visit.broken]).toEqual([null, []]);
  });

  it("says a step refused is a stop, not a correction", async () => {
    const { desk } = back(["r-0"], ["ok", "ok", "failed"]);
    desk.free({ medicines: [medicine()] });
    expect(await desk.press()).toEqual({ kind: "stopped" });
  });

  it("goes on from one another clinician has read already, and never reads one twice through a lost answer", async () => {
    const { visit, desk } = back(["r-0", "r-1"], ["ok", "ok", "lost"]);
    visit.read.set("r-0", 1);
    expect(await desk.press()).toEqual({ kind: "stopped" });
    expect(visit.waiting("read")).toEqual({ resultId: "r-1" });
    expect(await desk.press()).toMatchObject({ kind: "sent" });
    expect([...visit.read.keys()]).toEqual(["r-0", "r-1"]);
  });

  it("with a result still to come, sends the patient to wait, the note a draft", async () => {
    const { visit, desk } = back([]);
    expect(desk.send().kind).toBe("wait");
    expect(await desk.press()).toMatchObject({ kind: "sent" });
    expect([visit.note, visit.finished]).toEqual(["draft", { entryId: "q-1", comeBack: true, to: "wait" }]);
  });

  it("with no need to come back, signs the note and says so as the patient is sent on", async () => {
    const { visit, desk } = back([]);
    desk.free({ noNeedToComeBack: true });
    expect(await desk.press()).toMatchObject({ kind: "sent" });
    expect([visit.note, visit.finished]).toEqual(["signed", { entryId: "q-1", comeBack: false, to: "finish" }]);
  });

  it("does not send the patient to wait when the last result came out meanwhile: it is read, and they are sent on", async () => {
    const { visit, desk } = back([]);
    desk.free({ medicines: [medicine()] });
    const item = visit.orders[0]!.items[0]!.id;
    visit.results = [result("r-0", item)];
    expect(desk.send().kind).toBe("wait");
    expect(await desk.press()).toEqual({ kind: "out" });
    expect([visit.finished, visit.note]).toEqual([null, "draft"]);
    desk.readAgain();
    expect(desk.send().kind).toBe("pharmacy");
    expect(await desk.press()).toMatchObject({ kind: "sent", prescription: "RX-1" });
    expect([[...visit.read.keys()], visit.note, visit.broken]).toEqual([["r-0"], "signed", []]);
  });

  it("nor when it was cancelled", async () => {
    const { visit, desk } = back([]);
    visit.orders[0]!.items[0]!.status = "cancelled";
    expect(await desk.press()).toEqual({ kind: "out" });
    desk.readAgain();
    expect(await desk.press()).toMatchObject({ kind: "sent" });
    expect([visit.note, visit.broken]).toEqual(["signed", []]);
  });

  it("says a finish with no answer, or refused for anything else, is a stop: the results have nothing to do with it", async () => {
    for (const outcome of ["lost", "failed"] as const) {
      const { visit, desk } = back([], ["ok", outcome]);
      expect(await desk.press()).toEqual({ kind: "stopped" });
      expect(visit.finished === null).toBe(outcome === "failed");
    }
  });

  it("brings the patient back for a test picked after no need to come back was ticked", async () => {
    const { visit, desk } = back([]);
    desk.free({ noNeedToComeBack: true });
    desk.free({ picked: ["t-1"] });
    expect(await desk.press()).toMatchObject({ kind: "sent" });
    expect([visit.finished, visit.comesBack, visit.broken]).toEqual([{ entryId: "q-1", comeBack: true, to: "lab" }, true, []]);
  });

  it("does not mark read what came after the screen was read", async () => {
    const { visit, desk } = back(["r-0"]);
    visit.results.push(result("r-1", "elsewhere"));
    await desk.press();
    expect([...visit.read.keys()]).toEqual(["r-0"]);
  });

  it("with a result to read again, says so before the lab's tests are ordered too", async () => {
    const { visit, desk } = back(["r-0"]);
    desk.free({ picked: ["t-1"], procedures: ["b-1"] });
    visit.withdrawn.add("r-0");
    expect(await desk.press()).toEqual({ kind: "corrected" });
    expect([visit.orders.length, desk.draft.picked, desk.draft.procedures]).toEqual([1, ["t-1"], ["b-1"]]);
  });

  it("keeps what a press that stopped has done, and does the rest at the next: the results read, the tests ordered, the procedure to record", async () => {
    const { visit, desk } = back(["r-0"], ["ok", "ok", "ok", "ok", "failed"]);
    desk.free({ picked: ["t-1"], procedures: ["b-1"] });
    expect(await desk.press()).toEqual({ kind: "stopped" });
    expect(desk.draft).toMatchObject({ picked: [], procedures: [], progress: { ordered: 1, recorded: 0, toRecord: ["o-3-0"] } });
    expect(await desk.press()).toMatchObject({ kind: "sent" });
    expect([desk.draft.progress.toRecord, visit.broken]).toEqual([[], []]);
  });

  it("when the waiting one was corrected and read again since, goes on with those on the screen", async () => {
    const { visit, desk } = back(["r-0"], ["ok", "dropped"]);
    expect(await desk.press()).toEqual({ kind: "stopped" });
    visit.withdrawn.add("r-0");
    visit.results = [result("r-0b", visit.results[0]!.orderItemId)];
    desk.readAgain();
    expect(await desk.press()).toMatchObject({ kind: "sent" });
    expect([...visit.read.keys()]).toEqual(["r-0b"]);
  });
});

describe("the review the doctor asks for", () => {
  function seen(outcomes: Outcome[] = []) {
    const visit = new Visit();
    const taken = visit.order("lab", 1);
    taken.items[0]!.status = "done";
    visit.results = [result("r-0", taken.items[0]!.id)];
    visit.outcome = () => outcomes.shift() ?? "ok";
    const desk = new Desk(visit);
    desk.free({ medicines: [medicine()], review: { by: "date", typed: "2026-12-22" } });
    return { visit, desk };
  }

  it("is booked after the prescription and before the note is signed, and its day said as the patient is sent on", async () => {
    // The note saved, the result read, the prescription written, and the booking refused: nothing signed yet.
    const { visit, desk } = seen(["ok", "ok", "ok", "failed"]);
    expect(await desk.press()).toEqual({ kind: "stopped" });
    expect([visit.orders.length, visit.booked, visit.note]).toEqual([2, [], "draft"]);
    expect(await desk.press()).toMatchObject({ kind: "sent", to: "pharmacy", prescription: "RX-1", review: "2026-12-22" });
    expect([visit.booked, visit.note, desk.draft.review, visit.broken]).toEqual([["2026-12-22"], "signed", null, []]);
  });

  it("refused, as one is booked at the clinic that day already, stops the press with the note unsigned and the review as typed", async () => {
    const { visit, desk } = seen();
    visit.taken = "2026-12-22";
    expect(await desk.press()).toEqual({ kind: "stopped" });
    expect([visit.booked, visit.note, visit.finished, desk.draft.review]).toEqual([[], "draft", null, { by: "date", typed: "2026-12-22" }]);
    desk.free({ review: null });
    expect(await desk.press()).toMatchObject({ kind: "sent", review: null });
    expect([visit.booked, visit.note, visit.broken]).toEqual([[], "signed", []]);
  });

  it("with no answer, is sent again as it was, and booked once; a press stopped after it does not book it again", async () => {
    // The answer to the booking is lost, then the signature refused.
    const { visit, desk } = seen(["ok", "ok", "ok", "lost", "ok", "ok", "ok", "failed"]);
    expect(await desk.press()).toEqual({ kind: "stopped" });
    expect(visit.waiting("book")).toMatchObject({ date: "2026-12-22" });
    expect(await desk.press()).toEqual({ kind: "stopped" });
    expect([visit.booked, desk.draft.progress.booked, desk.draft.review, visit.note]).toEqual([["2026-12-22"], "2026-12-22", null, "draft"]);
    expect(await desk.press()).toMatchObject({ kind: "sent", review: "2026-12-22" });
    expect([visit.booked, visit.broken]).toEqual([["2026-12-22"], []]);
  });
});

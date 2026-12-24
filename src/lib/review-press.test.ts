import { describe, expect, it } from "vitest";

import type { Booked } from "./consult-press";
import type { CallBack, CallBackBody } from "./review-press";
import type { ReviewBody, Reviewed } from "./reviews";

import { ApiError } from "./api/refusal";
import { type Action, READY, settle, toSend, waitingIn, type WriteState } from "./api/repeat-safe";
import { addDays } from "./dates";
import { asksBooking, callBackClinic, NO_CALL_BACK, pressReview, reviewPlan } from "./review-press";

const TODAY = "2026-12-24";
const CLINICS = [{ id: "c1", name: "General clinic" }, { id: "c2", name: "Diabetes clinic" }];
const CALLED = { code: "called_back" as const, note: "" };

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

/** The API's side, with its Idempotency-Key: a repeated key answers as it first did, and a refusal keeps nothing. */
class Api {
  booked: string[] = [];
  marked = 0;
  /** A day the patient is booked at the clinic already, by the front desk. */
  taken: string | null = null;
  readonly broken: string[] = [];
  outcome: () => Outcome = () => "ok";
  private readonly answers = new Map<string, unknown>();
  readonly states = new Map<string, WriteState<unknown, unknown>>();

  async send<Body, Done>(name: string, body: Body, write: (body: Body) => Done): Promise<WriteState<Body, Done>> {
    const action = toSend(waitingIn(this.states.get(name) ?? READY) as Action<Body> | null, body, null);
    const outcome = this.outcome();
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

  steps() {
    return {
      book: { press: (body: CallBackBody) => this.send<CallBackBody, Booked>("book", body, (sent) => {
        if (this.marked > 0)
          this.broken.push("booked after the result was marked read");
        if (sent.date === this.taken)
          throw refusal("already_booked");
        this.booked.push(sent.date);
        return { date: sent.date } as Booked;
      }) },
      mark: { press: (body: ReviewBody) => this.send<ReviewBody, Reviewed>("mark", body, () => {
        this.marked += 1;
        return {} as Reviewed;
      }) },
    };
  }
}

/** The doctor's panel, driven as its controls allow: the booking typed, and pressed until it is done. */
class Desk {
  callBack: CallBack = { review: { by: "days", typed: "3" }, clinicId: "c2", booked: null };
  constructor(readonly api: Api) {}

  async press() {
    const planned = reviewPlan({
      pick: CALLED,
      needed: true,
      callBack: this.callBack,
      halfTyped: false,
      clinics: CLINICS,
      remembered: null,
      patientId: "p1",
      today: TODAY,
      waiting: { book: this.api.waiting("book"), mark: this.api.waiting("mark") },
    });
    if (!planned.ok)
      throw new Error(JSON.stringify(planned.problems));
    return pressReview(planned.plan, this.api.steps(), (booked) => {
      this.callBack = { ...this.callBack, booked };
    });
  }
}

describe("a result called back, booked by one press", () => {
  it("books it, then marks it read, once each, whatever answers are lost or dropped", async () => {
    for (let seed = 1; seed <= 300; seed++) {
      const random = numbers(seed);
      const api = new Api();
      api.outcome = () => {
        const n = random();
        return n < 0.55 ? "ok" : n < 0.7 ? "lost" : n < 0.85 ? "dropped" : "failed";
      };
      const desk = new Desk(api);
      let presses = 0;
      let ended = await desk.press();
      while (!(ended.step === "mark" && ended.kind === "done") && presses++ < 200)
        ended = await desk.press();
      expect([seed, ended]).toEqual([seed, { step: "mark", kind: "done" }]);
      expect([seed, api.booked, api.marked, api.broken]).toEqual([seed, [addDays(TODAY, 3)], 1, []]);
      expect(desk.callBack.booked).toEqual({ date: addDays(TODAY, 3), clinic: "Diabetes clinic" });
    }
  });

  it("stops before marking it read when the booking is refused, and marks it alone once the day is cleared", async () => {
    const api = new Api();
    api.taken = addDays(TODAY, 3);
    const desk = new Desk(api);
    expect(await desk.press()).toEqual({ step: "book", kind: "refused" });
    expect(api.marked).toBe(0);
    desk.callBack = { ...desk.callBack, review: { by: "days", typed: "" } };
    expect(await desk.press()).toEqual({ step: "mark", kind: "done" });
    expect([api.booked, api.marked]).toEqual([[], 1]);
  });

  it("marks it read without a booking when no day is typed, or another thing was done", () => {
    const plan = (over: Partial<Parameters<typeof reviewPlan>[0]>) => reviewPlan({
      pick: CALLED,
      needed: false,
      callBack: NO_CALL_BACK,
      halfTyped: false,
      clinics: CLINICS,
      remembered: null,
      patientId: "p1",
      today: TODAY,
      waiting: { book: null, mark: null },
      ...over,
    });
    expect(plan({})).toEqual({ ok: true, plan: { book: null, mark: { action: "called_back" } } });
    expect(plan({ pick: { code: "advised_by_phone", note: "" }, callBack: { ...NO_CALL_BACK, review: { by: "days", typed: "3" } } }))
      .toEqual({ ok: true, plan: { book: null, mark: { action: "advised_by_phone" } } });
  });

  it("asks for a day it can book and a clinic, and says what to put right with what was done", () => {
    const plan = (callBack: CallBack, more: { halfTyped?: boolean; clinics?: typeof CLINICS | null; needed?: boolean; code?: null } = {}) => reviewPlan({
      pick: more.code === null ? { code: null, note: "" } : CALLED,
      needed: more.needed ?? false,
      callBack,
      halfTyped: more.halfTyped ?? false,
      clinics: more.clinics === undefined ? CLINICS : more.clinics,
      remembered: null,
      patientId: "p1",
      today: TODAY,
      waiting: { book: null, mark: null },
    });
    const inThree = { review: { by: "days" as const, typed: "3" }, clinicId: null, booked: null };
    expect(plan(inThree)).toEqual({ ok: false, problems: { clinic: "Choose the clinic." } });
    expect(plan(inThree, { clinics: null })).toEqual({ ok: false, problems: { clinic: "Choose the clinic." } });
    expect(plan({ ...inThree, clinicId: "c1", review: { by: "days", typed: "0" } })).toEqual({ ok: false, problems: { day: "Type the days as a whole number, from 1 to 365." } });
    expect(plan({ ...inThree, clinicId: "c1", review: { by: "date", typed: "" } }, { halfTyped: true })).toEqual({ ok: false, problems: { day: "Type the day, or choose it from the calendar." } });
    expect(plan({ ...inThree, clinicId: "c1" })).toEqual({ ok: true, plan: { book: { patientId: "p1", servicePointId: "c1", date: addDays(TODAY, 3), clinic: "General clinic" }, mark: { action: "called_back" } } });
    expect(plan(inThree, { code: null, needed: true })).toEqual({ ok: false, problems: { action: "choose" } });
    // Booked already: the press only marks it read.
    expect(plan({ ...inThree, clinicId: "c1", booked: { date: addDays(TODAY, 3), clinic: "General clinic" } })).toEqual({ ok: true, plan: { book: null, mark: { action: "called_back" } } });
  });

  it("sends again what waits for its answer, as it was sent", () => {
    // As the panel holds it: called back, the date field half typed, the clinics read again.
    const waiting = (book: CallBackBody | null, mark: ReviewBody | null) => reviewPlan({
      pick: CALLED,
      needed: true,
      callBack: { ...NO_CALL_BACK, review: { by: "date", typed: "" } },
      halfTyped: true,
      clinics: null,
      remembered: null,
      patientId: "p1",
      today: TODAY,
      waiting: { book, mark },
    });
    const book = { patientId: "p1", servicePointId: "c1", date: addDays(TODAY, 3), clinic: "General clinic" };
    expect(waiting(null, { action: "called_back", note: "Sent" })).toEqual({ ok: true, plan: { book: null, mark: { action: "called_back", note: "Sent" } } });
    expect(waiting(book, null)).toEqual({ ok: true, plan: { book, mark: { action: "called_back" } } });
  });

  it("offers the clinic chosen, else the doctor's at the consultation, else the only one", () => {
    expect(callBackClinic(CLINICS, { clinicId: "c1" }, "c2")?.id).toBe("c1");
    expect(callBackClinic(CLINICS, { clinicId: null }, "c2")?.id).toBe("c2");
    expect(callBackClinic(CLINICS, { clinicId: "gone" }, "gone too")).toBeNull();
    expect(callBackClinic(CLINICS.slice(0, 1), { clinicId: null }, null)?.id).toBe("c1");
  });

  it("asks a booking only of a result called back, with a day typed, not booked yet", () => {
    const inThree: CallBack = { review: { by: "days", typed: "3" }, clinicId: null, booked: null };
    expect(asksBooking(CALLED, inThree, TODAY)).toBe(true);
    expect(asksBooking(CALLED, NO_CALL_BACK, TODAY)).toBe(false);
    expect(asksBooking({ code: "no_action_needed", note: "" }, inThree, TODAY)).toBe(false);
    expect(asksBooking(CALLED, { ...inThree, booked: { date: addDays(TODAY, 3), clinic: "General clinic" } }, TODAY)).toBe(false);
  });
});

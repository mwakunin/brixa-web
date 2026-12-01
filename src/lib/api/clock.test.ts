import { describe, expect, it } from "vitest";

import { apiClock } from "./clock";

/**
 * A desk whose clock is `wrong` ms out, calling an API whose answers say
 * their time at half way. Time passes for the desk's clock, its steady timer
 * and the API alike; the clock can be put right, and a computer asleep stops
 * its steady timer.
 */
function desk(wrong = 0) {
  let real = Date.parse("2026-11-30T09:00:00.400Z");
  let steady = 1_000;
  let out = wrong;
  const clock = apiClock(() => real + out, () => steady);
  const at = {
    pass(ms: number) {
      real += ms;
      steady += ms;
    },
    asleep(ms: number) {
      real += ms;
    },
    /** The desk's clock is put forward, or back. */
    putOn(ms: number) {
      out += ms;
    },
    call(takes: number, meanwhile: () => void = () => {}, date: (at: Date) => string | null = at => at.toUTCString()) {
      const sent = clock.sent();
      at.pass(takes / 2);
      const said = date(new Date(real));
      meanwhile();
      at.pass(takes / 2);
      clock.answered(said, sent);
    },
    /** A request is sent, whose answer does not come. */
    send: () => void clock.sent(),
    /** How far the clock is from the API's real time, in ms; nothing while it does not know it. */
    error: () => {
      const now = clock.now();
      return now === null ? null : Math.abs(now.getTime() - real);
    },
  };
  return at;
}

/** Whether the desk knows the API's time, to within `ms`: not knowing it is not being right about it. */
const knows = (at: ReturnType<typeof desk>, ms: number) => {
  const error = at.error();
  return error !== null && error < ms;
};

describe("the API's time, on a desk whose own clock may be wrong", () => {
  it("is not known before an answer says it, nor when one does not", () => {
    const at = desk();
    expect(at.error()).toBeNull();
    at.call(200, () => {}, () => null);
    at.call(200, () => {}, () => "nonsense");
    expect(at.error()).toBeNull();
  });

  it("is the API's within a second, however far out the desk's clock is, and however long ago the last answer was", () => {
    for (const wrong of [0, 40 * 60_000, -40 * 60_000, 86_400_000, -365 * 86_400_000]) {
      const at = desk(wrong);
      at.call(300);
      at.pass(2 * 3_600_000);
      expect([wrong, knows(at, 1_000)]).toEqual([wrong, true]);
    }
  });

  it("is the API's within a second from an answer that took a while, which says the time at its half way", () => {
    const at = desk(-40 * 60_000);
    at.call(4_800);
    expect(knows(at, 1_000)).toBe(true);
  });

  it("is not known once the desk's clock is put right, forward or back, until an answer says it again", () => {
    for (const by of [40 * 60_000, -40 * 60_000, 86_400_000, -6_000]) {
      const at = desk(-40 * 60_000);
      at.call(200);
      at.pass(5_000);
      at.putOn(by);
      expect([by, at.error()]).toEqual([by, null]);
      at.call(200);
      expect([by, knows(at, 1_000)]).toEqual([by, true]);
    }
  });

  it("is not known once the computer has slept, until an answer says it again", () => {
    const at = desk();
    at.call(200);
    at.asleep(3_600_000);
    expect(at.error()).toBeNull();
    at.call(200);
    expect(knows(at, 1_000)).toBe(true);
  });

  it("stays unknown, once found to have moved, though the two come to agree again: put back an hour, then asleep an hour", () => {
    for (const found of ["asked", "a request sent"]) {
      const at = desk();
      at.call(200);
      at.putOn(-3_600_000);
      if (found === "asked")
        at.error();
      else
        at.send();
      at.asleep(3_600_000);
      expect([found, at.error()]).toEqual([found, null]);
      at.call(200);
      expect([found, knows(at, 1_000)]).toEqual([found, true]);
    }
  });

  it("stays unknown, the two agreeing again, when it was an answer under way that found they had moved", () => {
    const at = desk();
    at.call(200);
    at.call(200, () => at.putOn(-3_600_000));
    at.asleep(3_600_000);
    expect(at.error()).toBeNull();
    at.call(200);
    expect(knows(at, 1_000)).toBe(true);
  });

  it("is not learned from an answer under way as they were found to have moved, though they agree again by the time it comes", () => {
    for (const found of ["asked", "a request sent"]) {
      for (const before of ["known", "not known yet"]) {
        const at = desk();
        if (before === "known")
          at.call(200);
        at.call(200, () => {
          at.putOn(-3_600_000);
          if (found === "asked")
            at.error();
          else
            at.send();
          at.asleep(3_600_000);
        });
        expect([found, before, at.error()]).toEqual([found, before, null]);
        at.call(200);
        expect([found, before, knows(at, 1_000)]).toEqual([found, before, true]);
      }
    }
  });

  it("is learned from an answer long after the page opened, however the clock was eased meanwhile", () => {
    const at = desk();
    at.pass(86_400_000);
    at.putOn(8_000);
    at.call(200);
    expect(knows(at, 1_000)).toBe(true);
  });

  it("stays known while the clock is eased by less than matters, as a computer keeping time does", () => {
    const at = desk();
    at.call(200);
    at.pass(3_600_000);
    at.putOn(1_800);
    expect(knows(at, 3_000)).toBe(true);
  });

  it("stays known as the clock is eased a little at a time all day, as each answer says it again", () => {
    const at = desk();
    for (let hour = 0; hour < 8; hour++) {
      at.call(200);
      at.pass(3_600_000);
      at.putOn(2_000);
      expect([hour, knows(at, 3_000)]).toEqual([hour, true]);
    }
  });

  it("is not learned from an answer the clock was put right under, or the computer slept through", () => {
    for (const meanwhile of ["put on", "asleep"]) {
      const at = desk();
      at.call(200, () => (meanwhile === "asleep" ? at.asleep(3_600_000) : at.putOn(-600_000)));
      expect([meanwhile, at.error()]).toEqual([meanwhile, null]);
    }
  });

  it("is not moved by an answer too slow to say it well, while it is known", () => {
    const at = desk(-40 * 60_000);
    at.call(200);
    const before = at.error()!;
    // A minute on the way back only: half way would be half a minute out.
    at.call(60_000, () => {}, date => new Date(date.getTime() - 30_000).toUTCString());
    expect(Math.abs(at.error()! - before)).toBeLessThan(1);
  });

  it("is learned from a slow answer when nothing better is known: never, or no longer", () => {
    const first = desk(-40 * 60_000);
    first.call(60_000);
    expect(knows(first, 60_000)).toBe(true);
    const later = desk();
    later.call(200);
    later.putOn(3_600_000);
    later.call(60_000);
    expect(knows(later, 60_000)).toBe(true);
  });
});

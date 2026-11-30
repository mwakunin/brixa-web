import { describe, expect, it } from "vitest";

import { apiClock } from "./clock";

/** A desk whose clock is `wrong` ms out, calling an API whose answers each take `takes` ms to come and say its time at half way. */
function desk(wrong: number) {
  let real = Date.parse("2026-11-30T09:00:00.400Z");
  const clock = apiClock(() => real + wrong);
  return {
    clock,
    call(takes: number, date: (at: Date) => string | null = at => at.toUTCString()) {
      const sentAt = real + wrong;
      const said = date(new Date(real + takes / 2));
      real += takes;
      clock.answered(said, sentAt);
    },
    pass: (ms: number) => {
      real += ms;
    },
    /** How far the clock is from the API's real time, in ms; nothing while it does not know it. */
    out: () => {
      const now = clock.now();
      return now === null ? null : now.getTime() - real;
    },
  };
}

describe("the API's time, on a desk whose own clock may be wrong", () => {
  it("is not known before an answer says it, nor when one does not", () => {
    const at = desk(0);
    expect(at.out()).toBeNull();
    at.call(200, () => null);
    at.call(200, () => "nonsense");
    expect(at.out()).toBeNull();
  });

  it("is the API's within a second, however far out the desk's clock is", () => {
    for (const wrong of [0, 40 * 60_000, -40 * 60_000, 86_400_000, -365 * 86_400_000]) {
      const at = desk(wrong);
      at.call(300);
      at.pass(25_000);
      expect([wrong, Math.abs(at.out()!) < 1_000]).toEqual([wrong, true]);
    }
  });

  it("follows a desk clock put right while it is open, with the next answer", () => {
    let real = Date.parse("2026-11-30T09:00:00Z");
    let wrong = -40 * 60_000;
    const clock = apiClock(() => real + wrong);
    const call = () => {
      const sentAt = real + wrong;
      real += 100;
      clock.answered(new Date(real).toUTCString(), sentAt);
    };
    call();
    wrong = 0;
    call();
    expect(Math.abs(clock.now()!.getTime() - real)).toBeLessThan(1_000);
  });

  it("is not moved by an answer too slow to say it well, once one has", () => {
    const at = desk(-40 * 60_000);
    at.call(200);
    const before = at.out()!;
    // A minute on the way back: half way would be half a minute out.
    at.call(60_000, () => new Date(Date.parse("2026-11-30T09:00:00Z")).toUTCString());
    expect(Math.abs(at.out()! - before)).toBeLessThan(1);
    // With nothing better known, a slow answer is better than the desk's clock.
    const first = desk(-40 * 60_000);
    first.call(60_000);
    expect(first.out()).not.toBeNull();
    expect(Math.abs(first.out()!)).toBeLessThan(60_000);
  });

  it("is not moved by an answer the desk's clock was changed under", () => {
    let now = Date.parse("2026-11-30T09:00:00Z");
    const clock = apiClock(() => now);
    clock.answered(new Date(now).toUTCString(), now);
    const sentAt = now;
    now -= 10 * 60_000;
    clock.answered(new Date(sentAt).toUTCString(), sentAt);
    expect(clock.now()!.getTime()).toBe(now + 500);
  });
});

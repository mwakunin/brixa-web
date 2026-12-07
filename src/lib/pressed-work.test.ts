import { describe, expect, it } from "vitest";

import { pressEnded, pressSeen, type PressedWork, pressing } from "./pressed-work";

describe("the work pressed here", () => {
  const a = pressing<string>({}, "a", "work a");
  const refusedOf = (known: PressedWork<string>) => Object.values(known).filter(one => one.refused).map(one => one.work);

  it("stays within reach while its answer is missing, and no longer once it is done", () => {
    expect(a).toEqual({ a: { work: "work a", refused: false } });
    expect(pressEnded(a, "a", "no_answer", false)).toEqual(a);
    expect(pressEnded(a, "a", "no_answer", true)).toEqual(a);
    expect(pressEnded(a, "a", "done", false)).toEqual({});
    expect(pressEnded(a, "a", "done", true)).toEqual({});
  });

  it("stays when it was refused with nobody looking, until it is looked at", () => {
    const refused = pressEnded(a, "a", "refused", false);
    expect(refusedOf(refused)).toEqual(["work a"]);
    expect(pressSeen(refused, "b")).toEqual(refused);
    expect(pressSeen(refused, "a")).toEqual({});
    // Looked at as it was refused, it is seen already.
    expect(pressEnded(a, "a", "refused", true)).toEqual({});
  });

  it("is not seen by being looked at while its answer is missing", () => {
    expect(pressSeen(a, "a")).toEqual(a);
  });

  it("is pressed again as a new press, its refusal over", () => {
    expect(refusedOf(pressing(pressEnded(a, "a", "refused", false), "a", "work a"))).toEqual([]);
  });

  it("is each its own", () => {
    const two = pressing(a, "b", "work b");
    expect(Object.keys(two)).toEqual(["a", "b"]);
    expect(Object.keys(pressEnded(two, "a", "done", false))).toEqual(["b"]);
    expect(refusedOf(pressEnded(two, "b", "refused", false))).toEqual(["work b"]);
    // An answer to work that is no longer kept changes nothing.
    expect(pressEnded(two, "c", "refused", false)).toEqual(two);
  });
});

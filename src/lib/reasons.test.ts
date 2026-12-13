import { describe, expect, it } from "vitest";

import { codedReason, NO_REASON, reasonLine, reasonProblem } from "./reasons";

type Why = "wrong_test" | "duplicate" | "other";
const words = (code: Why) => ({ wrong_test: "Wrong test", duplicate: "Duplicate", other: "Other" })[code];

describe("a reason given in one press", () => {
  it("must be chosen, and Other needs words typed", () => {
    expect(reasonProblem<Why>(NO_REASON, "other")).toBe("choose");
    expect(reasonProblem<Why>({ code: null, note: "typed first" }, "other")).toBe("choose");
    expect(reasonProblem<Why>({ code: "other", note: "   " }, "other")).toBe("say");
    expect(reasonProblem<Why>({ code: "other", note: "Lab has no reagent" }, "other")).toBeNull();
    expect(reasonProblem<Why>({ code: "duplicate", note: "" }, "other")).toBeNull();
  });

  it("goes to an API that keeps a code with the note only when something was typed", () => {
    expect(codedReason<Why>({ code: "duplicate", note: "  " })).toEqual({ reason: "duplicate" });
    expect(codedReason<Why>({ code: "other", note: " Asked twice " })).toEqual({ reason: "other", note: "Asked twice" });
  });

  it("goes to an API that keeps one line as the choice's words, then what was typed; Other as typed alone", () => {
    expect(reasonLine<Why>({ code: "wrong_test", note: "" }, "other", words)).toBe("Wrong test");
    expect(reasonLine<Why>({ code: "wrong_test", note: " meant  a urine test " }, "other", words)).toBe("Wrong test: meant a urine test");
    expect(reasonLine<Why>({ code: "other", note: "Lab has no reagent" }, "other", words)).toBe("Lab has no reagent");
    expect(reasonLine<Why>({ code: "other", note: "  " }, "other", words)).toBe(words("other"));
  });
});

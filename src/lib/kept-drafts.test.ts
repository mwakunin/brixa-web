import { beforeEach, describe, expect, it } from "vitest";

import { toSend } from "./api/repeat-safe";
import { chooseFacility } from "./facility";
import { dropSentDraft, keepDraft, keptDraft, overRecord } from "./kept-drafts";

describe("a form kept unsent", () => {
  beforeEach(() => chooseFacility("f-main"));

  it("is dropped once what it sent is done, at the facility it was sent from, though the tab has moved since", () => {
    const { key } = toSend(null, {}, "f-main");
    keepDraft("lab-tests:result:1", "typed at main");
    chooseFacility("f-west");
    keepDraft("lab-tests:result:1", "typed at west");
    dropSentDraft("lab-tests:result:1", key);
    expect(keptDraft("lab-tests:result:1")).toBe("typed at west");
    chooseFacility("f-main");
    expect(keptDraft("lab-tests:result:1")).toBeNull();
  });

  it("shows what was changed over the record as it is now, never a field nobody touched as it was before", () => {
    const base = { code: "MF-100", county: "Nakuru" };
    const kept = { base, draft: { ...base, code: "MF-101" } };
    expect(overRecord(kept, { code: "MF-100", county: "Kiambu" })).toEqual({ code: "MF-101", county: "Kiambu" });
    expect(overRecord({ base, draft: base }, { code: "MF-200", county: "Kiambu" })).toEqual({ code: "MF-200", county: "Kiambu" });
  });
});

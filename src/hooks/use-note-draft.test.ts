import { describe, expect, it } from "vitest";

import { shownSaving } from "./use-note-draft";

describe("what the note's save says", () => {
  const refused = { kind: "unsaved" as const, why: "The visit is closed.", noAnswer: false };

  it("says a failed save until the words typed are saved, or nothing is left to save", () => {
    expect([
      shownSaving(refused, true, false, "2026-12-15T07:00:00.000Z"),
      shownSaving(refused, false, true, "2026-12-15T07:00:00.000Z"),
      shownSaving(refused, false, false, "2026-12-15T07:00:00.000Z"),
      shownSaving(refused, false, false, null),
    ]).toEqual([refused, refused, { kind: "saved", at: "2026-12-15T07:00:00.000Z" }, { kind: "saved", at: null }]);
  });

  it("says a save under way, or one done, as it is", () => {
    expect([shownSaving({ kind: "saving" }, false, false, null), shownSaving({ kind: "saved", at: null }, true, false, null)]).toEqual([{ kind: "saving" }, { kind: "saved", at: null }]);
  });
});

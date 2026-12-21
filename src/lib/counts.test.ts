import { describe, expect, it, vi } from "vitest";

import type { TakeLine } from "./counts";
import type { ItemListed } from "./stores";

import { countOutcome, countProblem, countsControlled, countsToKeep, countTyped, differing, draftsLeft, itemIdsOf, linesFound, mayCount, typingOn, uncounted } from "./counts";

const line = (batchId: string, over: Partial<TakeLine> = {}): TakeLine => ({ batchId, code: "PCM-500", name: "Paracetamol 500 mg tablets", baseUnit: "tablet", batchNumber: "PC-3301", expiresOn: "2027-03-31", counted: null, countedAt: null, expected: null, difference: null, ...over });
const item = (id: string, code: string, controlled: boolean | null) => ({ id, code, drug: controlled === null ? null : { controlled } }) as unknown as ItemListed;

describe("who counts", () => {
  it("is the pharmacy and the storekeeper, never the administrator alone", () => {
    expect(mayCount(["pharmacist"])).toBe(true);
    expect(mayCount(["pharm_tech"])).toBe(true);
    expect(mayCount(["storekeeper"])).toBe(true);
    expect(mayCount(["facility_admin", "finance_manager"])).toBe(false);
  });
});

describe("a controlled drug on the sheet", () => {
  const items = [item("s-1", "PCM-500", false), item("s-2", "MOR-10", true), item("s-3", "GLV", null)];

  it("is known by its item, scheduled or added here", () => {
    expect(countsControlled([line("b-1"), line("b-2", { code: "MOR-10" })], items)).toBe(true);
    expect(countsControlled([line("b-1"), line("b-3", { code: "GLV" })], items)).toBe(false);
    expect(countsControlled([line("b-2", { code: "MOR-10" })], [])).toBe(false);
  });
});

describe("finding a line", () => {
  const lines = [line("b-1"), line("b-2", { batchNumber: "PC-3420" }), line("b-3", { code: "GLV", name: "Gloves", batchNumber: null })];

  it("goes by the item or the batch, every word typed", () => {
    expect(linesFound(lines, "para 3420").map(one => one.batchId)).toEqual(["b-2"]);
    expect(linesFound(lines, "GLOVES").map(one => one.batchId)).toEqual(["b-3"]);
    expect(linesFound(lines, "null")).toEqual([]);
  });

  it("shows the whole sheet when nothing is typed", () => {
    expect(linesFound(lines, " ")).toHaveLength(3);
  });
});

describe("a count as typed", () => {
  it("is a whole number, nought included", () => {
    expect(countTyped("0")).toBe(0);
    expect(countTyped("1,200")).toBe(1200);
    for (const typed of ["", "2.5", "2,5", "1 5", "-3", "ten"])
      expect(countTyped(typed), typed).toBeNull();
  });

  it("is to put right when it is anything else, and not when nothing is typed", () => {
    expect(countProblem("2.5")).toBe(true);
    expect(countProblem("58")).toBe(false);
    expect(countProblem(" ")).toBe(false);
    expect(countProblem(undefined)).toBe(false);
  });
});

describe("what is typed on a sheet", () => {
  it("is the same each time the sheet is shown, and its own", () => {
    const typing = typingOn("t-1");
    typing.change({ "b-1": "58", "b-2": "12" });
    typing.left.add("b-1");
    expect(typingOn("t-1").drafts()).toEqual({ "b-1": "58", "b-2": "12" });
    expect([...typingOn("t-1").left]).toEqual(["b-1"]);
    expect(typingOn("t-2").drafts()).toEqual({});
  });

  it("forgets only what was kept, and tells whoever shows it", () => {
    const typing = typingOn("t-3");
    typing.change({ "b-1": "58", "b-2": "12" });
    typing.left.add("b-1").add("b-2");
    const changed = vi.fn();
    const stop = typing.watch(changed);
    typing.kept(["b-1"]);
    expect(typing.drafts()).toEqual({ "b-2": "12" });
    expect([...typing.left]).toEqual(["b-2"]);
    expect(changed).toHaveBeenCalledTimes(1);
    stop();
    typing.change({});
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("waits to finish, whichever showing of the sheet it was pressed on, until it is told otherwise", () => {
    const typing = typingOn("t-5");
    const changed = vi.fn();
    typing.watch(changed);
    typing.keepLast(true);
    expect([typingOn("t-5").keepingLast(), typingOn("t-6").keepingLast()]).toEqual([true, false]);
    typing.keepLast(false);
    expect(typingOn("t-5").keepingLast()).toBe(false);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("is saved by one run at a time, joined by a sheet shown again", async () => {
    let end: (kept: boolean) => void = () => {};
    const first = typingOn("t-4").save(() => new Promise((resolve) => {
      end = resolve;
    }));
    const second = vi.fn(async () => true);
    const joined = typingOn("t-4").save(second);
    end(false);
    expect([await first, await joined]).toEqual([false, false]);
    expect(second).not.toHaveBeenCalled();
    expect(await typingOn("t-4").save(second)).toBe(true);
  });
});

describe("the counts to keep", () => {
  const lines = [line("b-1"), line("b-2", { counted: 120 }), line("b-3")];

  it("are those typed and left, nought too", () => {
    expect(countsToKeep({ "b-1": "0", "b-2": "118", "b-3": "5" }, new Set(["b-1", "b-2"]), lines)).toEqual([{ batchId: "b-1", quantity: 0 }, { batchId: "b-2", quantity: 118 }]);
  });

  it("are never one that is not a whole number, nor one kept already", () => {
    expect(countsToKeep({ "b-1": "2.5", "b-2": "120", "b-3": "" }, new Set(["b-1", "b-2", "b-3"]), lines)).toEqual([]);
  });

  it("leave what is typed only while the sheet does not hold it", () => {
    expect(draftsLeft({ "b-1": "58", "b-2": "120", "b-3": "x", "b-4": " " }, lines)).toEqual({ "b-1": "58", "b-3": "x" });
  });
});

describe("the lines nobody has counted", () => {
  it("are those with no count: nought is one", () => {
    expect(uncounted([line("b-1"), line("b-2", { counted: 0 })]).map(one => one.batchId)).toEqual(["b-1"]);
  });
});

describe("a finished count", () => {
  const lines = [line("b-1", { difference: 0 }), line("b-2", { difference: -2 }), line("b-3", { code: "GLV", difference: 5 }), line("b-4", { difference: 1 })];

  it("differs where more or fewer were counted than expected, and those items are counted again, each once", () => {
    expect(differing(lines).map(one => one.batchId)).toEqual(["b-2", "b-3", "b-4"]);
    expect(itemIdsOf(differing(lines), [item("s-1", "PCM-500", false), item("s-2", "MOR-10", true), item("s-3", "GLV", null)])).toEqual(["s-1", "s-3"]);
  });

  it("says where its correction stands", () => {
    const sent = { status: "submitted", adjustmentId: "a-1" } as const;
    expect(countOutcome(sent, { status: "pending" })).toBe("waiting");
    expect(countOutcome(sent, { status: "approved" })).toBe("corrected");
    expect(countOutcome(sent, { status: "rejected" })).toBe("rejected");
    expect(countOutcome(sent, { status: "withdrawn" })).toBe("withdrawn");
  });

  it("claims nothing of a correction not read, and none was asked for when nothing differed", () => {
    expect(countOutcome({ status: "submitted", adjustmentId: "a-1" }, undefined)).toBe("sent");
    expect(countOutcome({ status: "submitted", adjustmentId: null }, undefined)).toBe("matched");
    expect(countOutcome({ status: "cancelled", adjustmentId: null }, undefined)).toBe("cancelled");
    expect(countOutcome({ status: "counting", adjustmentId: null }, undefined)).toBe("counting");
  });
});

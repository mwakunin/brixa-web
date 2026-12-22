import { describe, expect, it } from "vitest";

import type { NoteListed } from "@/lib/stores";

import { blankSheet, openingStands, readSheet, sheetText, startDay, toPutRightFirst } from "./load-sheets";

const bytes = (...values: number[]) => new Uint8Array(values).buffer;
const file = (name: string, text: string) => ({ name, arrayBuffer: async () => new TextEncoder().encode(text).buffer as ArrayBuffer });

describe("sheetText", () => {
  it("reads UTF-8, without the mark a spreadsheet puts first", () => {
    expect(sheetText(bytes(0xEF, 0xBB, 0xBF, 0x63, 0xC3, 0xA9))).toBe("cé");
  });

  it("reads Windows' own letters when it is not UTF-8", () => {
    // "é" and an en dash, as Excel's plain CSV writes them.
    expect(sheetText(bytes(0x63, 0xE9, 0x96))).toBe("cé–");
  });
});

describe("readSheet", () => {
  it("gives the file's text, and a new choice each time, though the file is the same", async () => {
    const chosen = file("Opening.CSV", "code\nA");
    const [first, second] = [await readSheet("opening", chosen), await readSheet("opening", chosen)];
    if (!("sheet" in first) || !("sheet" in second))
      throw new Error("not read");
    expect(first.sheet).toMatchObject({ name: "Opening.CSV", csv: "code\nA" });
    expect(second.sheet.id).not.toBe(first.sheet.id);
  });

  it("refuses a workbook, an empty file, one too long for its sheet, and one that cannot be read", async () => {
    expect(await readSheet("items", file("items.xlsx", "PK"))).toEqual({ problem: "not_csv" });
    expect(await readSheet("items", file("items.csv", " \r\n"))).toEqual({ problem: "empty" });
    const long = file("long.csv", "a".repeat(1_000_001));
    expect(await readSheet("opening", long)).toEqual({ problem: "too_long" });
    expect(await readSheet("items", long)).toHaveProperty("sheet");
    expect(await readSheet("items", { name: "gone.csv", arrayBuffer: () => Promise.reject(new Error("gone")) })).toEqual({ problem: "unreadable" });
  });
});

describe("the answer, for reading", () => {
  it("puts the rows to put right first, each part in the sheet's order", () => {
    const rows = [{ row: 2, problems: [] }, { row: 3, problems: ["x"] }, { row: 4, problems: [] }, { row: 5, problems: ["y"] }];
    expect(toPutRightFirst(rows).map(row => row.row)).toEqual([3, 5, 2, 4]);
  });

  it("offers the opening stock until it is loaded, or a delivery has come in", () => {
    const delivery = { kind: "delivery" } as NoteListed;
    const opening = { kind: "opening" } as NoteListed;
    expect(openingStands([])).toEqual({ kind: "open" });
    expect(openingStands([delivery])).toEqual({ kind: "moved" });
    expect(openingStands([delivery, opening])).toEqual({ kind: "loaded", note: opening });
  });

  it("takes a day the prices can start, today or later", () => {
    expect(startDay("2026-12-21", "2026-12-21")).toBe("2026-12-21");
    expect(startDay("2026-12-20", "2026-12-21")).toBeNull();
    expect(startDay("0002-01-01", "2026-12-21")).toBeNull();
    expect(startDay("", "2026-12-21")).toBeNull();
  });

  it("gives the blank sheet its header alone", () => {
    expect(decodeURIComponent(blankSheet("opening").split(",").slice(1).join(","))).toBe("code,batch_number,expires_on,quantity,unit_cost\r\n");
    expect(decodeURIComponent(blankSheet("patients").split(",").slice(1).join(","))).toBe("name,sex,age,seen_on,phone,op_number,residence\r\n");
  });
});

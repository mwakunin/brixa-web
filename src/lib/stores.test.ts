import { describe, expect, it } from "vitest";

import type { DeliveryDraft, ItemListed, Received, Store } from "./stores";

import { ApiError } from "./api/refusal";
import { costCovers, daysLeftIfSoon, deliveryChecked, emptyDelivery, emptyLine, itemsFound, levelTyped, mayReceive, maySetLevels, pharmacyStore, receivedWarnings, refusedLine, storeSaid, storesRefusal, unitsCounted } from "./stores";

const store = (over: Partial<Store>): Store => ({ id: "st-1", name: "Pharmacy", kind: "pharmacy", isActive: true, ...over });

describe("the store the pharmacy's stock is in", () => {
  it("is the active pharmacy", () => {
    expect(pharmacyStore([store({ id: "old", isActive: false }), store({ id: "main", name: "Main store", kind: "main" }), store({ id: "now" })])?.id).toBe("now");
  });

  it("is the one active store when there is no pharmacy, and none when there are several or none", () => {
    expect(pharmacyStore([store({ id: "only", kind: "other" })])?.id).toBe("only");
    expect(pharmacyStore([store({ id: "a", kind: "other" }), store({ id: "b", kind: "main" })])).toBeNull();
    expect(pharmacyStore([store({ isActive: false })])).toBeNull();
    expect(pharmacyStore([])).toBeNull();
  });
});

describe("a store in a sentence", () => {
  it("is the pharmacy, whatever it is called here, and any other by its name", () => {
    expect(storeSaid(store({ name: "OPD chemist" }))).toBe("the pharmacy");
    expect(storeSaid(store({ kind: "main", name: "Main store" }))).toBe("Main store");
  });
});

describe("what a delivery line's total cost covers", () => {
  const tablets = { baseUnit: "tablet", packSize: 100 };

  it("is every pack, with the units in them, or the loose units", () => {
    expect(costCovers({ quantity: "5", inPacks: true }, tablets)).toBe("For all 5 packs: 500 tablets");
    expect(costCovers({ quantity: "1", inPacks: true }, tablets)).toBe("For the pack: 100 tablets");
    expect(costCovers({ quantity: "30", inPacks: false }, tablets)).toBe("For 30 tablets");
  });

  it("is all of them, before the item is chosen or a whole number is typed", () => {
    expect(costCovers({ quantity: "5", inPacks: true }, undefined)).toBe("For all of them, not for one.");
    expect(costCovers({ quantity: "", inPacks: true }, tablets)).toBe("For all of them, not for one.");
  });
});

describe("finding an item", () => {
  const items = [{ code: "AL-24", name: "Artemether/lumefantrine 20/120 mg tablets" }, { code: "PCM-500", name: "Paracetamol 500 mg tablets" }];

  it("finds every item whose name or code holds every word typed, in any case", () => {
    expect(itemsFound(items, "para").map(item => item.code)).toEqual(["PCM-500"]);
    expect(itemsFound(items, "  TABLETS 500 ").map(item => item.code)).toEqual(["PCM-500"]);
    expect(itemsFound(items, "al-24").map(item => item.code)).toEqual(["AL-24"]);
    expect(itemsFound(items, "tablets").map(item => item.code)).toEqual(["AL-24", "PCM-500"]);
  });

  it("finds nothing when nothing is typed, or nothing matches", () => {
    expect(itemsFound(items, "  ")).toEqual([]);
    expect(itemsFound(items, "amoxicillin")).toEqual([]);
  });
});

describe("a reorder level as typed", () => {
  it("is a whole number of units, zero for never", () => {
    expect(levelTyped("500")).toBe(500);
    expect(levelTyped(" 1,000 ")).toBe(1000);
    expect(levelTyped("0")).toBe(0);
  });

  it("is nothing for anything else", () => {
    for (const typed of ["", "-1", "2.5", "ten", "1234567890", "1,5", "1 5", "10,00", ",5"])
      expect(levelTyped(typed), typed).toBeNull();
  });
});

describe("a delivery as sent", () => {
  const today = "2026-12-21";
  const items = [
    { id: "s-pcm", code: "PCM-500", name: "Paracetamol 500 mg tablets", category: "drug", drug: { code: "pcm" }, packSize: 1000, baseUnit: "tablet" },
    { id: "s-gloves", code: "GLV-M", name: "Surgical gloves, medium", category: "consumable", drug: null, packSize: 100, baseUnit: "glove" },
  ] as ItemListed[];
  const filled = (): DeliveryDraft => ({
    supplier: " MEDS Kenya ",
    reference: "DN 88213",
    receivedOn: today,
    checkedBy: "m-rose",
    lines: [
      { ...emptyLine(), stockItemId: "s-pcm", batchNumber: " PC-3420 ", expiresOn: "2028-01-31", quantity: "2", cost: "900.00" },
      { ...emptyLine(), stockItemId: "s-gloves", quantity: "150", inPacks: false, cost: "1,350" },
    ],
  });

  it("sends each line's packs or loose units, its batch and expiry when given, and its cost in cents", () => {
    expect(deliveryChecked(filled(), items, "st-1", today)).toEqual({
      body: {
        storeId: "st-1",
        supplier: "MEDS Kenya",
        supplierReference: "DN 88213",
        receivedOn: today,
        checkedBy: "m-rose",
        lines: [
          { stockItemId: "s-pcm", batchNumber: "PC-3420", expiresOn: "2028-01-31", packs: 2, totalCostCents: 90_000 },
          { stockItemId: "s-gloves", units: 150, totalCostCents: 135_000 },
        ],
      },
    });
  });

  it("leaves out a delivery note number not given, and takes a delivery given free", () => {
    const draft = { ...filled(), reference: "  ", lines: [{ ...filled().lines[1], cost: "0" }] };
    const checked = deliveryChecked(draft, items, "st-1", today);
    expect("body" in checked && checked.body).toEqual({ storeId: "st-1", supplier: "MEDS Kenya", receivedOn: today, checkedBy: "m-rose", lines: [{ stockItemId: "s-gloves", units: 150, totalCostCents: 0 }] });
  });

  it("says what must be put right first, by field and by line", () => {
    const draft = filled();
    draft.supplier = " ";
    draft.checkedBy = "";
    draft.receivedOn = "2026-12-22";
    draft.lines[0] = { ...draft.lines[0], batchNumber: "", expiresOn: "", quantity: "0", cost: "12.345" };
    draft.lines[1] = { ...draft.lines[1], stockItemId: "" };
    const second = emptyLine();
    draft.lines.push({ ...second, stockItemId: "s-gloves", quantity: "1", cost: "10" });
    expect(deliveryChecked(draft, items, "st-1", today)).toEqual({
      problems: {
        delivery: { supplier: true, receivedOn: true, checkedBy: true },
        lines: {
          [draft.lines[0].key]: { batch: true, expiry: true, quantity: true, cost: true },
          [draft.lines[1].key]: { item: true },
        },
      },
    });
  });

  it("asks a consumable for no batch or expiry", () => {
    const draft = filled();
    draft.lines = [draft.lines[1]];
    expect("body" in deliveryChecked(draft, items, "st-1", today)).toBe(true);
  });

  it("starts with one line to fill, received today, each line its own key", () => {
    const draft = emptyDelivery(today);
    expect(draft).toMatchObject({ supplier: "", receivedOn: today, checkedBy: "", lines: [{ stockItemId: "", inPacks: true }] });
    expect(emptyLine().key).not.toBe(emptyLine().key);
  });
});

describe("a refused delivery", () => {
  const refused = (fields: Record<string, unknown>, message = "Line 2: This batch has expired; expired stock is not received") =>
    new ApiError({ kind: "refused", code: "already_expired", message, fields }, 409);
  const draft = { lines: [{ ...emptyLine() }, { ...emptyLine() }] };

  it("names the line it is about, by the line's key, without the place in what was sent", () => {
    expect(refusedLine(refused({ line: 2 }), draft)).toEqual({ key: draft.lines[1].key, text: "This batch has expired; expired stock is not received" });
    expect(refusedLine(refused({}), draft)?.key).toBe(draft.lines[1].key);
  });

  it("is about no line when it names none, or one not sent", () => {
    expect(refusedLine(refused({}, "Someone other than whoever received the delivery checks it"), draft)).toBeNull();
    expect(refusedLine(refused({ line: 3 }), draft)).toBeNull();
    expect(refusedLine(new TypeError("x"), draft)).toBeNull();
    expect(storesRefusal(refused({ line: 2 }))).toBe("This batch has expired; expired stock is not received");
  });
});

describe("what a received delivery warns of", () => {
  it("names each line expiring soon by its item and batch", () => {
    const received = {
      items: [{ line: 1, name: "Paracetamol 500 mg tablets", batchNumber: "PC-3420" }, { line: 2, name: "Coartem 20/120", batchNumber: "AL-2310" }],
      warnings: [{ line: 2, code: "expires_soon", expiresOn: "2027-03-19" }, { line: 9, code: "expires_soon", expiresOn: "2027-03-19" }],
    } as unknown as Received;
    expect(receivedWarnings(received)).toEqual([{ line: 2, name: "Coartem 20/120", batchNumber: "AL-2310", expiresOn: "2027-03-19" }]);
  });
});

describe("a batch typed on a delivery", () => {
  const today = "2026-12-21";

  it("has its days left told while fewer than 90, as the API warns of it", () => {
    expect(daysLeftIfSoon("2026-12-21", today)).toBe(0);
    expect(daysLeftIfSoon("2027-03-20", today)).toBe(89);
  });

  it("is not told from 90 days on, once expired, or before its date is whole", () => {
    expect(daysLeftIfSoon("2027-03-21", today)).toBeNull();
    expect(daysLeftIfSoon("2026-12-20", today)).toBeNull();
    expect(daysLeftIfSoon("", today)).toBeNull();
  });
});

describe("so many of an item's unit", () => {
  it("marks the thousands, and names a measure as it is", () => {
    expect(unitsCounted(1000, "tablet")).toBe("1,000 tablets");
    expect(unitsCounted(1, "tablet")).toBe("1 tablet");
    expect(unitsCounted(5, "mL")).toBe("5 mL");
  });
});

describe("who works the stock", () => {
  it("receives deliveries: the pharmacy and the storekeeper, never the administrator alone", () => {
    expect(mayReceive(["pharm_tech"])).toBe(true);
    expect(mayReceive(["storekeeper"])).toBe(true);
    expect(mayReceive(["facility_admin"])).toBe(false);
  });

  it("sets reorder levels: the pharmacist, the storekeeper and the administrator, not the technician", () => {
    expect(maySetLevels(["pharmacist"])).toBe(true);
    expect(maySetLevels(["facility_admin"])).toBe(true);
    expect(maySetLevels(["pharm_tech"])).toBe(false);
  });
});

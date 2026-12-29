import { describe, expect, it } from "vitest";

import type { PricedItem } from "./prices";
import type { ServicePoint } from "./setup";
import type { Store } from "./stores";

import { en } from "@/strings/en";

import { ApiError } from "./api/refusal";
import {
  facilityChange,
  facilityEditsLeft,
  feeChoices,
  newPointChecked,
  otherEmergencyArea,
  pharmacyInUse,
  phoneShown,
  pointChange,
  pointEditsLeft,
  pointShown,
  pointsListed,
  setupRefusal,
  storeChange,
  triageInUse,
} from "./setup";

const facility = { phone: "+254712345678", address: "Off the main road, Sample town" };

describe("the hospital's details", () => {
  it("shows the phone as staff dial it, and nothing when there is none", () => {
    expect(phoneShown(facility)).toBe("0712 345 678");
    expect(phoneShown({ phone: null })).toBe("");
  });

  it("sends nothing when nothing was typed, or what was typed is what the record holds", () => {
    expect(facilityChange(facility, {})).toEqual({ kind: "nothing" });
    expect(facilityChange(facility, { phone: " 0712 345 678 ", address: "Off the main road, Sample town" })).toEqual({ kind: "nothing" });
  });

  it("sends only the field changed, so the other follows the record", () => {
    expect(facilityChange(facility, { address: " Opposite the market " })).toEqual({ kind: "change", body: { address: "Opposite the market" } });
    expect(facilityChange(facility, { phone: "0722 000 111" })).toEqual({ kind: "change", body: { phone: "0722 000 111" } });
  });

  it("clears a field left empty", () => {
    expect(facilityChange(facility, { phone: "  ", address: "" })).toEqual({ kind: "change", body: { phone: null, address: null } });
  });

  it("keeps a typed field only while it differs from the record", () => {
    expect(facilityEditsLeft(facility, { phone: "0712 345 678", address: "Elsewhere" })).toEqual({ address: "Elsewhere" });
    expect(facilityEditsLeft({ phone: null, address: null }, { phone: "", address: "" })).toEqual({});
  });

  it("keeps a space typed at the end, so more can be typed after it, and sends nothing for it alone", () => {
    const typed = { address: "Off the main road, Sample town " };
    expect(facilityEditsLeft(facility, typed)).toEqual(typed);
    expect(facilityChange(facility, typed)).toEqual({ kind: "nothing" });
  });
});

function point(fields: Partial<ServicePoint> = {}): ServicePoint {
  return { id: "p-general", name: "General OPD", kind: "consultation", consultationItemId: "i-consult", sensitiveCategory: null, emergencyArea: false, isActive: true, waiting: 0, ...fields };
}

describe("a triage point or clinic", () => {
  it("sends only what differs from the record", () => {
    expect(pointChange(point(), {})).toEqual({ kind: "nothing" });
    expect(pointChange(point(), { name: "General OPD", feeItemId: "i-consult", emergency: false })).toEqual({ kind: "nothing" });
    expect(pointChange(point(), { name: " Outpatients ", emergency: true })).toEqual({ kind: "change", body: { name: "Outpatients", emergencyArea: true } });
  });

  it("sends a fee and a private mark taken away as null", () => {
    expect(pointChange(point({ sensitiveCategory: "hiv" }), { feeItemId: null, sensitive: null })).toEqual({ kind: "change", body: { consultationItemId: null, sensitiveCategory: null } });
  });

  it("keeps a space typed at the end of a name, and sends nothing for it alone", () => {
    expect(pointEditsLeft(point(), { name: "General OPD " })).toEqual({ name: "General OPD " });
    expect(pointChange(point(), { name: "General OPD ", emergency: true })).toEqual({ kind: "change", body: { emergencyArea: true } });
    expect(pointChange(point(), { name: "General OPD " })).toEqual({ kind: "nothing" });
  });

  it("asks for a name when it is left empty", () => {
    expect(pointChange(point(), { name: "  " })).toEqual({ kind: "problems", problems: { name: true } });
  });

  it("shows the record with the changes over it, and follows the record where none is left", () => {
    const edits = { feeItemId: null, emergency: true };
    expect(pointShown(point(), edits)).toEqual({ name: "General OPD", feeItemId: null, sensitive: null, emergency: true });
    expect(pointEditsLeft(point({ consultationItemId: null }), edits)).toEqual({ emergency: true });
  });

  it("asks for a new point's name and what it is", () => {
    expect(newPointChecked({ name: " ", kind: null })).toEqual({ problems: { name: true, kind: true } });
    expect(newPointChecked({ name: " MCH ", kind: "consultation" })).toEqual({ body: { name: "MCH", kind: "consultation" } });
  });

  it("lists those in use apart from those retired, in the API's order", () => {
    const listed = pointsListed([point({ id: "t", kind: "triage" }), point({ id: "old", isActive: false }), point()]);
    expect(listed.inUse.map(one => one.id)).toEqual(["t", "p-general"]);
    expect(listed.retired.map(one => one.id)).toEqual(["old"]);
  });

  it("knows a triage point is in use, apart from the one asked about", () => {
    const points = [point({ id: "t", kind: "triage" }), point({ id: "t-old", kind: "triage", isActive: false }), point()];
    expect(triageInUse(points)).toBe(true);
    expect(triageInUse(points, "t")).toBe(false);
    expect(triageInUse([point()])).toBe(false);
  });

  it("finds the other clinic marked as the emergency area, retired or not", () => {
    const casualty = point({ id: "c", name: "Casualty", emergencyArea: true, isActive: false });
    expect(otherEmergencyArea([point(), casualty], "p-general")).toBe(casualty);
    expect(otherEmergencyArea([point(), casualty], "c")).toBeNull();
  });
});

function item(fields: Partial<PricedItem>): PricedItem {
  return { id: "i", code: "C1", name: "Consultation", category: "consultation", isActive: true, printedName: null, cashPriceCents: 50_000, nextCashPriceCents: null, nextCashPriceFrom: null, baseUnit: null, packSize: null, ...fields };
}

describe("a clinic's fee", () => {
  it("offers the consultation items in use, by name, and the one charged now though it is retired", () => {
    const items = [
      item({ id: "b", name: "Specialist consultation" }),
      item({ id: "a", name: "General consultation" }),
      item({ id: "lab", name: "Malaria test", category: "lab" }),
      item({ id: "old", name: "Old consultation", isActive: false }),
      item({ id: "gone", name: "Retired consultation", isActive: false }),
    ];
    expect(feeChoices(items, "old").map(one => one.id)).toEqual(["a", "old", "b"]);
    expect(feeChoices(items, null).map(one => one.id)).toEqual(["a", "b"]);
  });

  it("keeps offering the retired fee charged now while another is chosen, so it can be chosen back", () => {
    const items = [
      item({ id: "a", name: "General consultation" }),
      item({ id: "old", name: "Old consultation", isActive: false }),
      item({ id: "gone", name: "Retired consultation", isActive: false }),
    ];
    expect(feeChoices(items, "old", "a").map(one => one.id)).toEqual(["a", "old"]);
    expect(feeChoices(items, "a", "old").map(one => one.id)).toEqual(["a", "old"]);
  });
});

function store(fields: Partial<Store> = {}): Store {
  return { id: "s-pharmacy", name: "Pharmacy", kind: "pharmacy", isActive: true, ...fields };
}

describe("a store", () => {
  it("knows a pharmacy store is in use, apart from the one asked about", () => {
    expect(pharmacyInUse([store()])).toBe(true);
    expect(pharmacyInUse([store()], "s-pharmacy")).toBe(false);
    expect(pharmacyInUse([store({ isActive: false }), store({ id: "w", kind: "ward" })])).toBe(false);
  });

  it("sends a new name only once it differs, and asks for one left empty", () => {
    expect(storeChange(store(), undefined)).toEqual({ kind: "nothing" });
    expect(storeChange(store(), " Pharmacy ")).toEqual({ kind: "nothing" });
    expect(storeChange(store(), " ")).toEqual({ kind: "problems", problems: { name: true } });
    expect(storeChange(store(), "Main pharmacy")).toEqual({ kind: "change", body: { name: "Main pharmacy" } });
  });
});

describe("a refusal", () => {
  it("names the field the API found not valid", () => {
    const invalid = (path: string) => new ApiError({ kind: "invalid", issues: [{ path, message: "x" }] }, 422);
    expect(setupRefusal(invalid("phone"))).toBe(en.setup.facility.phoneProblem);
    expect(setupRefusal(invalid("address"))).toBe(en.setup.facility.addressProblem);
    expect(setupRefusal(invalid("name"))).toBe(en.setup.nameProblem);
    expect(setupRefusal(invalid(""))).toBe(en.errors.invalid);
  });

  it("says the API's message as it is", () => {
    expect(setupRefusal(new ApiError({ kind: "refused", code: "still_waiting", message: "Patients are still waiting there", fields: {} }, 409))).toBe("Patients are still waiting there");
  });
});

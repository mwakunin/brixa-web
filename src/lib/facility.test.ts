import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { canSwitch, chooseFacility, chosenFacilityId, landing, type MyFacility, pickerOrder, roleNames, settle, stillAt, workIn } from "./facility";

const main: MyFacility = { id: "f-main", name: "Sample Hospital", status: "active", membershipId: "m-main", roles: ["records_clerk"], standingIn: [], logoId: null };
const westside: MyFacility = { id: "f-west", name: "Sample Hospital, Westside", status: "active", membershipId: "m-west", roles: ["records_clerk", "cashier"], standingIn: [], logoId: null };
const east: MyFacility = { id: "f-east", name: "Sample Hospital, East", status: "suspended", membershipId: "m-east", roles: ["records_clerk"], standingIn: [], logoId: null };

describe("where someone lands after signing in", () => {
  it("goes straight in when only one facility is open to them", () => {
    expect(landing([main], null)).toEqual({ kind: "in", facility: main });
    expect(landing([main, east], null)).toEqual({ kind: "in", facility: main });
  });

  it("asks where when several are open and none was chosen", () => {
    expect(landing([main, westside], null)).toEqual({ kind: "pick" });
  });

  it("goes back to the facility this browser chose, while it is open to them", () => {
    expect(landing([main, westside], "f-west")).toEqual({ kind: "in", facility: westside });
  });

  it("forgets a choice that is no longer theirs, or no longer open", () => {
    expect(landing([main, westside], "f-elsewhere")).toEqual({ kind: "pick" });
    expect(landing([main, westside, east], "f-east")).toEqual({ kind: "pick" });
    expect(landing([main, east], "f-east")).toEqual({ kind: "in", facility: main });
  });

  it("shows the picker when every facility is suspended, so they can see why", () => {
    expect(landing([east], null)).toEqual({ kind: "pick" });
  });

  it("says so when they are a member nowhere", () => {
    expect(landing([], null)).toEqual({ kind: "none" });
    expect(landing([], "f-main")).toEqual({ kind: "none" });
  });
});

describe("the facility a tab works in", () => {
  /** The browser's storage, shared by every tab of this app; another tab writes it directly. */
  let shared: Map<string, string>;

  beforeEach(() => {
    shared = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => shared.get(key) ?? null,
      setItem: (key: string, value: string) => void shared.set(key, value),
      removeItem: (key: string) => void shared.delete(key),
    });
    chooseFacility(null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("starts a new tab from the facility last chosen in this browser", () => {
    shared.set("brixa.facilityId", "f-west");
    expect(chosenFacilityId()).toBe("f-west");
  });

  it("keeps working in its own facility when another tab chooses a different one", () => {
    chooseFacility("f-main");
    shared.set("brixa.facilityId", "f-west");
    expect(chosenFacilityId()).toBe("f-main");
  });

  it("works in the facility it shows without changing what other tabs start from", () => {
    shared.set("brixa.facilityId", "f-west");
    workIn("f-main");
    expect(chosenFacilityId()).toBe("f-main");
    expect(shared.get("brixa.facilityId")).toBe("f-west");
  });

  it("stays with the facility it started from, when another tab then chooses another", () => {
    shared.set("brixa.facilityId", "f-west");
    expect(settle([main, westside])).toEqual({ kind: "in", facility: westside });

    shared.set("brixa.facilityId", "f-main");

    expect(chosenFacilityId()).toBe("f-west");
    expect(settle([main, westside])).toEqual({ kind: "in", facility: westside });
  });

  it("says whether the tab still works at a facility, once it has moved and when it is back", () => {
    chooseFacility("f-main");
    expect(stillAt("f-main")).toBe(true);
    workIn("f-west");
    expect([stillAt("f-main"), stillAt("f-west")]).toEqual([false, true]);
    workIn("f-main");
    expect(stillAt("f-main")).toBe(true);
  });

  it("keeps a choice the browser's storage refused", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      },
      removeItem: () => {},
    });
    chooseFacility("f-west");
    expect(chosenFacilityId()).toBe("f-west");
  });

  it("forgets the choice everywhere on signing out", () => {
    chooseFacility("f-main");
    chooseFacility(null);
    expect(chosenFacilityId()).toBeNull();
    expect(shared.has("brixa.facilityId")).toBe(false);
  });
});

describe("the order of the picker", () => {
  it("lists the open facilities first, then the suspended, each by name as the API gave them", () => {
    expect(pickerOrder([main, east, westside]).map(f => f.id)).toEqual(["f-main", "f-west", "f-east"]);
  });
});

describe("naming someone's roles", () => {
  it("names each by its job, in the order given", () => {
    expect(roleNames(["records_clerk", "cashier"])).toBe("Records clerk, Cashier");
    expect(roleNames(["pharm_tech"])).toBe("Pharmacy technician");
  });
});

describe("switching facility", () => {
  it("is offered only when another facility is open to them", () => {
    expect(canSwitch([main, westside])).toBe(true);
    expect(canSwitch([main, east])).toBe(false);
    expect(canSwitch([main])).toBe(false);
  });
});

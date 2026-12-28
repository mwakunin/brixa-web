import { describe, expect, it } from "vitest";

import { deskAt, desksFor } from "./desks";

describe("the desks a person has", () => {
  it("are the front desk for a records clerk, and the cashier's for a cashier", () => {
    expect(desksFor(["records_clerk"]).map(desk => desk.id)).toEqual(["front-desk"]);
    expect(desksFor(["cashier"]).map(desk => desk.id)).toEqual(["cashier"]);
  });

  it("are triage for a nurse", () => {
    expect(desksFor(["nurse"]).map(desk => desk.id)).toEqual(["triage"]);
  });

  it("are Approvals, Money, Prices and Reports for a finance manager, and Staff after Approvals for the facility admin", () => {
    expect(desksFor(["finance_manager"]).map(desk => desk.id)).toEqual(["approvals", "money", "prices", "reports"]);
    expect(desksFor(["facility_admin"]).map(desk => desk.id)).toEqual(["approvals", "staff", "setup", "lab-tests", "money", "prices", "reports", "stock", "deliveries", "counts", "write-offs", "controlled-drugs"]);
  });

  it("are Reports alone for the auditor", () => {
    expect(desksFor(["auditor"]).map(desk => desk.id)).toEqual(["reports"]);
  });

  it("add Approvals for someone standing in for one who decides, after their own desks, and nothing else of the role", () => {
    expect(desksFor(["nurse"], [{ forRole: "facility_admin" }]).map(desk => desk.id)).toEqual(["triage", "approvals"]);
    expect(desksFor(["records_clerk", "cashier"], [{ forRole: "finance_manager" }]).map(desk => desk.id)).toEqual(["front-desk", "cashier", "approvals"]);
    expect(desksFor(["nurse"], []).map(desk => desk.id)).toEqual(["triage"]);
  });

  it("are listed front desk first, whatever order the roles come in", () => {
    expect(desksFor(["cashier", "records_clerk"]).map(desk => desk.id)).toEqual(["front-desk", "cashier"]);
  });

  it("are none while no desk for their roles is built", () => {
    expect(desksFor(["claims_officer"])).toEqual([]);
    expect(desksFor([])).toEqual([]);
  });

  it("send a doctor or a clinical officer to the consultation desk, with the results to review beside it", () => {
    expect(desksFor(["doctor"]).map(desk => desk.id)).toEqual(["consultation", "results"]);
    expect(desksFor(["clinical_officer"]).map(desk => desk.id)).toEqual(["consultation", "results"]);
  });

  it("send a lab technician or the lab supervisor to the lab", () => {
    expect(desksFor(["lab_tech"]).map(desk => desk.id)).toEqual(["lab"]);
    expect(desksFor(["lab_supervisor"]).map(desk => desk.id)).toEqual(["lab", "lab-tests"]);
  });
});

describe("the pharmacy", () => {
  it("is the desk of a pharmacist and of a pharmacy technician, with the stock beside it, and the controlled drugs for the pharmacist", () => {
    expect(desksFor(["pharmacist"]).map(desk => desk.id)).toEqual(["pharmacy", "stock", "deliveries", "counts", "write-offs", "controlled-drugs"]);
    expect(desksFor(["pharm_tech"]).map(desk => desk.id)).toEqual(["pharmacy", "stock", "deliveries", "counts", "write-offs"]);
  });

  it("leaves a storekeeper on the stock", () => {
    expect(desksFor(["storekeeper"]).map(desk => desk.id)).toEqual(["stock", "deliveries", "counts", "write-offs"]);
  });
});

describe("the desk a page belongs to", () => {
  it("is found by its path and the paths below it", () => {
    expect(deskAt("/front-desk")?.id).toBe("front-desk");
    expect(deskAt("/front-desk/new-patient")?.id).toBe("front-desk");
    expect(deskAt("/cashier")?.id).toBe("cashier");
    expect(deskAt("/triage")?.id).toBe("triage");
    expect(deskAt("/lab")?.id).toBe("lab");
    expect(deskAt("/pharmacy")?.id).toBe("pharmacy");
    expect(deskAt("/results-to-review")?.id).toBe("results");
  });

  it("is none for another page, even one whose name begins the same", () => {
    expect(deskAt("/")).toBeNull();
    expect(deskAt("/front-desks")).toBeNull();
  });
});

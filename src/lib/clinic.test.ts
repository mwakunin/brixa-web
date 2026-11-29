import { describe, expect, it } from "vitest";

import { clinicToWorkIn } from "./clinic";

describe("the clinic a doctor works in", () => {
  const open = [{ id: "general" }, { id: "dental" }];

  it("is the one asked for, while it is open", () => {
    expect(clinicToWorkIn(open, "dental", "general")).toBe("dental");
  });

  it("is the one remembered, when none is asked for or the one asked for is not open", () => {
    expect(clinicToWorkIn(open, null, "general")).toBe("general");
    expect(clinicToWorkIn(open, "closed", "general")).toBe("general");
  });

  it("is the only one open, when nothing chosen is", () => {
    expect(clinicToWorkIn([{ id: "general" }], null, "closed")).toBe("general");
  });

  it("is for the doctor to choose, with several open and none chosen", () => {
    expect(clinicToWorkIn(open, null, null)).toBeNull();
    expect(clinicToWorkIn(open, null, "closed")).toBeNull();
    expect(clinicToWorkIn([], null, null)).toBeNull();
  });
});

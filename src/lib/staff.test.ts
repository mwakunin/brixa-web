import { describe, expect, it } from "vitest";

import { othersThan } from "./staff";

describe("whom someone may name", () => {
  const staff = [{ id: "m-faith", name: "Faith Atieno" }, { id: "m-rose", name: "Rose Nyambura" }];

  it("is everyone here but themself, in the order given", () => {
    expect(othersThan(staff, "m-faith")).toEqual([{ id: "m-rose", name: "Rose Nyambura" }]);
    expect(othersThan(staff, "M-FAITH")).toEqual([{ id: "m-rose", name: "Rose Nyambura" }]);
    expect(othersThan(staff, "m-dennis")).toEqual(staff);
  });
});

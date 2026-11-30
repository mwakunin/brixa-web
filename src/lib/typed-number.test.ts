import { describe, expect, it } from "vitest";

import { mayBeThousands } from "./typed-number";

describe("a comma in a number as typed", () => {
  it("may be a thousand's before exactly three digits, whatever comes before it", () => {
    for (const typed of ["1,000", "250,000", "12,500", " 1,000 ", "1,250,000", "1,000.5", "0,125", "-1,000"])
      expect([typed, mayBeThousands(typed)]).toEqual([typed, true]);
  });

  it("is a decimal's otherwise, and a point always is", () => {
    for (const typed of ["2,5", "62,5", "10,25", "0,1250", "1000", "1.000", "2.5", "", "two", "1,00,000"])
      expect([typed, mayBeThousands(typed)]).toEqual([typed, false]);
  });
});

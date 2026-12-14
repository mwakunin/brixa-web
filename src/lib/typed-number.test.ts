import { describe, expect, it } from "vitest";

import { asTyped, mayBeThousands, tooManyDigits } from "./typed-number";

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

describe("the digits of a number as typed", () => {
  it("are too many past 15, when the number could not be sent as it was typed", () => {
    for (const typed of [`0.${"0".repeat(323)}1`, "123456789012345.6", "10.9000000000000001", "9".repeat(400), `  ${"1".repeat(16)}  `])
      expect([typed, tooManyDigits(typed)]).toEqual([typed, true]);
    for (const typed of ["123456789012345", "12345678.1234567", "-1,5", "0", ""])
      expect([typed, tooManyDigits(typed)]).toEqual([typed, false]);
  });
});

describe("a number written as it would be typed", () => {
  it("is in full, never an exponent, and reads back as the same number", () => {
    const written = [1e-7, 1.5e-7, -2.25e-8, 1e21, 1.234e21, 0.1, 12.5, -3, 0].map(value => [value, asTyped(value)]);
    expect(written).toEqual([
      [1e-7, "0.0000001"],
      [1.5e-7, "0.00000015"],
      [-2.25e-8, "-0.0000000225"],
      [1e21, "1000000000000000000000"],
      [1.234e21, "1234000000000000000000"],
      [0.1, "0.1"],
      [12.5, "12.5"],
      [-3, "-3"],
      [0, "0"],
    ]);
    for (const [value, text] of written)
      expect(Number(text)).toBe(value);
  });
});

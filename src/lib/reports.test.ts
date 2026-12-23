import { describe, expect, it } from "vitest";

import type { Takings } from "./reports";

import { amountForFile, closedByAnother, daysChecked, daysOf, daysSaid, differenceSaid, lessSaid, takingsFile, takingsFileName } from "./reports";

// A Wednesday.
const TODAY = "2026-12-02";

describe("the days a press means", () => {
  it("are today, or yesterday, alone", () => {
    expect(daysOf("today", TODAY)).toEqual({ from: TODAY, to: TODAY });
    expect(daysOf("yesterday", TODAY)).toEqual({ from: "2026-12-01", to: "2026-12-01" });
    expect(daysOf("yesterday", "2027-01-01")).toEqual({ from: "2026-12-31", to: "2026-12-31" });
  });

  it("are this week from its Monday, which is today on a Monday, and six days back on a Sunday", () => {
    expect(daysOf("week", TODAY)).toEqual({ from: "2026-11-30", to: TODAY });
    expect(daysOf("week", "2026-11-30")).toEqual({ from: "2026-11-30", to: "2026-11-30" });
    expect(daysOf("week", "2026-12-06")).toEqual({ from: "2026-11-30", to: "2026-12-06" });
  });

  it("are this month from its first", () => {
    expect(daysOf("month", TODAY)).toEqual({ from: "2026-12-01", to: TODAY });
  });
});

describe("days typed", () => {
  it("are put right as for the register: both chosen, in order, none ahead", () => {
    expect(daysChecked({ from: "", to: TODAY }, TODAY)).toEqual({ from: "day" });
    expect(daysChecked({ from: TODAY, to: "2026-11-30" }, TODAY)).toEqual({ to: "order" });
    expect(daysChecked({ from: TODAY, to: "2026-12-03" }, TODAY)).toEqual({ to: "ahead" });
  });

  it("cover at most 31 days, both counted", () => {
    expect(daysChecked({ from: "2026-11-01", to: "2026-12-01" }, TODAY)).toEqual({});
    expect(daysChecked({ from: "2026-11-01", to: "2026-12-02" }, TODAY)).toEqual({ to: "long" });
  });
});

describe("the days in words", () => {
  it("name today and yesterday, and any other day by its date", () => {
    expect(daysSaid({ from: TODAY, to: TODAY }, TODAY)).toBe("Today, 2 December 2026");
    expect(daysSaid({ from: "2026-12-01", to: "2026-12-01" }, TODAY)).toBe("Yesterday, 1 December 2026");
    expect(daysSaid({ from: "2026-11-03", to: "2026-11-03" }, TODAY)).toBe("3 November 2026");
  });

  it("say the first day's month and year only where they differ from the last's", () => {
    expect(daysSaid({ from: "2026-12-01", to: TODAY }, TODAY)).toBe("1 to 2 December 2026");
    expect(daysSaid({ from: "2026-11-28", to: TODAY }, TODAY)).toBe("28 November to 2 December 2026");
    expect(daysSaid({ from: "2026-12-28", to: "2027-01-03" }, "2027-01-03")).toBe("28 December 2026 to 3 January 2027");
  });
});

describe("figures said", () => {
  it("say money given back as taken off, and nothing as nothing", () => {
    expect(lessSaid(80_000)).toBe("KES 800 less");
    expect(lessSaid(0)).toBe("KES 0");
  });

  it("say a drawer against what was expected: exact, short, over, or still open", () => {
    expect(differenceSaid({ closedAt: "2026-12-02T14:00:00Z", varianceCents: 0 })).toBe("Exact");
    expect(differenceSaid({ closedAt: "2026-12-02T14:00:00Z", varianceCents: -5_000 })).toBe("KES 50 short");
    expect(differenceSaid({ closedAt: "2026-12-02T14:00:00Z", varianceCents: 5_000 })).toBe("KES 50 over");
    expect(differenceSaid({ closedAt: null, varianceCents: null })).toBe("Still open");
  });

  it("name who closed a shift only when it was not its cashier", () => {
    expect(closedByAnother({ cashierId: "a", closedBy: "a", closedByName: "Joyce" })).toBeNull();
    expect(closedByAnother({ cashierId: "a", closedBy: null, closedByName: null })).toBeNull();
    expect(closedByAnother({ cashierId: "a", closedBy: "b", closedByName: "Peter" })).toBe("Peter");
  });

  it("write an amount for a spreadsheet as shillings with two decimals", () => {
    expect(amountForFile(2_140_000)).toBe("21400.00");
    expect(amountForFile(250)).toBe("2.50");
    expect(amountForFile(-80_000)).toBe("-800.00");
  });
});

const tally = (count: number, amountCents: number) => ({ count, amountCents });
const zero = tally(0, 0);

const takings: Takings = {
  from: TODAY,
  to: TODAY,
  byMethod: [
    { method: "mpesa_c2b", ...tally(2, 300_000) },
    { method: "mpesa_stk", ...zero },
    { method: "cash", ...tally(1, 120_000) },
    { method: "card", ...zero },
    { method: "bank", ...zero },
  ],
  taken: tally(3, 420_000),
  givenBack: { ...tally(1, 80_000), byMethod: [{ method: "mpesa", ...zero }, { method: "cash", ...tally(1, 80_000) }, { method: "card", ...zero }, { method: "bank", ...zero }] },
  netCents: 340_000,
  byService: [{ category: "consultation", amountCents: 300_000 }, { category: "drug", amountCents: 100_000 }],
  notOnABillCents: 20_000,
  reversed: zero,
  letGo: [{ kind: "waiver", ...tally(1, 50_000) }, { kind: "credit_note", ...zero }, { kind: "write_off", ...zero }],
  shifts: [{
    id: "s",
    cashierId: "c",
    cashierName: "=Joyce, \"JJ\"",
    openedAt: "2026-12-02T05:00:00Z",
    openingFloatCents: 200_000,
    closedAt: null,
    declaredCashCents: null,
    closedBy: null,
    closedByName: null,
    cashCents: 120_000,
    cardCents: 0,
    paymentCount: 1,
    cashRefundsCents: 80_000,
    cardRefundsCents: 0,
    refundCount: 1,
    expectedCashCents: 240_000,
    varianceCents: null,
  }],
  mpesa: { received: tally(3, 330_000), placed: tally(2, 300_000), waiting: zero, toCheck: tally(1, 30_000), setAside: zero },
};

describe("the takings as a file", () => {
  it("hold the figures shown, a row each, given back as taken off, with what the API worked out and nothing added", () => {
    const lines = takingsFile(takings, "Sample Hospital", TODAY).split("\r\n");
    expect(lines.slice(0, 4)).toEqual(["Takings,Sample Hospital", "Days,\"Today, 2 December 2026\"", "", "Part,What,How many,Amount (KES)"]);
    expect(lines).toContain("By way of paying,\"M-Pesa, to the paybill\",2,3000.00");
    expect(lines).toContain("Given back,Given back in cash,1,-800.00");
    expect(lines).toContain("By way of paying,In all,,3400.00");
    expect(lines).toContain("By service,Pharmacy,,1000.00");
    expect(lines).toContain("By service,\"Paid, on no bill yet\",,200.00");
    expect(lines).toContain("By service,Given back,,-800.00");
    expect(lines).toContain("By service,In all,,3400.00");
    expect(lines).toContain("Let go,Waived,1,500.00");
    expect(lines).toContain("The paybill's own count,To check before it is placed,1,300.00");
    expect(lines.at(-1)).toBe("");
  });

  it("never let a name be read as a formula, and quote what holds a comma or a quote", () => {
    const lines = takingsFile(takings, "Sample Hospital", TODAY).split("\r\n");
    expect(lines).toContain("Cashiers' shifts,\"'=Joyce, \"\"JJ\"\" (Opened 2 December, 08:00), expected in the drawer\",,2400.00");
    const named = (name: string) => takingsFile({ ...takings, shifts: [{ ...takings.shifts[0], cashierName: name }] }, "Sample Hospital", TODAY);
    expect(named("-1+2 (x)")).toContain("Cashiers' shifts,\"'-1+2 (x) (Opened");
  });

  it("say each shift's times, and who closed it when it was not the cashier", () => {
    const closed = { ...takings.shifts[0], cashierName: "Joyce", closedAt: "2026-12-02T14:40:00Z", declaredCashCents: 230_000, varianceCents: -10_000, closedBy: "f", closedByName: "Ann" };
    const lines = takingsFile({ ...takings, shifts: [closed] }, "Sample Hospital", TODAY).split("\r\n");
    expect(lines).toContain("Cashiers' shifts,\"Joyce (2 December, 08:00 to 17:40; closed by Ann), difference\",,-100.00");
  });

  it("are named for their days", () => {
    expect(takingsFileName({ from: TODAY, to: TODAY })).toBe("takings-2026-12-02.csv");
    expect(takingsFileName({ from: "2026-12-01", to: TODAY })).toBe("takings-2026-12-01-to-2026-12-02.csv");
  });
});

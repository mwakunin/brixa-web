import { describe, expect, it } from "vitest";

import { ApiError, refusalOf } from "@/lib/api/refusal";
import { en } from "@/strings/en";

import { addedByFirstPress, adminBody, adminProblems, BLANK_HOSPITAL, codeTaken, firstNumber, type Hospital, hospitalBody, type HospitalDraft, hospitalProblems, hospitalRefusal, isSupport, linkLapsed } from "./hospitals";

const words = en.hospitals.form.problems;
const draft: HospitalDraft = { ...BLANK_HOSPITAL, name: " Mfano Hospital ", code: "mf-100", level: 4, adminName: "Asha Mfano", adminEmail: "asha@mfano.test" };

describe("who the page is for", () => {
  it("is Brixa support alone", () => {
    expect(isSupport({ role: "superadmin" })).toBe(true);
    expect(isSupport({ role: "user" })).toBe(false);
    expect(isSupport({})).toBe(false);
    expect(isSupport(undefined)).toBe(false);
  });
});

describe("what a new hospital must still have", () => {
  it("asks for everything the form does not start with", () => {
    expect(Object.keys(hospitalProblems(BLANK_HOSPITAL)).sort()).toEqual(["adminEmail", "adminName", "code", "level", "name"]);
  });

  it("finds nothing in a whole one, with or without a county", () => {
    expect(hospitalProblems(draft)).toEqual({});
    expect(hospitalProblems({ ...draft, county: "Nakuru" })).toEqual({});
  });

  it("refuses a code with other signs in it, and an email that is not one", () => {
    expect(hospitalProblems({ ...draft, code: "MF 100", adminEmail: "asha@mfano" })).toEqual({ code: words.code, adminEmail: words.adminEmail });
  });

  it("refuses OP and IP prefixes that could give two patients one number", () => {
    expect(hospitalProblems({ ...draft, outpatientPrefix: "M", inpatientPrefix: "M1" })).toEqual({ inpatientPrefix: words.inpatientMixed });
    expect(hospitalProblems({ ...draft, inpatientPrefix: "op-" })).toEqual({ inpatientPrefix: words.inpatientMixed });
  });

  it("refuses a paper prefix that is, begins, or is begun by either", () => {
    for (const paperPrefix of ["OP", "O", "IP/2"])
      expect(hospitalProblems({ ...draft, paperPrefix })).toEqual({ paperPrefix: words.paperMixed });
  });

  it("says a prefix is the wrong shape rather than mixed up", () => {
    expect(hospitalProblems({ ...draft, outpatientPrefix: "" })).toEqual({ outpatientPrefix: words.prefix });
  });

  it("takes a next number from 1 to a hundred million, in digits", () => {
    for (const nextOutpatient of ["", "0", "1.5", "1,000", "100000001"])
      expect(hospitalProblems({ ...draft, nextOutpatient })).toEqual({ nextOutpatient: words.nextNumber });
    expect(hospitalProblems({ ...draft, nextOutpatient: "100000000" })).toEqual({});
  });
});

describe("what is sent", () => {
  it("is trimmed, with codes in capitals and no county when none was typed", () => {
    expect(hospitalBody({ ...draft, outpatientPrefix: "mf/", nextOutpatient: "4821" })).toEqual({
      name: "Mfano Hospital",
      kmhfrCode: "MF-100",
      kephLevel: 4,
      numbering: { outpatientPrefix: "MF/", nextOutpatientNumber: 4821, inpatientPrefix: "IP", nextInpatientNumber: 1, paperNumberPrefix: "PO" },
      admin: { name: "Asha Mfano", email: "asha@mfano.test" },
    });
    expect(hospitalBody({ ...draft, county: " Nakuru " }).county).toBe("Nakuru");
  });
});

describe("the first number a patient is given", () => {
  it("is the prefix and at least four digits", () => {
    expect(firstNumber("op", "1")).toBe("OP0001");
    expect(firstNumber("OP", "48210")).toBe("OP48210");
  });

  it("is not guessed at while either is wrong", () => {
    expect(firstNumber("", "1")).toBeNull();
    expect(firstNumber("OP", "0")).toBeNull();
  });
});

describe("a code already on Brixa", () => {
  const taken = new ApiError(refusalOf(409, { message: "A facility with that KMHFR code already exists" }), 409);
  const pressed = new Date("2026-12-28T09:00:00Z");
  const hospital: Hospital = { id: "1", name: "Mfano Hospital", kmhfrCode: "MF-100", kephLevel: 4, status: "active", createdAt: "2026-12-28T09:00:02Z", awaitedAdmin: null };

  it("is told from other refusals, and said in words", () => {
    expect(codeTaken(taken)).toBe(true);
    expect(hospitalRefusal(taken)).toBe(en.hospitals.form.codeTaken);
    expect(codeTaken(new ApiError(refusalOf(500, {}), 500))).toBe(false);
    const joined = new ApiError(refusalOf(409, { code: "admin_joined", message: "Someone has already joined this hospital." }), 409);
    expect(codeTaken(joined)).toBe(false);
    expect(hospitalRefusal(joined)).toBe("Someone has already joined this hospital.");
  });

  it("is the first press's own hospital when it has its name and was added since", () => {
    expect(addedByFirstPress([hospital], draft, pressed)).toBe(hospital);
  });

  it("is another's when it was here before, or has another name", () => {
    expect(addedByFirstPress([{ ...hospital, createdAt: "2026-12-27T09:00:00Z" }], draft, pressed)).toBeNull();
    expect(addedByFirstPress([{ ...hospital, name: "Another Hospital" }], draft, pressed)).toBeNull();
    expect(addedByFirstPress([], draft, pressed)).toBeNull();
  });
});

describe("inviting the first administrator again", () => {
  it("asks for a name and an email, and sends them trimmed", () => {
    expect(adminProblems({ adminName: " ", adminEmail: "asha@mfano" })).toEqual({ adminName: words.adminName, adminEmail: words.adminEmail });
    expect(adminProblems(draft)).toEqual({});
    expect(adminBody({ adminName: " Asha Mfano ", adminEmail: " asha@mfano.test " })).toEqual({ name: "Asha Mfano", email: "asha@mfano.test" });
  });

  it("knows the link has lapsed from the moment it does, as the API does", () => {
    const awaited = { expiresAt: "2027-01-04T09:00:00Z" };
    expect(linkLapsed(awaited, new Date("2027-01-04T08:59:59Z"))).toBe(false);
    expect(linkLapsed(awaited, new Date("2027-01-04T09:00:00Z"))).toBe(true);
  });
});

it("says an email the API refuses in the field's own words", () => {
  const refused = new ApiError(refusalOf(422, { success: false, error: { issues: [{ path: ["admin", "email"], message: "Invalid email address" }] } }), 422);
  expect(hospitalRefusal(refused)).toBe(words.adminEmail);
});

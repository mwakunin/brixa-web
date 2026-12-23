import { describe, expect, it } from "vitest";

import type { Invitation, Member, StandIn } from "./staff";

import { ApiError } from "./api/refusal";
import {
  BLANK_LICENCE,
  councilFor,
  editsLeft,
  inviteBody,
  inviteProblems,
  licenceProblems,
  invitationsShown,
  keptRoles,
  memberChange,
  membersFound,
  NO_EDITS,
  needingAttention,
  othersThan,
  professionsOf,
  shownMember,
  staffRefusalText,
  standInChoices,
  standInDays,
  standInProblems,
  standInsShown,
} from "./staff";

describe("whom someone may name", () => {
  const staff = [{ id: "m-faith", name: "Faith Atieno" }, { id: "m-rose", name: "Rose Nyambura" }];

  it("is everyone here but themself, in the order given", () => {
    expect(othersThan(staff, "m-faith")).toEqual([{ id: "m-rose", name: "Rose Nyambura" }]);
    expect(othersThan(staff, "M-FAITH")).toEqual([{ id: "m-rose", name: "Rose Nyambura" }]);
    expect(othersThan(staff, "m-dennis")).toEqual(staff);
  });
});

const lucy: Member = {
  id: "m-lucy",
  name: "Lucy Wambui",
  email: "lucy@sample.test",
  roles: ["lab_tech"],
  sensitiveCategories: [],
  licence: { profession: "laboratory", council: "KMLTTB", councilName: "Kenya Medical Laboratory Technicians and Technologists Board", number: "MLT20871", expiresOn: "2026-11-30", state: "expired" },
};
const joyce: Member = { id: "m-joyce", name: "Joyce Mwangi", email: "joyce@sample.test", roles: ["records_clerk", "cashier"], sensitiveCategories: [], licence: null };

describe("the professions roles need a licence in", () => {
  it("are none for roles that need no licence, and in the API's order", () => {
    expect(professionsOf(["cashier", "records_clerk"])).toEqual([]);
    expect(professionsOf(["pharm_tech", "nurse"])).toEqual(["nurse", "pharmacy"]);
  });

  it("name the council when there is one, or the profession chosen", () => {
    expect(councilFor(["lab_supervisor"], "")).toBe("KMLTTB");
    expect(councilFor(["nurse", "pharm_tech"], "")).toBeNull();
    expect(councilFor(["nurse", "pharm_tech"], "pharmacy")).toBe("PPB");
  });

  it("asks again for the profession when the one chosen is not among the roles' now", () => {
    const typed = { number: "L-1", expiresOn: "2027-06-30", profession: "laboratory" as const };
    expect(licenceProblems(typed, ["nurse", "pharm_tech"])).toEqual({ profession: true });
    expect(licenceProblems({ ...typed, profession: "nurse" }, ["nurse", "pharm_tech"])).toEqual({});
    expect(licenceProblems(typed, ["nurse"])).toEqual({});
  });

  it("keeps roles the desk does not offer", () => {
    expect(keptRoles(["claims_officer", "cashier", "ward_nurse"])).toEqual(["claims_officer", "ward_nurse"]);
  });
});

describe("what saving a member sends", () => {
  it("is nothing until something changed, or was put back as it was", () => {
    expect(memberChange(lucy, NO_EDITS)).toEqual({ kind: "nothing" });
    expect(memberChange(lucy, { ...NO_EDITS, roles: ["lab_tech"], categories: [] })).toEqual({ kind: "nothing" });
  });

  it("sends a renewed licence alone", () => {
    const edits = { ...NO_EDITS, licence: { number: "mlt 30000", expiresOn: "2027-11-30", profession: "laboratory" as const } };
    expect(memberChange(lucy, edits)).toEqual({ kind: "change", parts: ["licence"], change: { licence: { number: "mlt 30000", expiresOn: "2027-11-30" } } });
  });

  it("sends roles in the same profession without the licence, which carries over", () => {
    expect(memberChange(lucy, { ...NO_EDITS, roles: ["lab_tech", "lab_supervisor"] })).toEqual({ kind: "change", parts: ["roles"], change: { roles: { roles: ["lab_tech", "lab_supervisor"] } } });
  });

  it("asks for a licence in the new profession, and sends it with the roles", () => {
    const edits = { ...NO_EDITS, roles: ["pharmacist" as const] };
    expect(shownMember(lucy, edits).licence).toEqual(BLANK_LICENCE);
    expect(memberChange(lucy, edits)).toEqual({ kind: "problems", licence: { number: true, expiresOn: true }, parts: ["roles", "licence"] });
    const typed = { ...edits, licence: { number: "PPB/1", expiresOn: "2027-06-30", profession: "" as const } };
    expect(memberChange(lucy, typed)).toEqual({ kind: "change", parts: ["roles", "licence"], change: { roles: { roles: ["pharmacist"], licence: { number: "PPB/1", expiresOn: "2027-06-30" } } } });
  });

  it("asks which profession when the roles span two", () => {
    const edits = { ...NO_EDITS, roles: ["records_clerk" as const, "cashier" as const, "nurse" as const, "pharm_tech" as const], licence: { number: "NCK1", expiresOn: "2027-01-31", profession: "" as const } };
    expect(memberChange(joyce, edits)).toEqual({ kind: "problems", licence: { profession: true }, parts: ["roles", "licence"] });
    const chosen = { ...edits, licence: { ...edits.licence, profession: "nurse" as const } };
    expect(memberChange(joyce, chosen)).toMatchObject({ kind: "change", change: { roles: { licence: { profession: "nurse" } } } });
  });

  it("drops the licence when no role needs one, and refuses no role at all", () => {
    expect(memberChange(lucy, { ...NO_EDITS, roles: ["storekeeper"] })).toEqual({ kind: "change", parts: ["roles"], change: { roles: { roles: ["storekeeper"] } } });
    expect(memberChange(lucy, { ...NO_EDITS, roles: [] })).toEqual({ kind: "problems", roles: true, licence: {}, parts: ["roles"] });
  });

  it("sends the private records last", () => {
    expect(memberChange(joyce, { ...NO_EDITS, categories: ["hiv"] })).toEqual({ kind: "change", parts: ["categories"], change: { categories: ["hiv"] } });
  });

  it("leaves alone what was saved, and keeps what was not", () => {
    const edits = { roles: ["pharmacist" as const], licence: { number: "PPB/1", expiresOn: "2027-06-30", profession: "" as const }, categories: ["hiv" as const] };
    const saved: Member = { ...lucy, roles: ["pharmacist"], licence: { ...lucy.licence!, profession: "pharmacy", number: "PPB/1", expiresOn: "2027-06-30", state: "valid" } };
    expect(editsLeft(saved, edits)).toEqual({ roles: null, licence: null, categories: ["hiv"] });
    // The roles refused: the licence typed for them stays.
    expect(editsLeft(lucy, edits)).toEqual(edits);
  });

  it("goes by the roles' one profession, not one a licence was typed in before the roles changed", () => {
    // Lucy's laboratory licence retyped, then her role made pharmacist: the API records it in pharmacy.
    const edits = { roles: ["pharmacist" as const], licence: { number: "PPB/1", expiresOn: "2027-06-30", profession: "laboratory" as const }, categories: null };
    const saved: Member = { ...lucy, roles: ["pharmacist"], licence: { ...lucy.licence!, profession: "pharmacy", number: "PPB/1", expiresOn: "2027-06-30", state: "valid" } };
    expect(editsLeft(saved, edits)).toEqual(NO_EDITS);
    expect(memberChange(saved, { ...edits, roles: null })).toEqual({ kind: "nothing" });
  });
});

describe("the members listed", () => {
  const valid: Member = { ...lucy, id: "m-ok", licence: { ...lucy.licence!, state: "valid", expiresOn: "2028-01-01" } };
  const soon: Member = { ...lucy, id: "m-soon", licence: { ...lucy.licence!, state: "expiring", expiresOn: "2027-01-05" } };
  const none: Member = { ...lucy, id: "m-none", roles: ["nurse"], licence: null };

  it("needing attention are the expired, the expiring, then a clinician with no licence on record", () => {
    expect(needingAttention([valid, none, soon, joyce, lucy]).map(member => member.id)).toEqual(["m-lucy", "m-soon", "m-none"]);
  });

  it("are found by any words of their name or email", () => {
    expect(membersFound([lucy, joyce], "wambui")).toEqual([lucy]);
    expect(membersFound([lucy, joyce], "joyce@")).toEqual([joyce]);
    expect(membersFound([lucy, joyce], "  ")).toEqual([lucy, joyce]);
  });
});

const invitation = (over: Partial<Invitation>): Invitation => ({
  id: "i-1",
  email: "brian@sample.test",
  name: "Brian Kiptoo",
  roles: ["nurse"],
  state: "pending",
  delivery: "sent",
  licence: { profession: "nurse", number: "NCK1", expiresOn: "2027-01-31" },
  expiresAt: "2026-12-29T09:00:00.000Z",
  createdAt: "2026-12-22T09:00:00.000Z",
  ...over,
});

describe("the invitations listed", () => {
  it("are those waiting, and those expired until the address is invited again or works here", () => {
    const waiting = invitation({ id: "i-wait", email: "a@sample.test" });
    const expired = invitation({ id: "i-exp", email: "b@sample.test", state: "expired" });
    const replaced = invitation({ id: "i-old", email: "A@sample.test", state: "expired" });
    const joined = invitation({ id: "i-joined", email: "LUCY@sample.test", state: "expired" });
    const accepted = invitation({ id: "i-acc", email: "c@sample.test", state: "accepted" });
    const withdrawn = invitation({ id: "i-rev", email: "d@sample.test", state: "revoked" });
    expect(invitationsShown([waiting, expired, replaced, joined, accepted, withdrawn], [lucy]).map(one => one.id)).toEqual(["i-wait", "i-exp"]);
  });
});

describe("an invitation typed", () => {
  it("needs a name, an email and a role, and a licence only for a clinical role", () => {
    expect(inviteProblems({ name: " ", email: "nope", roles: [], licence: BLANK_LICENCE })).toEqual({ name: true, email: true, roles: true, licence: {} });
    expect(inviteProblems({ name: "Brian", email: "brian@sample.test", roles: ["nurse"], licence: BLANK_LICENCE })).toEqual({ licence: { number: true, expiresOn: true } });
  });

  it("is sent without a licence for roles that need none", () => {
    expect(inviteBody({ name: " Brian ", email: "brian@sample.test ", roles: ["cashier"], licence: { number: "X", expiresOn: "2027-01-01", profession: "" } })).toEqual({ name: "Brian", email: "brian@sample.test", roles: ["cashier"] });
  });
});

const standIn = (over: Partial<StandIn>): StandIn => ({
  id: "s-1",
  membershipId: "m-daniel",
  name: "Dr Daniel Kamau",
  forRole: "facility_admin",
  startsOn: "2026-12-23",
  endsOn: "2026-12-27",
  state: "upcoming",
  namedBy: "u-rose",
  namedByName: "Rose Nyambura",
  namedAt: "2026-12-22T09:00:00.000Z",
  endedAt: null,
  endedBy: null,
  endedByName: null,
  ...over,
});

describe("stand-ins", () => {
  it("listed are those to come and today's, the soonest first", () => {
    const later = standIn({ id: "s-later", startsOn: "2027-01-02" });
    const now = standIn({ id: "s-now", startsOn: "2026-12-20", state: "current" });
    const over = standIn({ id: "s-over", state: "ended" });
    expect(standInsShown([later, over, now]).map(one => one.id)).toEqual(["s-now", "s-later"]);
  });

  it("typed need someone, a role, a first day from today and a last at most 31 days in", () => {
    expect(standInProblems({ membershipId: "", forRole: "", startsOn: "2026-12-21", endsOn: "" }, "2026-12-22")).toEqual({ who: true, role: true, first: true, last: true });
    const typed = { membershipId: "m-daniel", forRole: "facility_admin" as const, startsOn: "2026-12-22", endsOn: "2027-01-21" };
    expect(standInProblems(typed, "2026-12-22")).toEqual({});
    expect(standInProblems({ ...typed, endsOn: "2027-01-22" }, "2026-12-22")).toEqual({ last: true });
    expect(standInProblems({ ...typed, endsOn: "2026-12-21" }, "2026-12-22")).toEqual({ last: true });
  });

  it("say their days shortly", () => {
    expect(standInDays("2026-12-23", "2026-12-23", "2026-12-22")).toBe("on 23 December");
    expect(standInDays("2026-12-23", "2026-12-27", "2026-12-22")).toBe("23 to 27 December");
    expect(standInDays("2026-12-30", "2027-01-03", "2026-12-22")).toBe("30 December to 3 January 2027");
  });

  it("are chosen from anyone but oneself who does not hold the role", () => {
    const rose: Member = { ...joyce, id: "m-rose", roles: ["facility_admin"] };
    expect(standInChoices([rose, joyce, lucy], "facility_admin", "M-JOYCE")).toEqual([lucy]);
  });
});

describe("a refused staff write", () => {
  it("shows the API's words about the licence, and ours for any other field", () => {
    const licence = new ApiError({ kind: "invalid", issues: [{ path: "licence.expiresOn", message: "That licence has already expired; enter the renewed one" }] }, 422);
    expect(staffRefusalText(licence)).toBe("That licence has already expired; enter the renewed one");
    const other = new ApiError({ kind: "invalid", issues: [{ path: "email", message: "Invalid email address" }] }, 422);
    expect(staffRefusalText(other)).toBe("Some of what was entered is not valid.");
  });
});

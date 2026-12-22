/**
 * The staff here: whom a screen names as a witness to a controlled drug, or as
 * who checked a delivery (gap 46); and the Staff desk (board 21), where the
 * administrator keeps each member's roles, licence and private records,
 * invites people and names stand-ins.
 */
import type { MembershipRole } from "@/lib/facility";
import type { components, paths } from "@/lib/api/schema";

import { ApiError, failureText } from "@/lib/api/refusal";
import { addDays, printedDateThisYear } from "@/lib/dates";
import { en } from "@/strings/en";

export type StaffName = paths["/staff/names"]["get"]["responses"][200]["content"]["application/json"]["staff"][number];
export type Member = paths["/staff/members"]["get"]["responses"][200]["content"]["application/json"]["members"][number];
export type Invitation = paths["/staff/invitations"]["get"]["responses"][200]["content"]["application/json"]["invitations"][number];
export type StandIn = components["schemas"]["StandIn"];
export type LicenceInput = components["schemas"]["LicenceInput"];
export type Profession = NonNullable<LicenceInput["profession"]>;
export type Category = Member["sensitiveCategories"][number];
export type StandInRole = StandIn["forRole"];

/** Whom someone may name: anyone here but themself, whom the API refuses (`witness_is_actor`, `checker_is_receiver`). */
export function othersThan(staff: readonly StaffName[], membershipId: string): StaffName[] {
  return staff.filter(one => one.id.toLowerCase() !== membershipId.toLowerCase());
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The roles the administrator gives, in the board's order: those with a desk
 * today. The auditor, the ward nurse, the billing clerk and the claims
 * officer wait for their screens; one already held is kept as it is.
 */
export const OFFERED_ROLES = [
  "records_clerk",
  "cashier",
  "nurse",
  "doctor",
  "clinical_officer",
  "lab_tech",
  "lab_supervisor",
  "pharmacist",
  "pharm_tech",
  "storekeeper",
  "finance_manager",
  "facility_admin",
] as const satisfies readonly MembershipRole[];

/** The roles someone holds that this desk does not offer: kept, and sent back unchanged. */
export function keptRoles(roles: readonly MembershipRole[]): MembershipRole[] {
  return roles.filter(role => !(OFFERED_ROLES as readonly MembershipRole[]).includes(role));
}

/**
 * The profession whose licence each clinical role needs, and the council
 * that licenses it, as the API has them (`lib/professions.ts` in brixa-api):
 * for the screen to ask for a licence only when one is needed, and which
 * profession only when the roles span two. The API decides, and refuses a
 * licence missing, not needed or in the wrong profession.
 */
export const PROFESSIONS = {
  medical_practitioner: { roles: ["doctor"], council: "KMPDC" },
  clinical_officer: { roles: ["clinical_officer"], council: "COC" },
  nurse: { roles: ["nurse", "ward_nurse"], council: "NCK" },
  laboratory: { roles: ["lab_tech", "lab_supervisor"], council: "KMLTTB" },
  pharmacy: { roles: ["pharmacist", "pharm_tech"], council: "PPB" },
} as const satisfies Record<Profession, { roles: readonly MembershipRole[]; council: string }>;

/** The professions `roles` draw on, in `PROFESSIONS` order: none for roles that need no licence. */
export function professionsOf(roles: readonly MembershipRole[]): Profession[] {
  return (Object.keys(PROFESSIONS) as Profession[]).filter(profession => (PROFESSIONS[profession].roles as readonly MembershipRole[]).some(role => roles.includes(role)));
}

/** A licence as it is typed: its number, its last valid day, and its profession when the roles span two. */
export interface LicenceDraft {
  number: string;
  expiresOn: string;
  /** "" when not asked for, or not chosen yet. */
  profession: Profession | "";
}

export const BLANK_LICENCE: LicenceDraft = { number: "", expiresOn: "", profession: "" };

/** What a licence typed for `roles` must still have, by field: empty when it can be sent. */
export interface LicenceProblems { number?: true; expiresOn?: true; profession?: true }

export function licenceProblems(draft: LicenceDraft, roles: readonly MembershipRole[]): LicenceProblems {
  const problems: LicenceProblems = {};
  if (draft.number.trim() === "")
    problems.number = true;
  if (draft.expiresOn === "")
    problems.expiresOn = true;
  // A profession chosen before the roles changed, and no longer among theirs, is asked for again.
  const professions = professionsOf(roles);
  if (professions.length > 1 && !professions.some(profession => profession === draft.profession))
    problems.profession = true;
  return problems;
}

/** The licence typed, as the API takes it: the profession only where the roles span two, the API working it out otherwise. */
export function licenceInput(draft: LicenceDraft, roles: readonly MembershipRole[]): LicenceInput {
  const spans = professionsOf(roles).length > 1;
  return { number: draft.number.trim(), expiresOn: draft.expiresOn, ...(spans && draft.profession !== "" ? { profession: draft.profession } : {}) };
}

/** The council a licence for `roles` is from, by its letters, when it is one: "KMLTTB". */
export function councilFor(roles: readonly MembershipRole[], profession: Profession | ""): string | null {
  const professions = professionsOf(roles);
  const which = profession !== "" && professions.includes(profession) ? profession : professions.length === 1 ? professions[0] : null;
  return which ? PROFESSIONS[which].council : null;
}

/** Whether the licence on record carries over to `roles`, as the API carries it: while it is in one of their professions. */
export function heldFits(member: Pick<Member, "licence">, roles: readonly MembershipRole[]): boolean {
  return member.licence !== null && professionsOf(roles).includes(member.licence.profession);
}

/** The licence on record as a form shows it. */
export function draftOf(licence: NonNullable<Member["licence"]>): LicenceDraft {
  return { number: licence.number, expiresOn: licence.expiresOn, profession: licence.profession };
}

const sameSet = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every(one => b.includes(one));

/**
 * What the administrator has changed on a member, part by part: null for a
 * part left alone, which follows the record as it is read again.
 */
export interface MemberEdits {
  roles: MembershipRole[] | null;
  licence: LicenceDraft | null;
  categories: Category[] | null;
}

export const NO_EDITS: MemberEdits = { roles: null, licence: null, categories: null };

/** The member as the form shows them: each part as edited, else as recorded. */
export function shownMember(member: Member, edits: MemberEdits): { roles: MembershipRole[]; licence: LicenceDraft; categories: Category[]; licenceAsked: boolean } {
  const roles = edits.roles ?? member.roles;
  const licenceAsked = professionsOf(roles).length > 0;
  const licence = edits.licence ?? (member.licence && heldFits(member, roles) ? draftOf(member.licence) : BLANK_LICENCE);
  return { roles, licence, categories: edits.categories ?? member.sensitiveCategories, licenceAsked };
}

/**
 * What one press sends for a member, in turn: the roles (with the licence
 * typed, when the roles change too, so a nurse made a doctor carries a
 * doctor's licence), else the licence alone; then the private records.
 */
export interface MemberChange {
  roles?: { roles: MembershipRole[]; licence?: LicenceInput };
  licence?: LicenceInput;
  categories?: Category[];
}

export type ChangeOutcome
  = | { kind: "change"; change: MemberChange; parts: ("roles" | "licence" | "categories")[] }
    | { kind: "nothing" }
    | { kind: "problems"; roles?: true; licence: LicenceProblems; parts: ("roles" | "licence" | "categories")[] };

function licenceTyped(member: Member, draft: LicenceDraft | null, roles: readonly MembershipRole[]): boolean {
  if (draft === null)
    return false;
  const held = member.licence;
  // Roles in one profession give the licence theirs, whatever was chosen before they changed: it is not sent.
  const professions = professionsOf(roles);
  const profession = professions.length === 1 ? professions[0] : draft.profession;
  return held === null
    || draft.number.trim().toUpperCase() !== held.number.toUpperCase()
    || draft.expiresOn !== held.expiresOn
    || (profession !== "" && profession !== held.profession);
}

/** What the edits on `member` send, or what must be put right first, or that nothing has changed. */
export function memberChange(member: Member, edits: MemberEdits): ChangeOutcome {
  const shown = shownMember(member, edits);
  const rolesChanged = edits.roles !== null && !sameSet(edits.roles, member.roles);
  const categoriesChanged = edits.categories !== null && !sameSet(edits.categories, member.sensitiveCategories);
  // The licence goes when it was retyped, or when the roles now need one the record does not carry over.
  const typed = shown.licenceAsked && licenceTyped(member, edits.licence, shown.roles);
  const needed = shown.licenceAsked && (typed || !heldFits(member, shown.roles));
  const sendsLicence = needed && (typed || rolesChanged);

  // What changed, named on the button while something is still to put right too.
  const parts: ("roles" | "licence" | "categories")[] = [];
  if (rolesChanged)
    parts.push("roles");
  if (sendsLicence)
    parts.push("licence");
  if (categoriesChanged)
    parts.push("categories");

  if (shown.roles.length === 0)
    return { kind: "problems", roles: true, licence: {}, parts };
  if (sendsLicence) {
    const problems = licenceProblems(shown.licence, shown.roles);
    if (Object.keys(problems).length > 0)
      return { kind: "problems", licence: problems, parts };
  }

  const change: MemberChange = {};
  if (rolesChanged)
    change.roles = { roles: shown.roles, ...(sendsLicence ? { licence: licenceInput(shown.licence, shown.roles) } : {}) };
  else if (sendsLicence)
    change.licence = licenceInput(shown.licence, shown.roles);
  if (categoriesChanged)
    change.categories = edits.categories!;
  return parts.length === 0 ? { kind: "nothing" } : { kind: "change", change, parts };
}

/** The edits still unsaved once the record reads `member`: a part saved, or put back as it was, is left alone again. */
export function editsLeft(member: Member, edits: MemberEdits): MemberEdits {
  const rolesSame = edits.roles !== null && sameSet(edits.roles, member.roles);
  const licenceSame = edits.licence !== null && !licenceTyped(member, edits.licence, edits.roles ?? member.roles);
  return {
    roles: rolesSame ? null : edits.roles,
    // The licence typed goes with roles not saved yet.
    licence: licenceSame && (rolesSame || edits.roles === null) ? null : edits.licence,
    categories: edits.categories !== null && sameSet(edits.categories, member.sensitiveCategories) ? null : edits.categories,
  };
}

/** Each member whose licence needs the administrator: expired first, then expiring, then a clinician with none on record. */
export function needingAttention(members: readonly Member[]): Member[] {
  const rank = (member: Member) => (member.licence === null ? (professionsOf(member.roles).length > 0 ? 2 : null) : member.licence.state === "expired" ? 0 : member.licence.state === "expiring" ? 1 : null);
  return members
    .filter(member => rank(member) !== null)
    .sort((a, b) => rank(a)! - rank(b)! || (a.licence?.expiresOn ?? "").localeCompare(b.licence?.expiresOn ?? ""));
}

/** Everyone whose name or email holds what was typed, in the order given. */
export function membersFound(members: readonly Member[], typed: string): Member[] {
  const words = typed.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return members.filter(member => words.every(word => member.name.toLowerCase().includes(word) || member.email.toLowerCase().includes(word)));
}

/**
 * The invitations the desk lists: every one not answered yet, and each that
 * expired unanswered, until its address is invited again or works here.
 * Those accepted are members; those withdrawn are over.
 */
export function invitationsShown(invitations: readonly Invitation[], members: readonly Pick<Member, "email">[]): Invitation[] {
  return invitations.filter((invitation, at) => {
    if (invitation.state === "pending")
      return true;
    if (invitation.state !== "expired")
      return false;
    // Newest first: one sent since to the same address replaces it.
    const newer = invitations.slice(0, at).some(other => same(other.email, invitation.email));
    return !newer && !members.some(member => same(member.email, invitation.email));
  });
}

/** Whether the invitation's email has not gone, and will not by itself. */
export function notDelivered(invitation: Pick<Invitation, "state" | "delivery">): boolean {
  return invitation.state === "pending" && (invitation.delivery === "failed" || invitation.delivery === "not_sent");
}

/** The stand-ins the desk lists: those to come and those today, the soonest first. Those ended are over. */
export function standInsShown(standIns: readonly StandIn[]): StandIn[] {
  return standIns.filter(standIn => standIn.state !== "ended").sort((a, b) => a.startsOn.localeCompare(b.startsOn) || a.endsOn.localeCompare(b.endsOn));
}

/** The most days one stand-in lasts, as the API allows. */
export const STAND_IN_MOST_DAYS = 31;

/** The days a stand-in lasts, as said: "on 23 December", "23 to 27 December", "30 December to 3 January 2027". */
export function standInDays(startsOn: string, endsOn: string, today: string): string {
  const last = printedDateThisYear(endsOn, today);
  if (startsOn === endsOn)
    return en.staffDesk.oneDay(last);
  const first = startsOn.slice(0, 7) === endsOn.slice(0, 7) ? String(Number(startsOn.slice(8))) : printedDateThisYear(startsOn, today);
  return en.staffDesk.days(first, last);
}

/** Whom the administrator may name to stand in for `role`: anyone here but themself, and not someone who holds it already. */
export function standInChoices(members: readonly Member[], role: StandInRole, membershipId: string): Member[] {
  return members.filter(member => !same(member.id, membershipId) && !member.roles.includes(role));
}

/** A stand-in as it is typed. */
export interface StandInDraft {
  membershipId: string;
  forRole: StandInRole | "";
  startsOn: string;
  endsOn: string;
}

export interface StandInProblems { who?: true; role?: true; first?: true; last?: true }

/** What a stand-in typed must still have: someone, a role, a first day from today, and a last at most 31 days in. */
export function standInProblems(draft: StandInDraft, today: string): StandInProblems {
  const problems: StandInProblems = {};
  if (draft.membershipId === "")
    problems.who = true;
  if (draft.forRole === "")
    problems.role = true;
  if (draft.startsOn === "" || draft.startsOn < today)
    problems.first = true;
  if (draft.endsOn === "" || (draft.startsOn !== "" && (draft.endsOn < draft.startsOn || draft.endsOn > addDays(draft.startsOn, STAND_IN_MOST_DAYS - 1))))
    problems.last = true;
  return problems;
}

/** An invitation sent again, as the form starts it: who, as what, and the licence it carried. */
export interface InviteDraft {
  name: string;
  email: string;
  roles: MembershipRole[];
  licence: LicenceDraft;
}

export const BLANK_INVITE: InviteDraft = { name: "", email: "", roles: [], licence: BLANK_LICENCE };

export function inviteAgain(invitation: Invitation): InviteDraft {
  return {
    name: invitation.name,
    email: invitation.email,
    roles: [...invitation.roles],
    licence: invitation.licence ? { number: invitation.licence.number, expiresOn: invitation.licence.expiresOn, profession: invitation.licence.profession } : BLANK_LICENCE,
  };
}

/** What an invitation typed must still have, by field. */
export interface InviteProblems { name?: true; email?: true; roles?: true; licence: LicenceProblems }

export function inviteProblems(draft: InviteDraft): InviteProblems {
  const problems: InviteProblems = { licence: {} };
  if (draft.name.trim() === "")
    problems.name = true;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email.trim()))
    problems.email = true;
  if (draft.roles.length === 0)
    problems.roles = true;
  if (professionsOf(draft.roles).length > 0)
    problems.licence = licenceProblems(draft.licence, draft.roles);
  return problems;
}

export const hasProblems = (problems: InviteProblems) => Boolean(problems.name || problems.email || problems.roles || Object.keys(problems.licence).length > 0);

/** The invitation as the API takes it: the licence only for a role that needs one. */
export function inviteBody(draft: InviteDraft): paths["/staff/invitations"]["post"]["requestBody"]["content"]["application/json"] {
  return {
    name: draft.name.trim(),
    email: draft.email.trim(),
    roles: draft.roles,
    ...(professionsOf(draft.roles).length > 0 ? { licence: licenceInput(draft.licence, draft.roles) } : {}),
  };
}

/**
 * What a refused staff write says. The API words its licence refusals (a
 * licence missing, not needed, lapsed, in another profession, a number of
 * the wrong shape) as a field not valid, and those are shown as they are;
 * any other field gets our sentence.
 */
export function staffRefusalText(error: unknown): string {
  if (error instanceof ApiError && error.refusal.kind === "invalid") {
    const ours = error.refusal.issues.filter(issue => issue.path.startsWith("licence") || ["number", "expiresOn", "profession", "roles", "email", "name"].includes(issue.path));
    const worded = ours.filter(issue => issue.message !== "" && !issue.message.startsWith("Invalid"));
    if (worded.length > 0)
      return worded.map(issue => issue.message).join(" ");
  }
  return failureText(error);
}

/**
 * The Hospitals page, Brixa support's: the hospitals on Brixa, adding one
 * with its first administrator's invitation, correcting what one is, and
 * resetting the two-step sign-in of someone locked out of it. What is checked here only saves
 * a trip: the API decides, and refuses.
 */
import type { paths } from "@/lib/api/schema";

import { ApiError, failureText } from "@/lib/api/refusal";
import { en } from "@/strings/en";

type HospitalsPath = paths["/superadmin/facilities"];
export type Hospital = HospitalsPath["get"]["responses"][200]["content"]["application/json"]["facilities"][number];
/** A hospital's first administrator, invited and not joined yet. */
export type AwaitedAdmin = NonNullable<Hospital["awaitedAdmin"]>;
type HospitalBody = HospitalsPath["post"]["requestBody"]["content"]["application/json"];
export type CorrectionBody = paths["/superadmin/facilities/{id}"]["patch"]["requestBody"]["content"]["application/json"];
export type ResetBody = paths["/superadmin/two-factor-resets"]["post"]["requestBody"]["content"]["application/json"];

/** Whether this person is Brixa support, by their account's role, not a hospital's. Hiding the page is a convenience: the API checks every call. */
export function isSupport(user: { role?: string | null } | undefined): boolean {
  return user?.role === "superadmin";
}

/** The most each field holds, as the API takes it. */
export const HOSPITAL_NAME_MOST = 200;
export const CODE_MOST = 20;
export const COUNTY_MOST = 100;
export const ADMIN_NAME_MOST = 100;
export const EMAIL_MOST = 254;
export const REASON_MOST = 500;
const REASON_LEAST = 10;
export const PREFIX_MOST = 12;
const NEXT_NUMBER_MOST = 100_000_000;

export const LEVELS = [1, 2, 3, 4, 5, 6] as const;

/** How many digits a patient number is filled up to: OP0001. */
const NUMBER_DIGITS = 4;

/** The form as typed. */
export interface HospitalDraft {
  name: string;
  code: string;
  level: number | null;
  county: string;
  adminName: string;
  adminEmail: string;
  outpatientPrefix: string;
  nextOutpatient: string;
  inpatientPrefix: string;
  nextInpatient: string;
  paperPrefix: string;
}

export const BLANK_HOSPITAL: HospitalDraft = {
  name: "",
  code: "",
  level: null,
  county: "",
  adminName: "",
  adminEmail: "",
  outpatientPrefix: "OP",
  nextOutpatient: "1",
  inpatientPrefix: "IP",
  nextInpatient: "1",
  paperPrefix: "PO",
};

/** What must be put right, by field, in words. */
export type HospitalProblems = Partial<Record<keyof HospitalDraft, string>>;

/** A prefix's letters and digits: how the API matches a typed number against it, so OP and OP- are the same. */
const core = (prefix: string) => prefix.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Whether two prefixes are the same or one begins the other: P with 10012 and P1 with 0012 are both P10012. */
function mixedUp(a: string, b: string): boolean {
  return core(a).startsWith(core(b)) || core(b).startsWith(core(a));
}

/** The first administrator, as either form types them. */
export type AdminDraft = Pick<HospitalDraft, "adminName" | "adminEmail">;
export type AdminProblems = Partial<Record<keyof AdminDraft, string>>;

const emailOk = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

export function adminProblems(draft: AdminDraft): AdminProblems {
  const words = en.hospitals.form.problems;
  const problems: AdminProblems = {};
  if (draft.adminName.trim().length < 2)
    problems.adminName = words.adminName;
  if (!emailOk(draft.adminEmail))
    problems.adminEmail = words.adminEmail;
  return problems;
}

export function adminBody(draft: AdminDraft): HospitalBody["admin"] {
  return { name: draft.adminName.trim(), email: draft.adminEmail.trim() };
}

/** Whether the link sent to them works no more. */
export function linkLapsed(awaited: Pick<AwaitedAdmin, "expiresAt">, now: Date): boolean {
  return Date.parse(awaited.expiresAt) <= now.getTime();
}

const prefixOk = (prefix: string) => /^[A-Z0-9/-]{1,12}$/i.test(prefix.trim());

/** The next number as typed, or null when it is not a whole number the API takes. */
function nextNumber(typed: string): number | null {
  const number = /^\d{1,9}$/.test(typed.trim()) ? Number(typed.trim()) : 0;
  return number >= 1 && number <= NEXT_NUMBER_MOST ? number : null;
}

/** What a hospital is, as either form types it. */
export type DetailsDraft = Pick<HospitalDraft, "name" | "code" | "level" | "county">;
export type DetailsProblems = Partial<Record<keyof DetailsDraft, string>>;

export function detailsProblems(draft: DetailsDraft): DetailsProblems {
  const words = en.hospitals.form.problems;
  const problems: DetailsProblems = {};
  if (draft.name.trim().length < 2)
    problems.name = words.name;
  if (!/^[0-9A-Z-]{1,20}$/i.test(draft.code.trim()))
    problems.code = words.code;
  if (draft.level === null)
    problems.level = words.level;
  if (draft.county.trim().length === 1)
    problems.county = words.county;
  return problems;
}

/** A hospital's details as the form to correct them starts. */
export function detailsOf(hospital: Hospital): DetailsDraft {
  return { name: hospital.name, code: hospital.kmhfrCode, level: hospital.kephLevel, county: hospital.county ?? "" };
}

/**
 * The correction to send, from a draft with no problems: only what differs
 * from the hospital as it was opened, so nothing someone else corrected
 * meanwhile is put back. Null when nothing does.
 */
export function correctionBody(hospital: Hospital, draft: DetailsDraft): CorrectionBody | null {
  const name = draft.name.trim();
  const kmhfrCode = draft.code.trim().toUpperCase();
  const kephLevel = Number(draft.level);
  const county = draft.county.trim() || null;
  const body: CorrectionBody = {
    ...(name === hospital.name ? {} : { name }),
    ...(kmhfrCode === hospital.kmhfrCode ? {} : { kmhfrCode }),
    ...(kephLevel === hospital.kephLevel ? {} : { kephLevel }),
    ...(county === hospital.county ? {} : { county }),
  };
  return Object.keys(body).length === 0 ? null : body;
}

export function hospitalProblems(draft: HospitalDraft): HospitalProblems {
  const words = en.hospitals.form.problems;
  const problems: HospitalProblems = { ...detailsProblems(draft), ...adminProblems(draft) };
  for (const field of ["outpatientPrefix", "inpatientPrefix", "paperPrefix"] as const) {
    if (!prefixOk(draft[field]))
      problems[field] = words.prefix;
  }
  if (!problems.outpatientPrefix && !problems.inpatientPrefix && mixedUp(draft.outpatientPrefix, draft.inpatientPrefix))
    problems.inpatientPrefix = words.inpatientMixed;
  if (!problems.paperPrefix && [draft.outpatientPrefix, draft.inpatientPrefix].some(other => prefixOk(other) && mixedUp(other, draft.paperPrefix)))
    problems.paperPrefix = words.paperMixed;
  for (const field of ["nextOutpatient", "nextInpatient"] as const) {
    if (nextNumber(draft[field]) === null)
      problems[field] = words.nextNumber;
  }
  return problems;
}

/** The first number a patient is given, such as OP0001, while the prefix and the number are ones the API takes. */
export function firstNumber(prefix: string, next: string): string | null {
  const number = nextNumber(next);
  return number !== null && prefixOk(prefix) ? `${prefix.trim().toUpperCase()}${String(number).padStart(NUMBER_DIGITS, "0")}` : null;
}

/** The hospital as the API takes it, from a draft with no problems. */
export function hospitalBody(draft: HospitalDraft): HospitalBody {
  const county = draft.county.trim();
  return {
    name: draft.name.trim(),
    kmhfrCode: draft.code.trim().toUpperCase(),
    kephLevel: Number(draft.level),
    ...(county === "" ? {} : { county }),
    numbering: {
      outpatientPrefix: draft.outpatientPrefix.trim().toUpperCase(),
      nextOutpatientNumber: Number(draft.nextOutpatient),
      inpatientPrefix: draft.inpatientPrefix.trim().toUpperCase(),
      nextInpatientNumber: Number(draft.nextInpatient),
      paperNumberPrefix: draft.paperPrefix.trim().toUpperCase(),
    },
    admin: adminBody(draft),
  };
}

/** Whether the API refused because a hospital with that KMHFR code is on Brixa already: the one 409 that carries no code of its own. */
export function codeTaken(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && error.refusal.kind === "failed";
}

/** How far the API's time, known to about a second, may be off when `since` is compared with what it recorded. */
const TIME_SLACK_MS = 60_000;

/**
 * The hospital an earlier, unanswered press added, when sending it again is
 * refused because its code is taken. The API keeps no key for this write;
 * the code, which no two hospitals share, is what stops it being done twice.
 * It is ours when the name is the one sent, it waits for the administrator
 * sent, and it was added since the first press (`since`, by the API's time);
 * any other was here before, or is a colleague's.
 */
export function addedByFirstPress(hospitals: readonly Hospital[], draft: HospitalDraft, since: Date): Hospital | null {
  const { name, kmhfrCode, admin } = hospitalBody(draft);
  return hospitals.find(one => one.kmhfrCode === kmhfrCode && one.name === name
    && one.awaitedAdmin?.email.toLowerCase() === admin.email.toLowerCase()
    && Date.parse(one.createdAt) >= since.getTime() - TIME_SLACK_MS) ?? null;
}

/** What a refused hospital says. */
export function hospitalRefusal(error: unknown): string {
  if (codeTaken(error))
    return en.hospitals.form.codeTaken;
  if (error instanceof ApiError && error.refusal.kind === "invalid" && error.refusal.issues.some(issue => issue.path === "admin.email" || issue.path === "email"))
    return en.hospitals.form.problems.adminEmail;
  return failureText(error);
}

/** Whose two-step sign-in is reset, and how they were checked, as typed. */
export interface ResetDraft { email: string; reason: string }
export type ResetProblems = Partial<Record<keyof ResetDraft, string>>;

/** The reset as the API takes it: how they were checked, on one line. */
export function resetBody(draft: ResetDraft): ResetBody {
  return { email: draft.email.trim(), reason: draft.reason.trim().replace(/\s+/g, " ") };
}

export function resetProblems(draft: ResetDraft): ResetProblems {
  const words = en.hospitals.reset.problems;
  return {
    ...(emailOk(draft.email) ? {} : { email: words.email }),
    ...(resetBody(draft).reason.length >= REASON_LEAST ? {} : { reason: words.reason }),
  };
}

/** What a refused reset says. */
export function resetRefusal(error: unknown): string {
  return error instanceof ApiError && error.refusal.kind === "not_found" ? en.hospitals.reset.noAccount : failureText(error);
}

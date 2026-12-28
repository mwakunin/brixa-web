/**
 * M-Pesa on the Setup desk (from the Rules board, unsketched): the
 * hospital's paybill and the three secrets Safaricom gives with it, and
 * whether Safaricom has accepted it. The API keeps the secrets encrypted and
 * never answers with them.
 */
import type { paths } from "@/lib/api/schema";

import { en } from "@/strings/en";

type SettingsPath = paths["/mpesa/settings"];
type Answered = SettingsPath["put"]["responses"][200]["content"]["application/json"]["settings"];
export type MpesaBody = SettingsPath["put"]["requestBody"]["content"]["application/json"];
/** The paybill and where it stands with Safaricom, without the addresses Safaricom calls: they hold a secret no screen needs. */
export type MpesaSettings = Omit<Answered, "callbackUrls">;

export const SECRET_MOST = 200;
const SECRET_LEAST = 8;

export type MpesaDraft = Record<keyof MpesaBody, string>;
export type MpesaProblems = Partial<Record<keyof MpesaBody, string>>;
export const BLANK_MPESA: MpesaDraft = { shortcode: "", consumerKey: "", consumerSecret: "", passkey: "" };

/** The settings as answered, the secret addresses left behind before anything keeps them. */
export function settingsKept(answered: Answered): MpesaSettings {
  const { shortcode, urlsRegisteredAt, lastRegistrationError, lastRegistrationAt, callbackTokenRotatedAt, previousToken } = answered;
  return { shortcode, urlsRegisteredAt, lastRegistrationError, lastRegistrationAt, callbackTokenRotatedAt, previousToken };
}

/** The form as the API takes it: spaces pasted around a value are not part of it. */
export function mpesaBody(draft: MpesaDraft): MpesaBody {
  return {
    shortcode: draft.shortcode.replace(/\s/g, ""),
    consumerKey: draft.consumerKey.trim(),
    consumerSecret: draft.consumerSecret.trim(),
    passkey: draft.passkey.trim(),
  };
}

export function mpesaProblems(draft: MpesaDraft): MpesaProblems {
  const words = en.setup.mpesa.problems;
  const body = mpesaBody(draft);
  const problems: MpesaProblems = {};
  if (!/^\d{5,7}$/.test(body.shortcode))
    problems.shortcode = words.paybill;
  for (const secret of ["consumerKey", "consumerSecret", "passkey"] as const) {
    if (body[secret].length < SECRET_LEAST || body[secret].length > SECRET_MOST)
      problems[secret] = words.secret;
  }
  return problems;
}

/** Where the paybill stands with Safaricom. */
export type Standing = "connected" | "waiting" | "refused";

/**
 * Whether Safaricom has the paybill. The API keeps the last try's error until
 * the next, so one no newer than `lastTry`, the last try there had been when
 * Safaricom was asked again, is still that old one: the new answer is awaited.
 */
export function standingOf(settings: MpesaSettings, askedAfter: { lastTry: string | null } | null): Standing {
  if (settings.urlsRegisteredAt !== null)
    return "connected";
  if (settings.lastRegistrationError === null || (askedAfter !== null && settings.lastRegistrationAt === askedAfter.lastTry))
    return "waiting";
  return "refused";
}

/** Whether Safaricom refused the consumer key or secret themselves, before it was asked about the paybill. */
export function keysRefused(error: string): boolean {
  return /token request failed \(40[01]\)/.test(error);
}

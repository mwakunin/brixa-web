import { describe, expect, it } from "vitest";

import { en } from "@/strings/en";

import { BLANK_MPESA, keysRefused, mpesaBody, type MpesaDraft, mpesaProblems, type MpesaSettings, settingsKept, standingOf } from "./mpesa-setup";

const words = en.setup.mpesa.problems;
const draft: MpesaDraft = { shortcode: "600 100", consumerKey: " made-up-key ", consumerSecret: "made-up-secret\n", passkey: "made-up-passkey" };
const settings: MpesaSettings = { shortcode: "600100", urlsRegisteredAt: null, lastRegistrationError: null, lastRegistrationAt: null, callbackTokenRotatedAt: null, previousToken: null };
const TRIED = "2026-12-28T09:00:00.000Z";

describe("connecting M-Pesa", () => {
  it("asks for all four", () => {
    expect(mpesaProblems(BLANK_MPESA)).toEqual({ shortcode: words.paybill, consumerKey: words.secret, consumerSecret: words.secret, passkey: words.secret });
    expect(mpesaProblems(draft)).toEqual({});
  });

  it("refuses a paybill or a secret the API would", () => {
    for (const shortcode of ["1234", "12345678", "60010A"])
      expect(mpesaProblems({ ...draft, shortcode })).toEqual({ shortcode: words.paybill });
    expect(mpesaProblems({ ...draft, passkey: "   short   " })).toEqual({ passkey: words.secret });
  });

  it("leaves out spaces pasted with a value", () => {
    expect(mpesaBody(draft)).toEqual({ shortcode: "600100", consumerKey: "made-up-key", consumerSecret: "made-up-secret", passkey: "made-up-passkey" });
  });

  it("keeps nothing of the addresses Safaricom calls, which hold a secret", () => {
    const url = "https://api.example.test/webhooks/mpesa/made-up-token/confirmation";
    expect(settingsKept({ ...settings, callbackUrls: { confirmation: url, validation: url, stk: url } })).toEqual(settings);
  });
});

describe("where the paybill stands with Safaricom", () => {
  const refused = { ...settings, lastRegistrationError: "DarajaError | Invalid ShortCode", lastRegistrationAt: TRIED };

  it("is awaited until there is an answer, then refused or connected", () => {
    expect(standingOf(settings, null)).toBe("waiting");
    expect(standingOf(refused, null)).toBe("refused");
    expect(standingOf({ ...refused, urlsRegisteredAt: "2026-12-28T09:05:00.000Z" }, null)).toBe("connected");
  });

  it("is awaited again once asked again, until a newer try is refused too", () => {
    expect(standingOf(refused, { lastTry: TRIED })).toBe("waiting");
    expect(standingOf({ ...refused, lastRegistrationAt: "2026-12-28T09:10:00.000Z" }, { lastTry: TRIED })).toBe("refused");
    expect(standingOf(refused, { lastTry: null })).toBe("refused");
  });

  it("knows the key or secret refused from the paybill refused", () => {
    expect(keysRefused("DarajaError | Daraja token request failed (400)")).toBe(true);
    expect(keysRefused("DarajaError | Daraja token request failed (503)")).toBe(false);
    expect(keysRefused("DarajaError | Invalid ShortCode")).toBe(false);
  });
});

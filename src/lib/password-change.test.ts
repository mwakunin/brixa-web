import { describe, expect, it } from "vitest";

import { en } from "@/strings/en";

import { changeFailure } from "./password-change";

describe("what a failed password change says", () => {
  it("asks for the current password again when it is refused, and after a lost answer says the change may have been made", () => {
    const wrong = { status: 400, code: "INVALID_PASSWORD", message: "Invalid password" };
    expect(changeFailure(wrong)).toEqual({ kind: "current", text: en.changePassword.wrongCurrent });
    expect(changeFailure(wrong, { answerLost: true })).toEqual({ kind: "current", text: en.changePassword.currentAfterLost });
  });

  it("explains a new password the API refused as too short, or either of the two as too long", () => {
    expect(changeFailure({ status: 400, code: "PASSWORD_TOO_SHORT", message: "Password too short" })).toEqual({ kind: "new", text: en.newPassword.rules });
    expect(changeFailure({ status: 400, code: "PASSWORD_TOO_LONG", message: "Password too long" })).toEqual({ kind: "new", text: en.changePassword.tooLong });
  });

  it("says it may have changed when no answer came, or the server failed after it may have saved", () => {
    expect(changeFailure(null)).toEqual({ kind: "lost", text: en.changePassword.lost });
    expect(changeFailure({ status: 500, message: "Internal Server Error" })).toEqual({ kind: "lost", text: en.changePassword.lost });
  });

  it("takes signed out after a lost answer to mean the change was made, which ends the session it was asked from", () => {
    expect(changeFailure({ status: 401 }, { answerLost: true })).toEqual({ kind: "signed-out", text: en.changePassword.mayHaveChanged });
  });

  it("says plainly that they are signed out when no answer was lost, a session without a code included", () => {
    expect(changeFailure({ status: 401 })).toEqual({ kind: "signed-out", text: en.errors.signedOut });
    expect(changeFailure({ status: 401, code: "TWO_FACTOR_CODE_REQUIRED" })).toEqual({ kind: "signed-out", text: en.errors.signedOut });
  });

  it("shows the rate limiter's own message, and never Better Auth's English", () => {
    expect(changeFailure({ status: 429, message: "Too many requests. Please slow down and try again shortly." })).toEqual({ kind: "wait", text: "Too many requests. Please slow down and try again shortly." });
    expect(changeFailure({ status: 429 })).toEqual({ kind: "wait", text: en.signIn.tooMany });
    expect(changeFailure({ status: 403, message: "Invalid origin" })).toEqual({ kind: "wait", text: en.passwordReset.failed });
  });
});

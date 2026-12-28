import type { SignInFailure } from "@/lib/sign-in";

import { answerMayBeLost } from "@/lib/password-reset";
import { en } from "@/strings/en";

/**
 * What a failed password change says, and what the form does about it:
 *
 * - `current`: the password they have now was refused, so it is asked for again;
 * - `new`: the new one is refused, or one of the two for its length, which the API does not say;
 * - `lost`: no answer came, so it may have been changed. What was sent is held, to send again;
 * - `signed-out`: their session is over, and so is the form;
 * - `wait`: nothing to put right here, only to try again.
 *
 * Better Auth answers with its own codes and English that was not written for
 * staff, so each case is named here, as for a reset (`password-reset.ts`).
 */
export interface ChangeFailure {
  kind: "current" | "new" | "lost" | "signed-out" | "wait";
  text: string;
}

/**
 * `answerLost` says an earlier try never got its answer. The API changes the
 * password and ends every session together, or does neither, so signed out
 * after that means the change was most likely made. A current password
 * refused then may be the change having been made too, its new session kept
 * and its words lost: both are said, since neither can be told from here.
 */
export function changeFailure(failure: SignInFailure | null, { answerLost = false }: { answerLost?: boolean } = {}): ChangeFailure {
  if (failure === null || answerMayBeLost(failure))
    return { kind: "lost", text: en.changePassword.lost };
  if (failure.code === "INVALID_PASSWORD")
    return { kind: "current", text: answerLost ? en.changePassword.currentAfterLost : en.changePassword.wrongCurrent };
  if (failure.code === "PASSWORD_TOO_SHORT")
    return { kind: "new", text: en.newPassword.rules };
  if (failure.code === "PASSWORD_TOO_LONG")
    return { kind: "new", text: en.changePassword.tooLong };
  if (failure.status === 401)
    return { kind: "signed-out", text: answerLost ? en.changePassword.mayHaveChanged : en.errors.signedOut };
  if (failure.status === 429)
    return { kind: "wait", text: failure.message || en.signIn.tooMany };
  return { kind: "wait", text: en.passwordReset.failed };
}

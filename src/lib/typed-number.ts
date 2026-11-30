/**
 * Whether a comma in a number as typed may be a thousand's: one before
 * exactly three digits ("1,000", "0,125"), or thousands in groups
 * ("1,250,000"). Elsewhere a comma is a decimal's ("2,5"), as a point is.
 *
 * The cashier's desk reads "1,000" as a thousand, so a clinical desk that
 * read it as 1 would prescribe or record a number a thousand times too
 * small, which is still a valid one: nothing after it would notice. Such a
 * number is asked for again, never guessed at.
 */
export function mayBeThousands(typed: string): boolean {
  return /^-?(?:\d+,\d{3}|\d{1,3}(?:,\d{3})+(?:\.\d+)?)$/.test(typed.trim());
}

/** How many digits a number is sure to keep as typed: more may be rounded, or a tiny number become 0. */
const DIGITS_KEPT = 15;

/** Whether a number has more digits than are kept as typed: it would be sent as another, and a valid one. */
export function tooManyDigits(typed: string): boolean {
  return typed.replace(/\D/g, "").length > DIGITS_KEPT;
}

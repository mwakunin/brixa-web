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

/**
 * A number as it would be typed: in full, never as an exponent ("1e-7" is
 * "0.0000001"), so a value sent before can be typed again from it. One with
 * more digits than are kept is still asked for again when sent.
 */
export function asTyped(value: number): string {
  const text = String(value);
  const exponent = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (!exponent)
    return text;
  const [, sign, lead, rest = "", power] = exponent;
  const digits = lead + rest;
  const point = 1 + Number(power);
  if (point <= 0)
    return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length)
    return `${sign}${digits}${"0".repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

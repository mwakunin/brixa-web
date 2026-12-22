/**
 * The staff here, by name: whom a screen names as a witness to a controlled
 * drug, or as who checked a delivery (gap 46).
 */
import type { paths } from "@/lib/api/schema";

export type StaffName = paths["/staff/names"]["get"]["responses"][200]["content"]["application/json"]["staff"][number];

/** Whom someone may name: anyone here but themself, whom the API refuses (`witness_is_actor`, `checker_is_receiver`). */
export function othersThan(staff: readonly StaffName[], membershipId: string): StaffName[] {
  return staff.filter(one => one.id.toLowerCase() !== membershipId.toLowerCase());
}

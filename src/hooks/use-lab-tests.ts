import type { QueryClient } from "@tanstack/react-query";

import type { LabTest } from "@/lib/lab-tests";

import { putAnswer } from "@/lib/api/repeat-safe";

import { labTestsKey } from "./use-desk";

/**
 * Puts a test as answered into the list read, in its place. An answer given
 * again from the first time its key was sent may be older than a read made
 * since: it is not kept, and the list is read again either way.
 */
export async function keepTest(queryClient: QueryClient, key: string, { data, replayed }: { data: LabTest; replayed: boolean }): Promise<LabTest> {
  if (!replayed)
    await putAnswer<LabTest[]>(queryClient, key, labTestsKey, list => list?.map(one => (one.id === data.id ? data : one)));
  return data;
}

import type { QueryClient } from "@tanstack/react-query";

import type { LabTest } from "@/lib/lab-tests";

import { api } from "@/lib/api/client";
import { ApiError, EmptyAnswer, unwrap } from "@/lib/api/refusal";
import { putAnswer, readAfresh } from "@/lib/api/repeat-safe";

import { labTestsKey } from "./use-desk";

/**
 * Puts a test as answered into the list read, in its place. An answer given
 * again from the first time its key was sent may be older than a read made
 * since: the list is read afresh instead, before the write is said to be
 * done, as a result opened from the old list would take a limit typed back
 * for unchanged. A read refused leaves the write's outcome awaited, as one
 * with no answer does: Try again sends the same key and reads again. Gives
 * the test as it now stands in the list, for what is then said of it.
 */
export async function keepTest(queryClient: QueryClient, key: string, { data, replayed }: { data: LabTest; replayed: boolean }, signal: AbortSignal): Promise<LabTest> {
  if (replayed) {
    const list = await readAfresh<LabTest[]>(queryClient, key, labTestsKey, async () => (await unwrap(api.GET("/lab-tests", { signal }))).tests).catch((error: unknown) => {
      throw error instanceof ApiError ? new EmptyAnswer(error.status ?? 200) : error;
    });
    return list?.find(one => one.id === data.id) ?? data;
  }
  await putAnswer<LabTest[]>(queryClient, key, labTestsKey, list => list?.map(one => (one.id === data.id ? data : one)));
  return data;
}

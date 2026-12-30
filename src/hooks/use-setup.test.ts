import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";
import { EmptyAnswer } from "@/lib/api/refusal";
import { toSend } from "@/lib/api/repeat-safe";
import { chooseFacility } from "@/lib/facility";

import { myFacilitiesKey } from "./use-my-facilities";
import { facilityKey, keepFacility } from "./use-setup";

describe("the hospital's details, once a save of them is answered", () => {
  /** What the API answers `GET /facility` with. */
  const answers = (data: unknown, status = 200) =>
    vi.spyOn(api, "GET").mockResolvedValue({ [status === 200 ? "data" : "error"]: data, response: new Response(null, { status }) } as never);

  /** The screens as they are: the letterhead's save has had no answer, and the logo saved since is shown. */
  function shown() {
    const queryClient = new QueryClient();
    queryClient.setQueryData(facilityKey, { id: "f-main", logoId: "new-logo", letterheadId: null });
    queryClient.setQueryData(myFacilitiesKey, [{ id: "f-main", logoId: null }, { id: "f-west", logoId: "west-logo" }]);
    return queryClient;
  }

  beforeEach(() => chooseFacility("f-main"));
  afterEach(() => {
    chooseFacility(null);
    vi.restoreAllMocks();
  });

  it("are shown as they now stand, the header's logo with them, and no other hospital's", async () => {
    const { key } = toSend(null, {}, "f-main");
    const now = { id: "f-main", logoId: "new-logo", letterheadId: "new-letterhead" };
    answers(now);
    const queryClient = shown();

    await keepFacility(queryClient, key, new AbortController().signal);

    expect(queryClient.getQueryData(facilityKey)).toEqual(now);
    expect(queryClient.getQueryData(myFacilitiesKey)).toEqual([{ id: "f-main", logoId: "new-logo" }, { id: "f-west", logoId: "west-logo" }]);
  });

  it("leave the save awaited when they cannot be read, so Try again reads them again", async () => {
    const { key } = toSend(null, {}, "f-main");
    answers({ message: "Too many requests" }, 429);

    await expect(keepFacility(shown(), key, new AbortController().signal)).rejects.toBeInstanceOf(EmptyAnswer);
  });
});

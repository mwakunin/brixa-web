import { onlineManager, QueryClient } from "@tanstack/react-query";

import { afterEach, describe, expect, it } from "vitest";

import { chooseFacility } from "@/lib/facility";

import { ApiError, EmptyAnswer, refusalOf } from "./refusal";
import { ActionStore, inTurn, noAnswer, putAnswer, readAfresh, sentIn, settle, toSend, waitingIn } from "./repeat-safe";

const visit: { patientId: string; kind: "opd" | "emergency" } = { patientId: "p-1", kind: "opd" };

describe("one key for one action", () => {
  it("is made at the first press, in the shape the API takes", () => {
    const action = toSend(null, visit, null);

    expect(action.body).toEqual(visit);
    expect(action.key).toMatch(/^[\w.:-]{8,200}$/);
  });

  it("is a new one for each new action", () => {
    expect(toSend(null, visit, null).key).not.toBe(toSend(null, visit, null).key);
  });

  it("is sent again, with what was first sent, by every press until an answer comes", () => {
    const first = toSend(null, visit, null);
    const sent = settle(first, { ok: false, error: new TypeError("Failed to fetch") });

    const again = toSend(waitingIn(sent), { ...visit, kind: "emergency" }, null);

    expect(again).toBe(first);
  });

  it("is over once an answer comes, done or refused, so the next press makes a new key", () => {
    const first = toSend(null, visit, null);
    const done = settle(first, { ok: true, result: { id: "e-1" } });
    const refused = settle(first, { ok: false, error: new ApiError(refusalOf(409, { message: "This patient already has an open visit of that kind", code: "already_open" })) });

    expect(done).toEqual({ kind: "done", result: { id: "e-1" } });
    expect(refused.kind).toBe("refused");
    expect(waitingIn(done)).toBeNull();
    expect(waitingIn(refused)).toBeNull();
    expect(toSend(waitingIn(refused), visit, null).key).not.toBe(first.key);
  });

  it("keeps what a refused action sent, for its form to be shown again, though it no longer waits", () => {
    const first = toSend(null, visit, null);
    const refused = settle(first, { ok: false, error: new ApiError(refusalOf(409, { message: "Refused", code: "refused" })) });

    expect(waitingIn(refused)).toBeNull();
    expect(sentIn(refused)).toBe(first);
    expect(sentIn(settle(first, { ok: true, result: {} }))).toBeNull();
  });

  it("stays waiting while it is being sent", () => {
    const first = toSend(null, visit, null);

    expect(waitingIn({ kind: "sending", action: first })).toBe(first);
  });
});

describe("no answer", () => {
  it("is a request that did not get through, or whose answer did not come in time", () => {
    expect(noAnswer(new TypeError("Failed to fetch"))).toBe(true);
    expect(noAnswer(new DOMException("The operation timed out.", "TimeoutError"))).toBe(true);
    expect(noAnswer(new DOMException("The operation was aborted.", "AbortError"))).toBe(true);
  });

  it("is a gateway's failure in front of the API, which cannot say whether the write was done", () => {
    for (const status of [502, 503, 504])
      expect(noAnswer(new ApiError(refusalOf(status, "<html>Bad gateway</html>"), status)), String(status)).toBe(true);
  });

  it("is a success whose body could not be read, or came empty: the write went through, what it returned is unknown", () => {
    expect(noAnswer(new SyntaxError("Unexpected end of JSON input"))).toBe(true);
    expect(noAnswer(new EmptyAnswer(201))).toBe(true);
  });

  it("is not an answer the API gave, even our own failure", () => {
    expect(noAnswer(new ApiError(refusalOf(500, { message: "Internal Server Error", requestId: "req-1" }), 500))).toBe(false);
    expect(noAnswer(new ApiError(refusalOf(409, { message: "Refused", code: "refused" })))).toBe(false);
    expect(noAnswer(new Error("something else"))).toBe(false);
  });
});

describe("the actions a tab keeps", () => {
  const sent = toSend(null, visit, null);
  const notCollectable = new ApiError({ kind: "refused", code: "not_collectable", message: "Each test must be a lab test on this order", fields: {} }, 409);

  it("keep one waiting for its answer after its screen is left, with its key, for Try again", () => {
    const store = new ActionStore();
    const leave = store.watch("start:p-1", () => {});
    store.set("start:p-1", settle(sent, { ok: false, error: new TypeError("Failed to fetch") }));

    leave();

    expect(waitingIn(store.get("start:p-1"))).toBe(sent);
  });

  it("forget one that has ended once its screen is left, so its Done goes with the patient", () => {
    const store = new ActionStore();
    const leave = store.watch("start:p-1", () => {});
    store.set("start:p-1", { kind: "done", result: { id: "e-1" } });

    leave();

    expect(store.get("start:p-1")).toEqual({ kind: "ready" });
  });

  it("forget one that has ended once its screen is left, though a list still watches it, so a screen shown again starts afresh", () => {
    const store = new ActionStore();
    const stopListing = store.watch("add-item", () => {}, { shows: false });
    const leave = store.watch("add-item", () => {});
    store.set("add-item", { kind: "done", result: { id: "i-1" } });

    leave();

    expect(store.get("add-item")).toEqual({ kind: "ready" });
    stopListing();
  });

  it("keep an answer that comes after the screen was left until a screen has shown it, then forget it", () => {
    const store = new ActionStore();
    store.set("tests:p-1", { kind: "sending", action: sent });
    store.set("tests:p-1", { kind: "done", result: { id: "o-1" } });

    expect(store.get("tests:p-1").kind).toBe("done");

    const leave = store.watch("tests:p-1", () => {});
    leave();

    expect(store.get("tests:p-1").kind).toBe("ready");
  });

  it("keep an answer that comes while only a list watches it, after the list stops, until a screen has shown it", () => {
    const store = new ActionStore();
    store.set("collect:o-1", { kind: "sending", action: sent });
    const stopListing = store.watch("collect:o-1", () => {}, { shows: false });
    store.set("collect:o-1", settle(sent, { ok: false, error: notCollectable }));

    stopListing();

    expect([store.get("collect:o-1").kind, store.unseen("collect:o-1")]).toEqual(["refused", true]);

    const leave = store.watch("collect:o-1", () => {});
    expect(store.unseen("collect:o-1")).toBe(false);
    leave();

    expect(store.get("collect:o-1").kind).toBe("ready");
  });

  it("keep an answer a list watches again, as the work it lists changes, until a screen has shown it", () => {
    const store = new ActionStore();
    const stopListing = store.watch("collect:o-1", () => {}, { shows: false });
    store.set("collect:o-1", settle(sent, { ok: false, error: notCollectable }));

    stopListing();
    const stopListingAgain = store.watch("collect:o-1", () => {}, { shows: false });
    expect(store.unseen("collect:o-1")).toBe(true);
    stopListingAgain();

    expect(store.get("collect:o-1").kind).toBe("refused");
  });

  it("keep a refusal a screen showing it kept quiet, for the next screen, until one says it", () => {
    const store = new ActionStore();
    const quiet = { tellsRefusal: false };
    const leaveResults = store.watch("release:s-1", () => {}, quiet);
    store.set("release:s-1", settle(sent, { ok: false, error: notCollectable }));
    expect(store.unseen("release:s-1")).toBe(true);
    leaveResults();

    expect(store.get("release:s-1").kind).toBe("refused");
    const leaveRelease = store.watch("release:s-1", () => {}, quiet);
    expect(store.unseen("release:s-1")).toBe(true);
    store.said("release:s-1", store.get("release:s-1"));
    expect(store.unseen("release:s-1")).toBe(false);
    leaveRelease();

    expect(store.get("release:s-1").kind).toBe("ready");
  });

  it("count as seen what such a screen shows that is not a refusal, and a refusal any other screen shows", () => {
    const store = new ActionStore();
    const quiet = { tellsRefusal: false };
    const leave = store.watch("release:s-1", () => {}, quiet);
    store.set("release:s-1", settle(sent, { ok: true, result: null }));
    expect(store.unseen("release:s-1")).toBe(false);
    store.set("release:s-1", settle(sent, { ok: false, error: notCollectable }));
    const leaveOther = store.watch("release:s-1", () => {});
    expect(store.unseen("release:s-1")).toBe(false);
    leaveOther();
    leave();

    expect(store.get("release:s-1").kind).toBe("ready");
  });

  it("not count as said a refusal the action has moved on from", () => {
    const store = new ActionStore();
    store.set("release:s-1", settle(sent, { ok: false, error: notCollectable }));
    const earlier = store.get("release:s-1");
    store.set("release:s-1", settle(sent, { ok: false, error: notCollectable }));

    store.said("release:s-1", earlier);

    expect(store.unseen("release:s-1")).toBe(true);
  });

  it("tell whether an answer kept was shown: one that came while a screen watched was, one that came after it was left is not, until a screen watches it", () => {
    const store = new ActionStore();
    const leave = store.watch("collect:o-1", () => {});
    store.set("collect:o-1", { kind: "sending", action: sent });
    expect(store.unseen("collect:o-1")).toBe(false);
    leave();
    store.set("collect:o-1", settle(sent, { ok: false, error: notCollectable }));
    expect(store.unseen("collect:o-1")).toBe(true);
    store.watch("collect:o-1", () => {});
    expect(store.unseen("collect:o-1")).toBe(false);
    expect(store.unseen("collect:o-2")).toBe(false);
  });

  it("tell those already watching once a refusal is seen, by a screen opened on it or one that says it, and not again", () => {
    const store = new ActionStore();
    const told: string[] = [];
    store.watch("release:s-1", () => told.push("list"), { shows: false });
    store.set("release:s-1", settle(sent, { ok: false, error: notCollectable }));
    store.set("release:s-2", settle(sent, { ok: false, error: notCollectable }));
    store.watch("release:s-2", () => told.push("s-2 list"), { shows: false });
    told.length = 0;

    store.watch("release:s-1", () => told.push("screen"));
    store.watch("release:s-1", () => told.push("another screen"));
    expect(told).toEqual(["list"]);

    told.length = 0;
    const quiet = store.watch("release:s-2", () => told.push("quiet screen"), { tellsRefusal: false });
    expect(told).toEqual([]);
    store.said("release:s-2", store.get("release:s-2"));
    store.said("release:s-2", store.get("release:s-2"));
    expect(told).toEqual(["s-2 list", "quiet screen"]);
    quiet();
  });

  it("tell each screen watching an action of its changes, and only that action's", () => {
    const store = new ActionStore();
    const seen: string[] = [];
    store.watch("start:p-1", () => seen.push("p-1"));
    store.watch("start:p-2", () => seen.push("p-2"));

    store.set("start:p-1", { kind: "sending", action: sent });

    expect(seen).toEqual(["p-1"]);
  });
});

describe("writes to one record, in turn", () => {
  function later<T>() {
    let end!: (value: T) => void;
    let fail!: (error: unknown) => void;
    const promise = new Promise<T>((resolve, reject) => {
      end = resolve;
      fail = reject;
    });
    return { promise, end, fail };
  }

  it("start one after another, whichever screen started them, each given what the one before it saved", async () => {
    const runs = new Map<string, Promise<string | null>>();
    const first = later<string | null>();
    const seen: (string | null | undefined)[] = [];

    void inTurn(runs, "note:n-1", async () => first.promise);
    const second = inTurn(runs, "note:n-1", async (earlier) => {
      seen.push(earlier);
      return "D";
    });
    await Promise.resolve();

    expect(seen).toEqual([]);

    first.end("C");

    await expect(second).resolves.toBe("D");
    expect(seen).toEqual(["C"]);
  });

  it("are not held up by one that failed, which hands on nothing", async () => {
    const runs = new Map<string, Promise<string | null>>();
    const first = later<string | null>();
    void inTurn(runs, "note:n-1", async () => first.promise).catch(() => {});
    const second = inTurn(runs, "note:n-1", async earlier => `after ${String(earlier)}`);

    first.fail(new TypeError("Failed to fetch"));

    await expect(second).resolves.toBe("after undefined");
  });

  it("do not wait for writes to another record", async () => {
    const runs = new Map<string, Promise<string | null>>();
    void inTurn(runs, "note:n-1", async () => later<string | null>().promise);

    await expect(inTurn(runs, "note:n-2", async () => "other")).resolves.toBe("other");
  });

  it("are forgotten once the last has ended", async () => {
    const runs = new Map<string, Promise<string | null>>();
    await inTurn(runs, "note:n-1", async () => "C");
    await Promise.resolve();

    expect(runs.size).toBe(0);
  });
});

describe("an answer put into what the screens have read", () => {
  /** A query client holding reads by key, which records the reads it stops. */
  function cached() {
    const reads = new Map<string, unknown>([["p-1", { name: "read" }]]);
    const stopped: string[] = [];
    const queryClient = {
      cancelQueries: async ({ queryKey }: { queryKey: string[] }) => void stopped.push(queryKey[0]),
      setQueryData: (queryKey: string[], update: (known: unknown) => unknown) => void reads.set(queryKey[0], update(reads.get(queryKey[0]))),
    } as unknown as QueryClient;
    return { reads, stopped, queryClient };
  }

  afterEach(() => chooseFacility(null));

  it("goes in at once, a read of it begun before stopped first, while the tab is at the facility its action was made at", async () => {
    chooseFacility("f-main");
    const { key } = toSend(null, visit, "f-main");
    const { reads, stopped, queryClient } = cached();

    await putAnswer(queryClient, key, ["p-1"], () => ({ name: "answered" }));

    expect([reads.get("p-1"), stopped]).toEqual([{ name: "answered" }, ["p-1"]]);
  });

  it("goes nowhere once the tab has moved to another facility, and stops none of its reads there", async () => {
    chooseFacility("f-main");
    const { key } = toSend(null, visit, "f-main");
    const { reads, stopped, queryClient } = cached();
    chooseFacility("f-west");

    await putAnswer(queryClient, key, ["p-1"], () => ({ name: "answered" }));

    expect([reads.get("p-1"), stopped]).toEqual([{ name: "read" }, []]);
  });

  it("goes nowhere when the tab moves while the read before it is being stopped", async () => {
    chooseFacility("f-main");
    const { key } = toSend(null, visit, "f-main");
    const { reads, queryClient } = cached();
    queryClient.cancelQueries = async () => chooseFacility("f-west");

    await putAnswer(queryClient, key, ["p-1"], () => ({ name: "answered" }));

    expect(reads.get("p-1")).toEqual({ name: "read" });
  });
});

describe("a record read afresh after an answer given again", () => {
  afterEach(() => chooseFacility(null));

  it("is a read of its own: one begun before is stopped, not joined, so what it held never comes back as the answer", async () => {
    chooseFacility("f-main");
    const { key } = toSend(null, visit, "f-main");
    const queryClient = new QueryClient();
    let giveOlder: (read: string) => void = () => {};
    const older = queryClient.fetchQuery({ queryKey: ["p-1"], queryFn: () => new Promise<string>(resolve => (giveOlder = resolve)) });
    older.catch(() => undefined);

    const fresh = readAfresh(queryClient, key, ["p-1"], async () => "read since");
    giveOlder("read before");

    expect([await fresh, queryClient.getQueryData(["p-1"])]).toEqual(["read since", "read since"]);
  });

  it("is sent even while the browser says it is offline, so the write's deadline ends it rather than the connection's return", async () => {
    chooseFacility("f-main");
    const { key } = toSend(null, visit, "f-main");
    onlineManager.setOnline(false);
    try {
      const fresh = readAfresh(new QueryClient(), key, ["p-1"], async () => {
        throw new DOMException("The deadline passed", "AbortError");
      });
      const paused = new Promise(resolve => setTimeout(resolve, 200, "paused"));

      expect(await Promise.race([fresh.catch((error: Error) => error.name), paused])).toBe("AbortError");
    }
    finally {
      onlineManager.setOnline(true);
    }
  });

  it("is not made once the tab has moved to another facility, nor when it moves while the read before is stopped", async () => {
    chooseFacility("f-main");
    const { key } = toSend(null, visit, "f-main");
    const reads: string[] = [];
    const queryClient = new QueryClient();
    queryClient.cancelQueries = async () => chooseFacility("f-west");
    const read = async () => {
      reads.push("read");
      return "read";
    };

    const moving = await readAfresh(queryClient, key, ["p-1"], read);
    const moved = await readAfresh(queryClient, key, ["p-1"], read);

    expect([moving, moved, reads]).toEqual([null, null, []]);
  });
});

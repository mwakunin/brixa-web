import { describe, expect, it } from "vitest";

import { keptChanges } from "./kept-changes";

interface Record { notes: string[]; orders: string[] }
const add = (part: keyof Record, what: string) => (known: Record): Record => (known[part].includes(what) ? known : { ...known, [part]: [...known[part], what] });

/** A read whose answer comes when it is told to. */
function answer() {
  let come!: (read: Record) => void;
  let fail!: (error: Error) => void;
  const awaited = new Promise<Record>((resolve, reject) => {
    come = resolve;
    fail = reject;
  });
  return { send: () => awaited, come, fail };
}

describe("what writes changed while a read was under way", () => {
  it("is kept in what the read says, though it was read before them, in the order they were made", async () => {
    const kept = keptChanges<Record>();
    const { send, come } = answer();
    const read = kept.read("v", send);
    kept.changed("v", add("orders", "placed"));
    kept.changed("v", known => ({ ...known, orders: known.orders.map(order => `${order}, recorded`) }));
    kept.changed("v", add("notes", "draft"));
    come({ notes: [], orders: [] });
    expect(await read).toEqual({ notes: ["draft"], orders: ["placed, recorded"] });
  });

  it("is kept once, when the read was made after them", async () => {
    const kept = keptChanges<Record>();
    const { send, come } = answer();
    const read = kept.read("v", send);
    kept.changed("v", add("orders", "placed"));
    come({ notes: [], orders: ["placed"] });
    expect(await read).toEqual({ notes: [], orders: ["placed"] });
  });

  it("is kept in each of two reads under way, from when each was sent", async () => {
    const kept = keptChanges<Record>();
    const [one, two] = [answer(), answer()];
    const first = kept.read("v", one.send);
    kept.changed("v", add("orders", "before the second"));
    const second = kept.read("v", two.send);
    kept.changed("v", add("orders", "during both"));
    two.come({ notes: [], orders: [] });
    one.come({ notes: [], orders: [] });
    expect([await first, await second]).toEqual([{ notes: [], orders: ["before the second", "during both"] }, { notes: [], orders: ["during both"] }]);
  });

  it("is of that record alone, and of that read alone: one sent afterwards says what is so", async () => {
    const kept = keptChanges<Record>();
    const [one, other] = [answer(), answer()];
    const reads = [kept.read("v", one.send), kept.read("another", other.send)];
    kept.changed("v", add("orders", "placed"));
    one.come({ notes: [], orders: [] });
    other.come({ notes: [], orders: [] });
    expect(await Promise.all(reads)).toEqual([{ notes: [], orders: ["placed"] }, { notes: [], orders: [] }]);
    // It was cancelled since, so the next read does not have it, and nothing puts it back.
    expect(await kept.read("v", async () => ({ notes: [], orders: [] }))).toEqual({ notes: [], orders: [] });
  });

  it("is forgotten with a read that failed, whose failure is told", async () => {
    const kept = keptChanges<Record>();
    const { send, fail } = answer();
    const read = kept.read("v", send);
    kept.changed("v", add("orders", "placed"));
    fail(new Error("offline"));
    await expect(read).rejects.toThrow("offline");
    expect(await kept.read("v", async () => ({ notes: [], orders: [] }))).toEqual({ notes: [], orders: [] });
  });
});

import { describe, expect, it } from "vitest";

import { keptChanges } from "./kept-changes";

interface Record { orders: string[]; main: string }
const placed = (order: string) => (known: Record): Record => ({ ...known, orders: [...known.orders.filter(one => one !== order), order] });
const main = (who: string) => (known: Record): Record => ({ ...known, main: who });

/** The API's record, read as it stands when a read reaches it, and answered when the test lets it. */
function api() {
  let record: Record = { orders: [], main: "" };
  const answers: (() => void)[] = [];
  const sent: Record[] = [];
  return {
    writes: (change: (known: Record) => Record) => {
      record = change(record);
    },
    read: () => {
      const as = record;
      sent.push(as);
      return new Promise<Record>(resolve => answers.push(() => resolve(as)));
    },
    /** Answers the oldest read not answered yet, and lets what follows from it run. */
    answer: async () => {
      answers.shift()!();
      await new Promise(resolve => setTimeout(resolve));
    },
    reads: () => sent.length,
  };
}

describe("a record read while a write changes it", () => {
  it("is read again, so an order placed after it was read is not taken off the screen", async () => {
    const [server, kept] = [api(), keptChanges<Record>()];
    const read = kept.read("v", server.read);
    server.writes(placed("test"));
    kept.changed("v", placed("test"));
    await server.answer();
    await server.answer();
    expect([await read, server.reads()]).toEqual([{ orders: ["test"], main: "" }, 2]);
  });

  it("says what is so, not what the write answered, when something newer came between them", async () => {
    const [server, kept] = [api(), keptChanges<Record>()];
    server.writes(main("A"));
    // Another clinician's, before the read reached the API; our own answer comes while it is under way.
    server.writes(main("B"));
    const read = kept.read("v", server.read);
    kept.changed("v", main("A"));
    await server.answer();
    await server.answer();
    expect(await read).toMatchObject({ main: "B" });
  });

  it("is read once when nothing changed under it, or only another record did, or a change came before it was sent", async () => {
    const [server, kept] = [api(), keptChanges<Record>()];
    kept.changed("v", placed("before"));
    const read = kept.read("v", server.read);
    kept.changed("another", placed("elsewhere"));
    await server.answer();
    expect([await read, server.reads()]).toEqual([{ orders: [], main: "" }, 1]);
  });

  it("is not read for ever: changed under each of three reads, the last one's changes are put into it, in their order", async () => {
    const [server, kept] = [api(), keptChanges<Record>()];
    const read = kept.read("v", server.read);
    for (const order of ["first", "second", "third"]) {
      kept.changed("v", placed(order));
      kept.changed("v", known => ({ ...known, orders: known.orders.map(one => `${one}!`) }));
      server.writes(placed(`${order}!`));
      await server.answer();
    }
    expect([await read, server.reads()]).toEqual([{ orders: ["first!!", "second!!", "third!"], main: "" }, 3]);
  });

  it("is each read's own: of two under way, only the one a change came under is read again", async () => {
    const [server, kept] = [api(), keptChanges<Record>()];
    const first = kept.read("v", server.read);
    kept.changed("v", placed("test"));
    server.writes(placed("test"));
    const second = kept.read("v", server.read);
    await server.answer();
    await server.answer();
    await server.answer();
    expect([await first, await second, server.reads()]).toEqual([{ orders: ["test"], main: "" }, { orders: ["test"], main: "" }, 3]);
  });

  it("tells a failure, of the first read or the second, and keeps nothing for a later one", async () => {
    const kept = keptChanges<Record>();
    const offline = () => Promise.reject(new Error("offline"));
    await expect(kept.read("v", offline)).rejects.toThrow("offline");
    let reads = 0;
    const read = kept.read("v", async () => {
      await new Promise(resolve => setTimeout(resolve));
      if (++reads === 2)
        throw new Error("offline");
      return { orders: [], main: "" };
    });
    kept.changed("v", placed("test"));
    await expect(read).rejects.toThrow("offline");
    expect(await kept.read("v", async () => ({ orders: [], main: "" }))).toEqual({ orders: [], main: "" });
  });
});

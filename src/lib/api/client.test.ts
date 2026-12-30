import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chooseFacility, type MyFacility, settle } from "@/lib/facility";

import { FACILITY_HEADER, facilityHeader } from "./client";
import { IDEMPOTENCY_HEADER, madeHere, toSend } from "./repeat-safe";

const main: MyFacility = { id: "f-main", name: "Sample Hospital", status: "active", membershipId: "m-main", roles: ["records_clerk"], standingIn: [], logoId: null };
const westside: MyFacility = { id: "f-west", name: "Sample Hospital, Westside", status: "active", membershipId: "m-west", roles: ["records_clerk", "cashier"], standingIn: [], logoId: null };

type OnRequest = NonNullable<typeof facilityHeader.onRequest>;

/** The facility header on a request as it leaves this tab. */
async function facilityNamed(request = new Request("http://api.test/patients")): Promise<string | null> {
  const sent = await facilityHeader.onRequest!({ request } as Parameters<OnRequest>[0]);
  return (sent as Request).headers.get(FACILITY_HEADER);
}

describe("the facility a request names", () => {
  /** The browser's storage, shared by every tab of this app; another tab writes it directly. */
  let shared: Map<string, string>;

  beforeEach(() => {
    shared = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => shared.get(key) ?? null,
      setItem: (key: string, value: string) => void shared.set(key, value),
      removeItem: (key: string) => void shared.delete(key),
    });
    chooseFacility(null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is the one this tab shows, though it started from storage and another tab has since chosen another", async () => {
    shared.set("brixa.facilityId", "f-west");
    settle([main, westside]);

    shared.set("brixa.facilityId", "f-main");

    expect(await facilityNamed()).toBe("f-west");
  });

  it("is left as it is when a request names its own", async () => {
    chooseFacility("f-west");

    expect(await facilityNamed(new Request("http://api.test/patients", { headers: { [FACILITY_HEADER]: "f-main" } }))).toBe("f-main");
  });

  describe("for a write under a key", () => {
    const keyed = (key: string) => new Request("http://api.test/patients", { method: "POST", headers: { [IDEMPOTENCY_HEADER]: key } });

    it("is the facility its action was made at, for every resend and every step under its key, though the tab has moved since", async () => {
      const { key } = toSend(null, {}, "f-main");
      chooseFacility("f-west");

      expect(await facilityNamed(keyed(key))).toBe("f-main");
      expect(await facilityNamed(keyed(`${key}.contact-1`))).toBe("f-main");
    });

    it("lets its answer into what the screens have read only while the tab is still at that facility", () => {
      chooseFacility("f-main");
      const { key } = toSend(null, {}, "f-main");

      expect([madeHere(key), madeHere(`${key}.details`)]).toEqual([true, true]);
      chooseFacility("f-west");
      expect([madeHere(key), madeHere(`${key}.details`)]).toEqual([false, false]);
      chooseFacility("f-main");
      expect(madeHere(key)).toBe(true);
    });

    it("is the one this tab shows for a key made at no facility, or not made here", async () => {
      chooseFacility("f-west");

      expect(await facilityNamed(keyed(toSend(null, {}, null).key))).toBe("f-west");
      expect(await facilityNamed(keyed("0123456789abcdef"))).toBe("f-west");
    });

    it("is still the one a request names itself", async () => {
      const { key } = toSend(null, {}, "f-main");
      const named = keyed(key);
      named.headers.set(FACILITY_HEADER, "f-west");

      expect(await facilityNamed(named)).toBe("f-west");
    });
  });
});

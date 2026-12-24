import { describe, expect, it, vi } from "vitest";

import { keepValue, keptAt, keptValue, watchKept } from "./kept-work";

describe("what a desk keeps of its work", () => {
  it("starts once, and is what was kept when the desk opens again", () => {
    const at = keptAt("facility-a", "lab:results:start");
    expect(keptValue(at, () => ({ typed: "" }))).toEqual({ typed: "" });
    keepValue<{ typed: string }>(at, known => ({ ...known, typed: "12.5" }));
    expect(keptValue(at, () => ({ typed: "" }))).toEqual({ typed: "12.5" });
  });

  it("is the same value while nothing changes it, as React asks of a store", () => {
    const at = keptAt("facility-a", "lab:results:same");
    expect(keptValue(at, () => ({}))).toBe(keptValue(at, () => ({})));
  });

  it("is kept apart for each facility", () => {
    keepValue(keptAt("facility-a", "pharmacy:drafts"), "at a");
    keptValue(keptAt("facility-b", "pharmacy:drafts"), () => "nothing");
    expect(keptValue(keptAt("facility-b", "pharmacy:drafts"), () => "nothing")).toBe("nothing");
    expect(keptValue(keptAt("facility-a", "pharmacy:drafts"), () => "nothing")).toBe("at a");
  });

  it("tells whoever watches it of a change, until they stop", () => {
    const at = keptAt("facility-a", "reviews:picks");
    keptValue(at, () => 0);
    const changed = vi.fn();
    const stop = watchKept(at, changed);
    keepValue<number>(at, known => known + 1);
    expect(changed).toHaveBeenCalledTimes(1);
    stop();
    keepValue<number>(at, known => known + 1);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(keptValue(at, () => 0)).toBe(2);
  });

  it("is changed with nobody watching, as by a press answered while another desk is open", () => {
    const at = keptAt("facility-a", "lab:pressed");
    keptValue(at, () => ({ a: "pressed" }));
    keepValue<Record<string, string>>(at, () => ({}));
    expect(keptValue(at, () => ({ a: "pressed" }))).toEqual({});
  });
});

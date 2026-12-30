import { describe, expect, it } from "vitest";

import { base64Of, imageInUse, sentSize } from "./facility-images";

describe("the size a picture is sent at", () => {
  it("fits a phone's photo of a logo in 400 pixels, in its own shape", () => {
    expect(sentSize("logo", { width: 4000, height: 3000 })).toEqual({ width: 400, height: 300 });
    expect(sentSize("logo", { width: 1000, height: 2000 })).toEqual({ width: 200, height: 400 });
  });

  it("makes a letterhead 1,600 wide", () => {
    expect(sentSize("letterhead", { width: 3200, height: 500 })).toEqual({ width: 1600, height: 250 });
  });

  it("never draws one larger than it is", () => {
    expect(sentSize("logo", { width: 120, height: 80 })).toEqual({ width: 120, height: 80 });
    expect(sentSize("letterhead", { width: 900, height: 150 })).toEqual({ width: 900, height: 150 });
  });

  it("keeps at least one pixel of a line", () => {
    expect(sentSize("logo", { width: 8000, height: 2 })).toEqual({ width: 400, height: 1 });
  });
});

it("sends the picture alone, without what a page needs to show it", () => {
  expect(base64Of({ name: "logo.png", url: "data:image/png;base64,iVBORw0KGgo=" })).toBe("iVBORw0KGgo=");
});

it("finds the picture in use by its kind", () => {
  const facility = { logoId: "logo-1", letterheadId: null };
  expect(imageInUse(facility, "logo")).toBe("logo-1");
  expect(imageInUse(facility, "letterhead")).toBeNull();
});

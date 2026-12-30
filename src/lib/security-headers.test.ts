import { describe, expect, it } from "vitest";

import { securityHeaders } from "./security-headers";

const headers = (development = false, apiUrl = "https://api.example.test/some/path") =>
  Object.fromEntries(securityHeaders({ apiUrl, development }).map(h => [h.key, h.value]));
const policy = (development = false) =>
  Object.fromEntries(headers(development)["Content-Security-Policy"].split("; ").map(d => [d.split(" ")[0], d.split(" ").slice(1)]));

describe("the headers every page is sent with", () => {
  it("let a page talk to this app and the API, and to nowhere else", () => {
    expect(policy()["connect-src"]).toEqual(["'self'", "https://api.example.test"]);
    expect(policy()["default-src"]).toEqual(["'self'"]);
    expect(policy()["form-action"]).toEqual(["'self'"]);
  });

  it("let nobody show a page inside theirs", () => {
    expect(policy()["frame-ancestors"]).toEqual(["'none'"]);
    expect(headers()["X-Frame-Options"]).toBe("DENY");
  });

  it("allow eval while developing alone", () => {
    expect(policy(true)["script-src"]).toContain("'unsafe-eval'");
    expect(policy()["script-src"]).toEqual(["'self'", "'unsafe-inline'"]);
  });

  it("keep to HTTPS, and tell no other site where someone was", () => {
    expect(headers()).toMatchObject({
      "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
  });
});

import { describe, expect, it } from "vitest";
import { buildSsoLoginUrl } from "./sso-redirect";

describe("buildSsoLoginUrl", () => {
  it("builds the bare login URL without redirect", () => {
    expect(buildSsoLoginUrl("p1")).toBe("/api/sso/oidc/p1/login");
    expect(buildSsoLoginUrl("p1", null)).toBe("/api/sso/oidc/p1/login");
  });

  it("keeps path, search and hash encoded in redirect", () => {
    expect(buildSsoLoginUrl("p1", "/s/general/p/abc?x=1#h")).toBe(
      `/api/sso/oidc/p1/login?redirect=${encodeURIComponent("/s/general/p/abc?x=1#h")}`,
    );
  });

  it("encodes the provider id", () => {
    expect(buildSsoLoginUrl("a/b")).toBe("/api/sso/oidc/a%2Fb/login");
  });

  it.each([
    "//evil.example",
    "https://evil.example/x",
    "/\\evil.example",
    "javascript:alert(1)",
    "/.//evil.example",
    "relative/path",
    "",
  ])("drops unsafe redirect %s", (bad) => {
    expect(buildSsoLoginUrl("p1", bad)).toBe("/api/sso/oidc/p1/login");
  });
});

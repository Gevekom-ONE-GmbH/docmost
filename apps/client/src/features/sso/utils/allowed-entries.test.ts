import { describe, expect, it } from "vitest";
import {
  isValidAllowedEntry,
  normalizeAllowedEntry,
  sanitizeAllowedEntries,
} from "./allowed-entries";

describe("isValidAllowedEntry", () => {
  it.each([
    "svntn.ai",
    "Example.COM",
    "sub.example.co.uk",
    "markus.enderlein@gevekom.de",
    "a+b@example.com",
  ])("accepts %s", (v) => expect(isValidAllowedEntry(v)).toBe(true));

  it.each([
    "",
    "  ",
    "localhost",
    "@example.com",
    "name@",
    "name@localhost",
    "a b@example.com",
    "exa mple.com",
    "-bad.example.com",
    "https://example.com",
    "a@b@example.com",
  ])("rejects %j", (v) => expect(isValidAllowedEntry(v)).toBe(false));
});

describe("normalizeAllowedEntry / sanitizeAllowedEntries", () => {
  it("trims and lowercases", () => {
    expect(normalizeAllowedEntry("  Foo@Example.COM ")).toBe("foo@example.com");
  });

  it("separates valid, invalid and removes duplicates", () => {
    expect(
      sanitizeAllowedEntries(["Svntn.ai", "svntn.ai", "nope", " ", "a@b.de"]),
    ).toEqual({ valid: ["svntn.ai", "a@b.de"], invalid: ["nope"] });
  });
});

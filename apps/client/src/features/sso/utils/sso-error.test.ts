import { describe, expect, it } from "vitest";
import {
  SSO_ERROR_FALLBACK,
  SSO_ERROR_MESSAGES,
  ssoErrorMessageKey,
} from "./sso-error";

describe("ssoErrorMessageKey", () => {
  it.each([
    "session_expired",
    "provider_disabled",
    "signup_disabled",
    "email_domain_not_allowed",
    "account_deactivated",
    "identity_mismatch",
    "email_missing",
    "no_space_access",
    "idp_error",
  ])("has a specific message for %s", (code) => {
    expect(ssoErrorMessageKey(code)).toBe(SSO_ERROR_MESSAGES[code]);
    expect(ssoErrorMessageKey(code)).not.toBe(SSO_ERROR_FALLBACK);
  });

  it.each([null, undefined, "", "weird", "__proto__", "constructor"])(
    "falls back for %s",
    (code) => {
      expect(ssoErrorMessageKey(code as any)).toBe(SSO_ERROR_FALLBACK);
    },
  );
});

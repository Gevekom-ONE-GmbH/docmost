// Maps the `code` from /sso/error?code=... to an English i18n key.
// Keys are translated via t() (German in de-DE/translation.json).

export const SSO_ERROR_MESSAGES: Record<string, string> = {
  session_expired: "The sign-in took too long or was interrupted. Please try again.",
  provider_disabled: "This sign-in method is currently disabled.",
  signup_disabled:
    "There is no account for you in this workspace, and sign-up via SSO is not enabled.",
  email_domain_not_allowed:
    "Your e-mail address or its domain is not allowed in this workspace.",
  account_deactivated: "Your account has been deactivated.",
  identity_mismatch:
    "This account is already linked to a different identity. Please contact an administrator.",
  email_missing:
    "No e-mail address could be determined for your account. Please contact an administrator.",
  no_space_access:
    "No Docmost space has been shared with you yet. Access is granted through a project in the portal.",
  idp_error: "The identity provider reported an error. Please try again.",
};

export const SSO_ERROR_FALLBACK =
  "Sign-in with single sign-on failed. Please try again.";

export function ssoErrorMessageKey(code: string | null | undefined): string {
  if (code && Object.prototype.hasOwnProperty.call(SSO_ERROR_MESSAGES, code)) {
    return SSO_ERROR_MESSAGES[code];
  }
  return SSO_ERROR_FALLBACK;
}

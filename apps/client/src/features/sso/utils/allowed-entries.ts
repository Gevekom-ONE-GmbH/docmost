// Validation for the "allowed domains and addresses" list (workspace.emailDomains).
// An entry is either a bare domain ("example.com") or a full e-mail address.

const DOMAIN_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const EMAIL_RE =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function normalizeAllowedEntry(value: string): string {
  return value.trim().toLowerCase();
}

export function isValidAllowedEntry(value: string): boolean {
  const v = normalizeAllowedEntry(value);
  if (v.length === 0 || v.length > 320) return false;
  if (v.includes("@")) return EMAIL_RE.test(v);
  return DOMAIN_RE.test(v);
}

/** Normalizes, drops invalid entries and de-duplicates (order kept). */
export function sanitizeAllowedEntries(values: string[]): {
  valid: string[];
  invalid: string[];
} {
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const raw of values) {
    const v = normalizeAllowedEntry(raw);
    if (!v) continue;
    if (!isValidAllowedEntry(v)) invalid.push(raw);
    else if (!valid.includes(v)) valid.push(v);
  }
  return { valid, invalid };
}

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** http issuers are only acceptable for local development and tests. */
export function isLocalHttpIssuerAllowed(url: URL, nodeEnv: string): boolean {
  return nodeEnv !== 'production' && LOCAL_HOSTNAMES.has(url.hostname);
}

/**
 * Validates an issuer URL entered by an admin and returns it trimmed.
 * Returns an error message instead when it is not acceptable.
 */
export function validateIssuer(
  raw: string,
  nodeEnv: string,
): { issuer: string } | { error: string } {
  const value = (raw ?? '').trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { error: 'The issuer must be a valid URL' };
  }
  if (url.username || url.password) {
    return { error: 'The issuer must not contain credentials' };
  }
  if (url.search || url.hash) {
    return { error: 'The issuer must not contain a query or fragment' };
  }
  if (url.protocol === 'https:') return { issuer: value };
  if (url.protocol === 'http:' && isLocalHttpIssuerAllowed(url, nodeEnv)) {
    return { issuer: value };
  }
  return { error: 'The issuer must use https' };
}

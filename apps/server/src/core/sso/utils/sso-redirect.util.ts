import { SSO_DEFAULT_REDIRECT } from '../sso.constants';

const MAX_REDIRECT_LENGTH = 2048;
const PLACEHOLDER_ORIGIN = 'http://redirect.invalid';
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * Accepts only same-origin relative paths ("/page?x#y").
 * Returns null for anything that could leave the origin: protocol-relative
 * URLs ("//host"), backslashes, schemes, control characters, or paths that
 * normalise into one of those ("/..//host").
 */
export function sanitizeRedirect(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  if (input.length === 0 || input.length > MAX_REDIRECT_LENGTH) return null;
  if (!input.startsWith('/')) return null;
  if (input.startsWith('//')) return null;
  if (input.includes('\\')) return null;
  if (CONTROL_CHARS.test(input)) return null;

  let url: URL;
  try {
    url = new URL(input, PLACEHOLDER_ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== PLACEHOLDER_ORIGIN) return null;

  const normalized = `${url.pathname}${url.search}${url.hash}`;
  if (!normalized.startsWith('/') || normalized.startsWith('//')) return null;
  return normalized;
}

export function resolveRedirect(input: unknown): string {
  return sanitizeRedirect(input) ?? SSO_DEFAULT_REDIRECT;
}

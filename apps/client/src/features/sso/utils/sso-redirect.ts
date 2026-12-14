import { safeRedirectPath } from "@/lib/app-route.ts";

/**
 * Builds the browser-navigation URL that starts the OIDC login on the server.
 * The optional `redirect` is only forwarded when it is a safe, relative path
 * (path + search + hash); anything else is dropped so the server falls back to
 * /home.
 */
export function buildSsoLoginUrl(
  providerId: string,
  redirect?: string | null,
): string {
  const base = `/api/sso/oidc/${encodeURIComponent(providerId)}/login`;
  const safe = safeRedirectPath(redirect ?? null);
  if (!safe) return base;
  return `${base}?redirect=${encodeURIComponent(safe)}`;
}

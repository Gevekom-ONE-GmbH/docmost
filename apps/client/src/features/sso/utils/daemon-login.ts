// gevekom B12: start the SSO login right away on computers with the gevekom
// local daemon. The daemon answers its version without any personal data and
// sends CORS headers to https://*.gevekom.one (Linux and Windows alike).

import { IPublicAuthProvider } from "@/features/sso/types/sso.types";

export const DAEMON_PROBE_URL = "http://127.0.0.1:8080/services/info/version";

/** Wait at most this long for the daemon before showing the normal login. */
export const DAEMON_PROBE_TIMEOUT_MS = 1500;

/**
 * After an automatic start the login page waits this long before starting
 * again by itself, so a failed sign-in cannot bounce between Docmost and the
 * identity provider.
 */
export const AUTO_LOGIN_COOLDOWN_MS = 2 * 60 * 1000;

export const AUTO_LOGIN_STORAGE_KEY = "gvk.daemonAutoLogin.startedAt";

// The daemon answers its Cargo version, e.g. "1.0.60". Anything else on the
// port (a dev server, nginx) is not the daemon.
const DAEMON_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}(?:[-+][0-9A-Za-z.-]{1,40})?$/;

export function isDaemonVersion(body: string): boolean {
  return DAEMON_VERSION.test(body.trim());
}

/** True when the gevekom local daemon answers on this computer. */
export async function detectLocalDaemon(
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = DAEMON_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(DAEMON_PROBE_URL, {
      method: "GET",
      mode: "cors",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    });
    if (response.status !== 200) return false;
    return isDaemonVersion(await response.text());
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** The enabled OIDC provider that should start on daemon computers, if any. */
export function pickDaemonAutoLoginProvider(
  providers: IPublicAuthProvider[] | undefined | null,
): IPublicAuthProvider | null {
  return (
    (providers ?? []).find(
      (p) => p.type === "oidc" && p.daemonAutoLogin === true,
    ) ?? null
  );
}

/**
 * Whether the login page may start the provider by itself. Not right after
 * logging out (the identity provider would sign the person straight back in)
 * and not again within the cooldown of the last automatic start.
 */
export function mayAutoStart(
  search: string,
  lastStartedAt: number | null,
  now: number,
): boolean {
  const params = new URLSearchParams(search);
  if (params.has("logout")) return false;
  if (
    lastStartedAt !== null &&
    Number.isFinite(lastStartedAt) &&
    now - lastStartedAt >= 0 &&
    now - lastStartedAt < AUTO_LOGIN_COOLDOWN_MS
  ) {
    return false;
  }
  return true;
}

export function readLastAutoStart(storage: Storage | null): number | null {
  try {
    const raw = storage?.getItem(AUTO_LOGIN_STORAGE_KEY);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export function rememberAutoStart(storage: Storage | null, now: number) {
  try {
    storage?.setItem(AUTO_LOGIN_STORAGE_KEY, String(now));
  } catch {
    // storage blocked: the cooldown simply does not apply
  }
}

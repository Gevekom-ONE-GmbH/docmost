import { useEffect, useState } from "react";
import useCurrentUser from "@/features/user/hooks/use-current-user.ts";
import { getRedirectParam } from "@/lib/app-route.ts";
import { buildSsoLoginUrl } from "@/features/sso/utils/sso-redirect.ts";
import { IPublicAuthProvider } from "@/features/sso/types/sso.types";
import {
  detectLocalDaemon,
  mayAutoStart,
  pickDaemonAutoLoginProvider,
  readLastAutoStart,
  rememberAutoStart,
} from "@/features/sso/utils/daemon-login.ts";

/**
 * - `checking`: still asking the daemon (render nothing, no form flash)
 * - `redirecting`: daemon found, the provider login is starting
 * - `daemon`: daemon found but no automatic start (after logout or within the
 *   cooldown): offer the provider only, no password form
 * - `none`: no daemon, or no provider with daemon auto-login: normal page
 */
export type DaemonAutoLoginState = "checking" | "redirecting" | "daemon" | "none";

function sessionStorageOrNull(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function useDaemonAutoLogin(
  providers: IPublicAuthProvider[] | undefined,
  providersLoaded: boolean,
): { state: DaemonAutoLoginState; provider: IPublicAuthProvider | null } {
  const provider = pickDaemonAutoLoginProvider(providers);
  const { data: currentUser, isLoading: isUserLoading } = useCurrentUser();
  const [state, setState] = useState<DaemonAutoLoginState>("checking");

  useEffect(() => {
    if (!providersLoaded) return;
    if (!provider) {
      setState("none");
      return;
    }
    let cancelled = false;
    detectLocalDaemon().then((hasDaemon) => {
      if (cancelled) return;
      setState(hasDaemon ? "daemon" : "none");
    });
    return () => {
      cancelled = true;
    };
  }, [providersLoaded, provider?.id]);

  // Start only once it is clear nobody is signed in (a signed-in visitor is
  // sent on by useRedirectIfAuthenticated instead).
  useEffect(() => {
    if (state !== "daemon" || !provider) return;
    if (isUserLoading || currentUser?.user) return;
    const storage = sessionStorageOrNull();
    const now = Date.now();
    if (!mayAutoStart(window.location.search, readLastAutoStart(storage), now)) {
      return;
    }
    rememberAutoStart(storage, now);
    setState("redirecting");
    window.location.replace(buildSsoLoginUrl(provider.id, getRedirectParam()));
  }, [state, provider?.id, isUserLoading, currentUser]);

  return { state, provider };
}

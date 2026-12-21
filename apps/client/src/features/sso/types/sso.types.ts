// Types for the OIDC single sign-on feature (B11).

export type SsoProviderType = "oidc";

/** Provider as listed on the public workspace data (login page). */
export interface IPublicAuthProvider {
  id: string;
  name: string;
  type: SsoProviderType | string;
  /** gevekom B12: start this provider right away on daemon computers. */
  daemonAutoLogin?: boolean;
}

/** Provider as returned by the admin API. The client secret is never returned. */
export interface ISsoProvider {
  id: string;
  name: string;
  type: SsoProviderType;
  oidcIssuer: string;
  oidcClientId: string;
  hasSecret: boolean;
  isEnabled: boolean;
  allowSignup: boolean;
  groupSync: boolean;
  daemonAutoLogin: boolean;
  callbackUrl: string;
  createdAt: string;
  updatedAt: string;
}

export interface ICreateSsoProvider {
  name: string;
  oidcIssuer: string;
  oidcClientId: string;
  oidcClientSecret?: string;
  isEnabled?: boolean;
  allowSignup?: boolean;
  groupSync?: boolean;
  daemonAutoLogin?: boolean;
}

export interface IUpdateSsoProvider {
  providerId: string;
  name?: string;
  oidcIssuer?: string;
  oidcClientId?: string;
  /** Omit to keep the stored secret unchanged. */
  oidcClientSecret?: string;
  isEnabled?: boolean;
  allowSignup?: boolean;
  groupSync?: boolean;
  daemonAutoLogin?: boolean;
}

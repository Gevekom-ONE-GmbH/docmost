import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import * as oidc from 'openid-client';
import { fetch as undiciFetch } from 'undici';
import { AuthProvider } from '@docmost/db/types/entity.types';
import { EnvironmentService } from '../../../integrations/environment/environment.service';
import { OutboundAgentFactory } from '../../../integrations/outbound/outbound-agent.factory';
import {
  OIDC_SCOPES,
  OIDC_SPACES_SCOPE,
  SSO_DISCOVERY_TTL_MS,
  SSO_HTTP_TIMEOUT_SECONDS,
} from '../sso.constants';
import { decryptSecret, isEncryptedSecret } from '../utils/sso-crypto.util';
import { isLocalHttpIssuerAllowed } from '../utils/sso-issuer.util';
import { SsoClaims } from './sso-group-sync.service';

export type OidcAuthorizationRequest = {
  url: string;
  state: string;
  nonce: string;
  codeVerifier: string;
};

export type OidcCodeChecks = {
  expectedState: string;
  expectedNonce: string;
  pkceCodeVerifier: string;
};

type CachedConfiguration = {
  fingerprint: string;
  config: oidc.Configuration;
  expiresAt: number;
};

type OidcProvider = Pick<
  AuthProvider,
  'id' | 'oidcIssuer' | 'oidcClientId' | 'oidcClientSecret'
> & { groupSync?: boolean | null };

/** Thin wrapper around openid-client v6 (discovery cache, PKCE, code exchange). */
@Injectable()
export class OidcClientService {
  private readonly logger = new Logger(OidcClientService.name);
  private readonly cache = new Map<string, CachedConfiguration>();

  constructor(
    private readonly environmentService: EnvironmentService,
    private readonly outboundAgentFactory: OutboundAgentFactory,
  ) {}

  async createAuthorizationRequest(
    provider: OidcProvider,
    redirectUri: string,
  ): Promise<OidcAuthorizationRequest> {
    const config = await this.getConfiguration(provider);
    const codeVerifier = oidc.randomPKCECodeVerifier();
    const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();

    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: redirectUri,
      // the identity provider only emits docmost_spaces when the scope is requested
      scope: provider.groupSync
        ? `${OIDC_SCOPES} ${OIDC_SPACES_SCOPE}`
        : OIDC_SCOPES,
      response_type: 'code',
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state,
      nonce,
    });

    return { url: url.href, state, nonce, codeVerifier };
  }

  /**
   * Exchanges the authorization code (validating state, nonce, PKCE and the
   * id_token) and returns the id_token claims. If the id_token carries no
   * email, the userinfo endpoint is consulted as a fallback.
   */
  async exchangeCode(
    provider: OidcProvider,
    currentUrl: URL,
    checks: OidcCodeChecks,
  ): Promise<SsoClaims> {
    const config = await this.getConfiguration(provider);
    const tokens = await oidc.authorizationCodeGrant(config, currentUrl, {
      expectedState: checks.expectedState,
      expectedNonce: checks.expectedNonce,
      pkceCodeVerifier: checks.pkceCodeVerifier,
      idTokenExpected: true,
    });

    const claims = { ...(tokens.claims() ?? {}) } as SsoClaims;

    if (
      !claims.email &&
      tokens.access_token &&
      config.serverMetadata().userinfo_endpoint
    ) {
      try {
        const userinfo = await oidc.fetchUserInfo(
          config,
          tokens.access_token,
          claims.sub as string,
        );
        for (const key of ['email', 'name', 'given_name', 'family_name']) {
          if (claims[key] === undefined && userinfo[key] !== undefined) {
            claims[key] = userinfo[key];
          }
        }
      } catch (err) {
        this.logger.warn(
          `userinfo request failed for provider ${provider.id}: ${(err as Error)?.message}`,
        );
      }
    }

    return claims;
  }

  invalidate(providerId: string): void {
    this.cache.delete(providerId);
  }

  async getConfiguration(provider: OidcProvider): Promise<oidc.Configuration> {
    const secret = this.resolveSecret(provider);
    const fingerprint = createHash('sha256')
      .update(`${provider.oidcIssuer}\n${provider.oidcClientId}\n${secret}`)
      .digest('hex');

    const cached = this.cache.get(provider.id);
    if (
      cached &&
      cached.fingerprint === fingerprint &&
      cached.expiresAt > Date.now()
    ) {
      return cached.config;
    }

    const issuer = new URL(provider.oidcIssuer);
    const allowHttp =
      issuer.protocol === 'http:' &&
      isLocalHttpIssuerAllowed(issuer, this.environmentService.getNodeEnv());

    const config = await oidc.discovery(
      issuer,
      provider.oidcClientId,
      undefined,
      oidc.ClientSecretPost(secret),
      {
        [oidc.customFetch]: this.guardedFetch,
        timeout: SSO_HTTP_TIMEOUT_SECONDS,
        execute: allowHttp ? [oidc.allowInsecureRequests] : [],
      },
    );

    this.cache.set(provider.id, {
      fingerprint,
      config,
      expiresAt: Date.now() + SSO_DISCOVERY_TTL_MS,
    });
    return config;
  }

  private resolveSecret(provider: OidcProvider): string {
    if (!provider.oidcClientSecret) {
      throw new Error(`OIDC provider ${provider.id} has no client secret`);
    }
    if (!isEncryptedSecret(provider.oidcClientSecret)) {
      this.logger.warn(
        `OIDC provider ${provider.id} stores its client secret unencrypted; re-save it to encrypt`,
      );
    }
    return decryptSecret(
      provider.oidcClientSecret,
      this.environmentService.getAppSecret(),
    );
  }

  /**
   * Every request to the IdP (discovery, JWKS, token, userinfo) goes through
   * the core SSRF guard: the destination is validated and the connection is
   * pinned to the validated address. Redirects are never followed.
   */
  private readonly guardedFetch: oidc.CustomFetch = async (url, options) => {
    const lease = await this.outboundAgentFactory.lease(url);
    try {
      // undici's own fetch: its Agent is not compatible with every Node
      // built-in fetch version
      const response = await undiciFetch(url, {
        method: options.method,
        headers: options.headers,
        body: options.body as any,
        redirect: 'manual',
        signal: options.signal,
        dispatcher: lease.dispatcher,
      });
      // Read the body before the pinned agent is closed.
      const body = await response.arrayBuffer();
      return new Response(body.byteLength > 0 ? body : null, {
        status: response.status,
        statusText: response.statusText,
        headers: Array.from(response.headers.entries()),
      });
    } finally {
      await lease.release().catch(() => undefined);
    }
  };
}

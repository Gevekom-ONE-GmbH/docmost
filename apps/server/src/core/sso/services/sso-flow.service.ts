import { Inject, Injectable, Logger } from '@nestjs/common';
import { Workspace } from '@docmost/db/types/entity.types';
import { UserRepo } from '@docmost/db/repos/user/user.repo';
import { EnvironmentService } from '../../../integrations/environment/environment.service';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../../integrations/audit/audit.service';
import { AuditEvent, AuditResource } from '../../../common/events/audit-events';
import { SessionService } from '../../session/session.service';
import {
  SSO_STATE_TTL_SECONDS,
  SsoErrorCode,
  SsoLoginError,
} from '../sso.constants';
import { signState, verifyState } from '../utils/sso-crypto.util';
import { resolveRedirect } from '../utils/sso-redirect.util';
import { OidcClientService } from './oidc-client.service';
import { SsoProviderService } from './sso-provider.service';
import { extractIdentity, SsoLoginService } from './sso-login.service';
import { SsoClaims } from './sso-group-sync.service';

export type SsoLoginStart = {
  authorizationUrl: string;
  stateCookie: string;
};

export type SsoLoginResult = {
  authToken: string;
  redirect: string;
};

/** Orchestrates the OIDC login: start (redirect to IdP) and callback. */
@Injectable()
export class SsoFlowService {
  private readonly logger = new Logger(SsoFlowService.name);

  constructor(
    private readonly providerService: SsoProviderService,
    private readonly oidcClient: OidcClientService,
    private readonly loginService: SsoLoginService,
    private readonly sessionService: SessionService,
    private readonly userRepo: UserRepo,
    private readonly environmentService: EnvironmentService,
    @Inject(AUDIT_SERVICE) private readonly auditService: IAuditService,
  ) {}

  async startLogin(opts: {
    providerId: string;
    workspace: Workspace;
    redirect?: unknown;
  }): Promise<SsoLoginStart> {
    const { workspace } = opts;
    const provider = await this.providerService.findLoginProvider(
      opts.providerId,
      workspace,
    );
    if (!provider) {
      throw new SsoLoginError(
        SsoErrorCode.PROVIDER_DISABLED,
        `provider ${opts.providerId} unknown, disabled or not in workspace ${workspace.id}`,
      );
    }

    const callbackUrl = this.providerService.getCallbackUrl(
      workspace,
      provider.id,
    );

    let request: Awaited<
      ReturnType<OidcClientService['createAuthorizationRequest']>
    >;
    try {
      request = await this.oidcClient.createAuthorizationRequest(
        provider,
        callbackUrl,
      );
    } catch (err) {
      throw new SsoLoginError(
        SsoErrorCode.IDP_ERROR,
        `authorization request for provider ${provider.id} failed: ${(err as Error)?.message}`,
      );
    }

    const stateCookie = signState(
      {
        state: request.state,
        nonce: request.nonce,
        codeVerifier: request.codeVerifier,
        providerId: provider.id,
        workspaceId: workspace.id,
        redirect: resolveRedirect(opts.redirect),
        exp: Math.floor(Date.now() / 1000) + SSO_STATE_TTL_SECONDS,
      },
      this.environmentService.getAppSecret(),
    );

    return { authorizationUrl: request.url, stateCookie };
  }

  async completeLogin(opts: {
    providerId: string;
    workspace: Workspace;
    query: URLSearchParams;
    stateCookie: string | undefined;
  }): Promise<SsoLoginResult> {
    const { workspace } = opts;

    const state = verifyState(
      opts.stateCookie,
      this.environmentService.getAppSecret(),
    );
    if (
      !state ||
      state.providerId !== opts.providerId ||
      state.workspaceId !== workspace.id
    ) {
      throw new SsoLoginError(
        SsoErrorCode.SESSION_EXPIRED,
        'state cookie missing, invalid, expired or for another provider/workspace',
      );
    }

    const provider = await this.providerService.findLoginProvider(
      opts.providerId,
      workspace,
    );
    if (!provider) {
      throw new SsoLoginError(
        SsoErrorCode.PROVIDER_DISABLED,
        `provider ${opts.providerId} unknown, disabled or not in workspace ${workspace.id}`,
      );
    }

    // Rebuild the redirect URI exactly as sent to the IdP; only the query
    // parameters come from the incoming request (proxy-safe).
    const currentUrl = new URL(
      this.providerService.getCallbackUrl(workspace, provider.id),
    );
    currentUrl.search = opts.query.toString();

    let claims: SsoClaims;
    try {
      claims = await this.oidcClient.exchangeCode(provider, currentUrl, {
        expectedState: state.state,
        expectedNonce: state.nonce,
        pkceCodeVerifier: state.codeVerifier,
      });
    } catch (err) {
      const e = err as Error & { error?: string; code?: string };
      throw new SsoLoginError(
        SsoErrorCode.IDP_ERROR,
        `code exchange for provider ${provider.id} failed: ${e?.code ?? ''} ${e?.error ?? ''} ${e?.message}`,
      );
    }

    const identity = extractIdentity(claims);
    const user = await this.loginService.resolveUser(
      provider,
      workspace,
      identity,
      claims,
    );

    const authToken = await this.sessionService.createSessionAndToken(user);
    await this.userRepo.updateLastLogin(user.id, workspace.id);

    this.auditService.setActorId(user.id);
    this.auditService.log({
      event: AuditEvent.USER_LOGIN,
      resourceType: AuditResource.USER,
      resourceId: user.id,
      metadata: { source: 'oidc', providerId: provider.id },
    });

    // re-checked although signed (defense in depth)
    return { authToken, redirect: resolveRedirect(state.redirect) };
  }

  /** Audit trail for refused logins where the affected user is known. */
  logFailure(err: SsoLoginError, providerId: string): void {
    if (!err.userId) return;
    this.auditService.setActorId(err.userId);
    this.auditService.log({
      event: AuditEvent.USER_LOGIN_FAILED,
      resourceType: AuditResource.USER,
      resourceId: err.userId,
      metadata: { source: 'oidc', providerId, reason: err.code },
    });
  }
}

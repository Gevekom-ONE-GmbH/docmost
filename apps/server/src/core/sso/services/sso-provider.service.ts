import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AuthProvider, User, Workspace } from '@docmost/db/types/entity.types';
import { EnvironmentService } from '../../../integrations/environment/environment.service';
import { DomainService } from '../../../integrations/environment/domain.service';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../../integrations/audit/audit.service';
import { AuditEvent, AuditResource } from '../../../common/events/audit-events';
import {
  readDaemonAutoLogin,
  SsoProviderRepo,
  SsoProviderUpdate,
} from '../repos/sso-provider.repo';
import {
  CreateSsoProviderDto,
  SsoProviderResponse,
  UpdateSsoProviderDto,
} from '../dto/sso-provider.dto';
import { encryptSecret } from '../utils/sso-crypto.util';
import { validateIssuer } from '../utils/sso-issuer.util';
import { OidcClientService } from './oidc-client.service';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const AUDITED_FIELDS = [
  'name',
  'oidcIssuer',
  'oidcClientId',
  'isEnabled',
  'allowSignup',
  'groupSync',
] as const;

const ENABLE_REQUIREMENTS_MESSAGE =
  'Client ID and client secret are required to enable the provider';

@Injectable()
export class SsoProviderService {
  private readonly logger = new Logger(SsoProviderService.name);

  constructor(
    private readonly providerRepo: SsoProviderRepo,
    private readonly oidcClient: OidcClientService,
    private readonly environmentService: EnvironmentService,
    private readonly domainService: DomainService,
    @Inject(AUDIT_SERVICE) private readonly auditService: IAuditService,
  ) {}

  getCallbackUrl(
    workspace: Pick<Workspace, 'hostname' | 'customDomain'>,
    providerId: string,
  ): string {
    return `${this.domainService.getWorkspaceUrl(workspace)}/api/sso/oidc/${providerId}/callback`;
  }

  /** The provider for a login attempt, or undefined if it must not be used. */
  async findLoginProvider(
    providerId: string,
    workspace: Pick<Workspace, 'id'>,
  ): Promise<AuthProvider | undefined> {
    if (typeof providerId !== 'string' || !UUID_REGEX.test(providerId)) {
      return undefined;
    }
    const provider = await this.providerRepo.findOidcById(
      providerId,
      workspace.id,
    );
    if (
      !provider ||
      !provider.isEnabled ||
      provider.workspaceId !== workspace.id ||
      !provider.oidcIssuer ||
      !provider.oidcClientId
    ) {
      return undefined;
    }
    return provider;
  }

  toResponse(
    provider: AuthProvider,
    workspace: Workspace,
  ): SsoProviderResponse {
    return {
      id: provider.id,
      name: provider.name,
      type: 'oidc',
      oidcIssuer: provider.oidcIssuer,
      oidcClientId: provider.oidcClientId,
      hasSecret: !!provider.oidcClientSecret,
      isEnabled: provider.isEnabled,
      allowSignup: provider.allowSignup,
      groupSync: provider.groupSync,
      daemonAutoLogin: readDaemonAutoLogin(provider),
      callbackUrl: this.getCallbackUrl(workspace, provider.id),
      createdAt: provider.createdAt,
      updatedAt: provider.updatedAt,
    };
  }

  async list(workspace: Workspace): Promise<SsoProviderResponse[]> {
    const providers = await this.providerRepo.listOidc(workspace.id);
    return providers.map((p) => this.toResponse(p, workspace));
  }

  async create(
    dto: CreateSsoProviderDto,
    user: User,
    workspace: Workspace,
  ): Promise<SsoProviderResponse> {
    const issuer = this.checkIssuer(dto.oidcIssuer);
    const secret = dto.oidcClientSecret ? dto.oidcClientSecret : null;
    const isEnabled = dto.isEnabled ?? false;
    const clientId = dto.oidcClientId ? dto.oidcClientId : null;
    if (isEnabled && (!clientId || !secret)) {
      throw new BadRequestException(ENABLE_REQUIREMENTS_MESSAGE);
    }

    const provider = await this.providerRepo.insert({
      name: dto.name,
      oidcIssuer: issuer,
      oidcClientId: clientId,
      oidcClientSecret: secret
        ? encryptSecret(secret, this.environmentService.getAppSecret())
        : null,
      isEnabled,
      allowSignup: dto.allowSignup ?? false,
      groupSync: dto.groupSync ?? false,
      daemonAutoLogin: dto.daemonAutoLogin ?? false,
      creatorId: user.id,
      workspaceId: workspace.id,
    });

    this.auditService.log({
      event: AuditEvent.SSO_PROVIDER_CREATED,
      resourceType: AuditResource.SSO_PROVIDER,
      resourceId: provider.id,
      changes: { after: this.auditSnapshot(provider) },
      metadata: { type: 'oidc', hasSecret: !!secret },
    });

    return this.toResponse(provider, workspace);
  }

  async update(
    dto: UpdateSsoProviderDto,
    workspace: Workspace,
  ): Promise<SsoProviderResponse> {
    const existing = await this.getOrThrow(dto.providerId, workspace.id);

    const values: SsoProviderUpdate = {};
    if (dto.name !== undefined) values.name = dto.name;
    if (dto.oidcIssuer !== undefined) {
      values.oidcIssuer = this.checkIssuer(dto.oidcIssuer);
    }
    if (dto.oidcClientId !== undefined) {
      values.oidcClientId = dto.oidcClientId ? dto.oidcClientId : null;
    }
    if (dto.allowSignup !== undefined) values.allowSignup = dto.allowSignup;
    if (dto.isEnabled !== undefined) values.isEnabled = dto.isEnabled;
    if (dto.groupSync !== undefined) values.groupSync = dto.groupSync;
    if (dto.daemonAutoLogin !== undefined) {
      values.daemonAutoLogin = dto.daemonAutoLogin;
    }

    const secretChanged = !!dto.oidcClientSecret;
    if (secretChanged) {
      values.oidcClientSecret = encryptSecret(
        dto.oidcClientSecret,
        this.environmentService.getAppSecret(),
      );
    }

    const willBeEnabled = values.isEnabled ?? existing.isEnabled;
    const willHaveSecret = secretChanged || !!existing.oidcClientSecret;
    const willHaveClientId =
      values.oidcClientId !== undefined
        ? !!values.oidcClientId
        : !!existing.oidcClientId;
    if (willBeEnabled && (!willHaveSecret || !willHaveClientId)) {
      throw new BadRequestException(ENABLE_REQUIREMENTS_MESSAGE);
    }

    const updated =
      Object.keys(values).length > 0
        ? await this.providerRepo.update(existing.id, workspace.id, values)
        : existing;
    this.oidcClient.invalidate(existing.id);

    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const field of AUDITED_FIELDS) {
      if (existing[field] !== updated[field]) {
        before[field] = existing[field];
        after[field] = updated[field];
      }
    }
    if (readDaemonAutoLogin(existing) !== readDaemonAutoLogin(updated)) {
      before.daemonAutoLogin = readDaemonAutoLogin(existing);
      after.daemonAutoLogin = readDaemonAutoLogin(updated);
    }
    if (Object.keys(after).length > 0 || secretChanged) {
      this.auditService.log({
        event: AuditEvent.SSO_PROVIDER_UPDATED,
        resourceType: AuditResource.SSO_PROVIDER,
        resourceId: existing.id,
        changes: { before, after },
        metadata: { type: 'oidc', secretChanged },
      });
    }

    if (existing.isEnabled && !updated.isEnabled) {
      await this.warnIfSsoEnforcedWithoutProvider(workspace);
    }

    return this.toResponse(updated, workspace);
  }

  async delete(providerId: string, workspace: Workspace): Promise<void> {
    const existing = await this.getOrThrow(providerId, workspace.id);
    await this.providerRepo.delete(existing.id, workspace.id);
    this.oidcClient.invalidate(existing.id);

    this.auditService.log({
      event: AuditEvent.SSO_PROVIDER_DELETED,
      resourceType: AuditResource.SSO_PROVIDER,
      resourceId: existing.id,
      changes: { before: this.auditSnapshot(existing) },
      metadata: { type: 'oidc' },
    });

    if (existing.isEnabled) {
      await this.warnIfSsoEnforcedWithoutProvider(workspace);
    }
  }

  private async getOrThrow(
    providerId: string,
    workspaceId: string,
  ): Promise<AuthProvider> {
    const provider = await this.providerRepo.findOidcById(
      providerId,
      workspaceId,
    );
    if (!provider) {
      throw new NotFoundException('SSO provider not found');
    }
    return provider;
  }

  private checkIssuer(raw: string): string {
    const result = validateIssuer(raw, this.environmentService.getNodeEnv());
    if ('error' in result) {
      throw new BadRequestException(result.error);
    }
    return result.issuer;
  }

  /**
   * Disabling/deleting the last provider is allowed even with enforced SSO:
   * owners keep password login (see auth.util validateSsoEnforcementForUser),
   * so the workspace cannot be locked out.
   */
  private async warnIfSsoEnforcedWithoutProvider(workspace: Workspace) {
    if (!workspace.enforceSso) return;
    const remaining = await this.providerRepo.countEnabled(workspace.id);
    if (remaining === 0) {
      this.logger.warn(
        `Workspace ${workspace.id} enforces SSO but has no enabled SSO provider left; only owners can log in (password)`,
      );
    }
  }

  private auditSnapshot(provider: AuthProvider) {
    return {
      name: provider.name,
      oidcIssuer: provider.oidcIssuer,
      oidcClientId: provider.oidcClientId,
      isEnabled: provider.isEnabled,
      allowSignup: provider.allowSignup,
      groupSync: provider.groupSync,
      daemonAutoLogin: readDaemonAutoLogin(provider),
    };
  }
}

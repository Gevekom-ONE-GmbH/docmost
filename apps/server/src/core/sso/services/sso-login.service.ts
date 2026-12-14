import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { randomBytes } from 'node:crypto';
import { KyselyDB, KyselyTransaction } from '@docmost/db/types/kysely.types';
import { executeTx } from '@docmost/db/utils';
import { AuthProvider, User, Workspace } from '@docmost/db/types/entity.types';
import { UserRepo } from '@docmost/db/repos/user/user.repo';
import { GroupUserRepo } from '@docmost/db/repos/group/group-user.repo';
import { isUserDisabled } from '../../../common/helpers';
import { UserRole } from '../../../common/helpers/types/permission';
import { AuditEvent, AuditResource } from '../../../common/events/audit-events';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../../integrations/audit/audit.service';
import { isEmailAllowed } from '../../auth/auth.util';
import { WorkspaceService } from '../../workspace/services/workspace.service';
import { WorkspaceSeatService } from '../../workspace/services/workspace-seat.service';
import {
  getWorkspaceDefaultLocale,
  getWorkspaceDefaultPageEditMode,
} from '../../workspace/workspace.util';
import { SsoAccountRepo } from '../repos/sso-account.repo';
import { SsoErrorCode, SsoLoginError } from '../sso.constants';
import {
  SsoClaims,
  SsoGroupSync,
  SsoGroupSyncResult,
} from './sso-group-sync.service';

export type SsoIdentity = {
  sub: string;
  email: string | null;
  name: string | null;
};

const MAX_SUB_LENGTH = 255;
const MAX_EMAIL_LENGTH = 254;
const MAX_NAME_LENGTH = 100;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_FIRST_LOGIN_ATTEMPTS = 2;

type FirstLoginOutcome = {
  user: User;
  kind: 'linked-by-sub' | 'linked-by-email' | 'created';
  syncResult: SsoGroupSyncResult | null;
};

function claimString(claims: SsoClaims, key: string): string | null {
  const value = claims[key];
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Reads sub, email and display name from verified id_token/userinfo claims. */
export function extractIdentity(claims: SsoClaims): SsoIdentity {
  const sub = claimString(claims, 'sub');
  if (!sub || sub.length > MAX_SUB_LENGTH) {
    throw new SsoLoginError(
      SsoErrorCode.IDP_ERROR,
      'id_token without usable sub',
    );
  }

  const rawEmail = claimString(claims, 'email')?.toLowerCase() ?? null;
  const email =
    rawEmail &&
    rawEmail.length <= MAX_EMAIL_LENGTH &&
    EMAIL_SHAPE.test(rawEmail)
      ? rawEmail
      : null;

  const given = claimString(claims, 'given_name');
  const family = claimString(claims, 'family_name');
  const name =
    claimString(claims, 'name') ??
    ([given, family].filter(Boolean).join(' ') || null) ??
    claimString(claims, 'preferred_username');

  return {
    sub,
    email,
    name: name ? name.slice(0, MAX_NAME_LENGTH) : null,
  };
}

/**
 * Maps a verified OIDC identity onto a workspace user (B11 contract, steps 2-6):
 * link by sub, else one-time link by e-mail, else signup if allowed.
 */
@Injectable()
export class SsoLoginService {
  private readonly logger = new Logger(SsoLoginService.name);

  constructor(
    private readonly accountRepo: SsoAccountRepo,
    private readonly userRepo: UserRepo,
    private readonly groupUserRepo: GroupUserRepo,
    private readonly workspaceService: WorkspaceService,
    private readonly workspaceSeatService: WorkspaceSeatService,
    private readonly groupSync: SsoGroupSync,
    @InjectKysely() private readonly db: KyselyDB,
    @Inject(AUDIT_SERVICE) private readonly auditService: IAuditService,
  ) {}

  async resolveUser(
    provider: AuthProvider,
    workspace: Workspace,
    identity: SsoIdentity,
    claims: SsoClaims,
  ): Promise<User> {
    // fast path: the sub is already linked (every login after the first)
    let user = await this.findLinkedUser(provider, workspace, identity);
    let created = false;

    if (!user) {
      const outcome = await this.firstLogin(
        provider,
        workspace,
        identity,
        claims,
      );
      user = outcome.user;
      created = outcome.kind === 'created';
    }

    if (isUserDisabled(user)) {
      throw new SsoLoginError(
        SsoErrorCode.ACCOUNT_DEACTIVATED,
        `user ${user.id} is deactivated or deleted`,
        user.id,
      );
    }

    user = await this.syncProfile(user, workspace, identity);
    // new users were synced inside the signup transaction already
    if (!created) {
      await this.groupSync.apply(user, claims, provider);
    }
    return user;
  }

  private async findLinkedUser(
    provider: AuthProvider,
    workspace: Workspace,
    identity: SsoIdentity,
    trx?: KyselyTransaction,
  ): Promise<User | undefined> {
    const userId = await this.accountRepo.findUserIdBySubject(
      provider.id,
      identity.sub,
      workspace.id,
      trx,
    );
    if (!userId) return undefined;
    return (
      (await this.userRepo.findById(userId, workspace.id, { trx })) ?? undefined
    );
  }

  /**
   * First login of a (provider, sub): link by e-mail or sign up.
   *
   * Concurrent first logins (several tabs/callbacks at once) are serialized
   * with transaction-scoped advisory locks on the sub and on the e-mail, and
   * all lookups are repeated under the locks, so the losers find the user the
   * winner created/linked and continue as an existing user. A unique violation
   * from a writer outside these locks (e.g. an invitation accepted at the same
   * moment) rolls back and retries once, then resolves like any existing user.
   */
  private async firstLogin(
    provider: AuthProvider,
    workspace: Workspace,
    identity: SsoIdentity,
    claims: SsoClaims,
  ): Promise<FirstLoginOutcome> {
    for (let attempt = 1; ; attempt++) {
      try {
        const outcome = await executeTx(this.db, (trx) =>
          this.firstLoginInTransaction(
            provider,
            workspace,
            identity,
            claims,
            trx,
          ),
        );
        await this.afterFirstLogin(provider, outcome);
        return outcome;
      } catch (err: any) {
        if (err?.code === '23505' && attempt < MAX_FIRST_LOGIN_ATTEMPTS) {
          this.logger.warn(
            `unique violation during first login of sub ${identity.sub} via provider ${provider.id} (${err?.constraint ?? 'unknown'}); retrying`,
          );
          continue;
        }
        throw err;
      }
    }
  }

  private async firstLoginInTransaction(
    provider: AuthProvider,
    workspace: Workspace,
    identity: SsoIdentity,
    claims: SsoClaims,
    trx: KyselyTransaction,
  ): Promise<FirstLoginOutcome> {
    // lock order is always sub -> e-mail, so two first logins cannot deadlock
    await this.accountRepo.lockFirstLogin(
      `sub:${provider.id}:${identity.sub}`,
      trx,
    );
    const linked = await this.findLinkedUser(
      provider,
      workspace,
      identity,
      trx,
    );
    if (linked) {
      return { user: linked, kind: 'linked-by-sub', syncResult: null };
    }

    if (!identity.email) {
      throw new SsoLoginError(
        SsoErrorCode.EMAIL_MISSING,
        `no email claim for sub ${identity.sub}`,
      );
    }

    await this.accountRepo.lockFirstLogin(
      `email:${workspace.id}:${identity.email.toLowerCase()}`,
      trx,
    );
    const existing = await this.userRepo.findByEmail(
      identity.email,
      workspace.id,
      { trx },
    );
    if (existing) {
      const user = await this.linkExistingUser(
        provider,
        workspace,
        identity,
        existing,
        trx,
      );
      return { user, kind: 'linked-by-email', syncResult: null };
    }

    return this.signup(provider, workspace, identity, claims, trx);
  }

  /** Audit and group-sync side effects, only after the transaction committed. */
  private async afterFirstLogin(
    provider: AuthProvider,
    outcome: FirstLoginOutcome,
  ): Promise<void> {
    const { user } = outcome;
    if (outcome.kind === 'linked-by-email') {
      this.auditService.setActorId(user.id);
      this.auditService.log({
        event: AuditEvent.USER_UPDATED,
        resourceType: AuditResource.USER,
        resourceId: user.id,
        metadata: {
          source: 'oidc',
          ssoLinked: true,
          providerId: provider.id,
        },
      });
      this.logger.log(
        `linked user ${user.id} to OIDC provider ${provider.id} by e-mail`,
      );
    } else if (outcome.kind === 'created') {
      this.auditService.setActorId(user.id);
      this.auditService.log({
        event: AuditEvent.USER_CREATED,
        resourceType: AuditResource.USER,
        resourceId: user.id,
        changes: {
          after: { name: user.name, email: user.email, role: user.role },
        },
        metadata: { source: 'oidc', providerId: provider.id },
      });
      if (outcome.syncResult) {
        await this.groupSync.afterCommit(user, outcome.syncResult);
      }
    }
  }

  /** Decision 3: link by e-mail only once, i.e. only if not linked yet. */
  private async linkExistingUser(
    provider: AuthProvider,
    workspace: Workspace,
    identity: SsoIdentity,
    user: User,
    trx: KyselyTransaction,
  ): Promise<User> {
    if (isUserDisabled(user)) {
      throw new SsoLoginError(
        SsoErrorCode.ACCOUNT_DEACTIVATED,
        `user ${user.id} is deactivated or deleted`,
        user.id,
      );
    }

    const existingLink = await this.accountRepo.findByUserAndProvider(
      user.id,
      provider.id,
      workspace.id,
      trx,
    );
    if (existingLink) {
      throw new SsoLoginError(
        SsoErrorCode.IDENTITY_MISMATCH,
        `user ${user.id} is already linked to another subject of provider ${provider.id}`,
        user.id,
      );
    }

    await this.accountRepo.insert(
      {
        userId: user.id,
        authProviderId: provider.id,
        providerUserId: identity.sub,
        workspaceId: workspace.id,
      },
      trx,
    );

    if (!user.emailVerifiedAt) {
      await this.userRepo.updateUser(
        { emailVerifiedAt: new Date() },
        user.id,
        workspace.id,
        trx,
      );
    }
    return user;
  }

  private async signup(
    provider: AuthProvider,
    workspace: Workspace,
    identity: SsoIdentity,
    claims: SsoClaims,
    trx: KyselyTransaction,
  ): Promise<FirstLoginOutcome> {
    if (!provider.allowSignup) {
      throw new SsoLoginError(
        SsoErrorCode.SIGNUP_DISABLED,
        `signup disabled on provider ${provider.id}`,
      );
    }
    if (!isEmailAllowed(identity.email, workspace.emailDomains)) {
      throw new SsoLoginError(
        SsoErrorCode.EMAIL_DOMAIN_NOT_ALLOWED,
        `email ${identity.email} not in workspace allowlist`,
      );
    }

    // Teil C3: with group sync, accounts are only created for people with at
    // least one Docmost space of this workspace in the docmost_spaces claim.
    let spaceIds: string[] | null = null;
    if (provider.groupSync) {
      spaceIds = SsoGroupSync.readSpacesClaim(claims);
      if (
        !spaceIds ||
        spaceIds.length === 0 ||
        !(await this.groupSync.hasAccessibleSpace(spaceIds, workspace.id, trx))
      ) {
        throw new SsoLoginError(
          SsoErrorCode.NO_SPACE_ACCESS,
          `no usable "docmost_spaces" claim for sub ${identity.sub}` +
            (spaceIds?.length
              ? ` (claimed, none in this workspace: ${spaceIds.slice(0, 20).join(', ')})`
              : ''),
        );
      }
    }

    try {
      await this.workspaceSeatService.assertSeatForNewMember(workspace.id);
    } catch (err) {
      throw new SsoLoginError(
        SsoErrorCode.SIGNUP_DISABLED,
        `no free seat: ${(err as Error)?.message}`,
      );
    }

    const user = await this.userRepo.insertUser(
      {
        name: identity.name ?? undefined,
        email: identity.email,
        // Random, never disclosed: password login cannot succeed.
        password: randomBytes(32).toString('base64url'),
        hasGeneratedPassword: true,
        emailVerifiedAt: new Date(),
        role: UserRole.MEMBER,
        workspaceId: workspace.id,
      },
      trx,
      {
        pageEditMode: getWorkspaceDefaultPageEditMode(workspace),
        locale: getWorkspaceDefaultLocale(workspace),
      },
    );
    await this.workspaceService.addUserToWorkspace(
      user.id,
      workspace.id,
      UserRole.MEMBER,
      trx,
    );
    await this.groupUserRepo.addUserToDefaultGroup(user.id, workspace.id, trx);
    await this.accountRepo.insert(
      {
        userId: user.id,
        authProviderId: provider.id,
        providerUserId: identity.sub,
        workspaceId: workspace.id,
      },
      trx,
    );
    const syncResult = spaceIds
      ? await this.groupSync.syncInTransaction(user, spaceIds, trx)
      : null;

    return { user, kind: 'created', syncResult };
  }

  /** Step 6: take name and e-mail from the IdP; e-mail only if not taken. */
  private async syncProfile(
    user: User,
    workspace: Workspace,
    identity: SsoIdentity,
  ): Promise<User> {
    const changes: { name?: string; email?: string } = {};

    if (identity.name && identity.name !== user.name) {
      changes.name = identity.name;
    }

    if (identity.email && identity.email !== user.email?.toLowerCase()) {
      const holder = await this.userRepo.findByEmail(
        identity.email,
        workspace.id,
      );
      if (!holder) {
        changes.email = identity.email;
      } else if (holder.id !== user.id) {
        this.logger.warn(
          `not syncing e-mail for user ${user.id}: address already used by user ${holder.id}`,
        );
      }
    }

    if (Object.keys(changes).length === 0) return user;

    try {
      await this.userRepo.updateUser(changes, user.id, workspace.id);
    } catch (err: any) {
      if (err?.code === '23505') {
        this.logger.warn(
          `profile sync for user ${user.id} hit a unique constraint`,
        );
        return user;
      }
      throw err;
    }

    this.auditService.setActorId(user.id);
    this.auditService.log({
      event: AuditEvent.USER_UPDATED,
      resourceType: AuditResource.USER,
      resourceId: user.id,
      changes: {
        before: Object.fromEntries(
          Object.keys(changes).map((k) => [k, user[k as keyof User]]),
        ),
        after: changes,
      },
      metadata: { source: 'oidc' },
    });
    return { ...user, ...changes };
  }
}

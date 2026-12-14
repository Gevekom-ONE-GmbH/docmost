import { Inject, Injectable, Logger } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB, KyselyTransaction } from '@docmost/db/types/kysely.types';
import { executeTx } from '@docmost/db/utils';
import { AuthProvider, User } from '@docmost/db/types/entity.types';
import { SpaceRole } from '../../../common/helpers/types/permission';
import { CacheKey } from '../../../common/helpers/cache-keys';
import {
  AuditEvent,
  AuditLogPayload,
  AuditResource,
} from '../../../common/events/audit-events';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../../integrations/audit/audit.service';
import {
  GroupAccess,
  GroupUserService,
} from '../../group/services/group-user.service';
import {
  ManagedGroup,
  SsoGroupSyncRepo,
  SyncSpace,
} from '../repos/sso-group-sync.repo';

export type SsoClaims = Record<string, unknown>;

/** Claim with the Docmost space ids a person may read (identity service, Teil C2). */
export const SPACES_CLAIM = 'docmost_spaces';
/** scimExternalId prefix of the portal-managed reader groups. */
export const MANAGED_GROUP_PREFIX = 'gvk-space:';
const MANAGED_GROUP_SUFFIX = ' · Leser (Portal)';
const MANAGED_GROUP_DESCRIPTION =
  'Vom Portal verwaltet: Leserechte für alle mit Projektzugang zu diesem Bereich. Wird bei jeder Anmeldung abgeglichen; manuelle Änderungen an den Mitgliedern werden überschrieben.';
const MAX_GROUP_NAME = 100;
const MAX_CLAIMED_SPACES = 500;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AUDIT_SOURCE = 'oidc_group_sync';

export type SsoGroupSyncResult = {
  /** Spaces whose access may have changed for the user (cache invalidation). */
  affectedSpaceIds: string[];
  /** Access lost through removed groups (realtime revocation after commit). */
  revoked: GroupAccess | null;
  /** Audit entries, written only after the transaction committed. */
  audit: AuditLogPayload[];
};

export function managedGroupExternalId(spaceId: string): string {
  return `${MANAGED_GROUP_PREFIX}${spaceId}`;
}

export function managedGroupName(
  space: Pick<SyncSpace, 'name' | 'slug'>,
): string {
  const base = (space.name?.trim() || space.slug).slice(
    0,
    MAX_GROUP_NAME - MANAGED_GROUP_SUFFIX.length,
  );
  return `${base}${MANAGED_GROUP_SUFFIX}`;
}

/**
 * Maps the `docmost_spaces` claim onto portal-managed reader groups
 * (B11 Teil C3). Runs only for providers with `groupSync = true`.
 *
 * - One managed group per space (isExternal, scimExternalId 'gvk-space:<id>'),
 *   member of the space as reader unless it already has another role there.
 * - The user is added to the groups of the claimed spaces and removed from
 *   managed groups of spaces no longer claimed. Other groups and direct space
 *   memberships are never touched; Docmost uses the highest role, so higher
 *   rights granted in Docmost survive.
 */
@Injectable()
export class SsoGroupSync {
  private readonly logger = new Logger(SsoGroupSync.name);

  constructor(
    private readonly repo: SsoGroupSyncRepo,
    private readonly groupUserService: GroupUserService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    @InjectKysely() private readonly db: KyselyDB,
    @Inject(AUDIT_SERVICE) private readonly auditService: IAuditService,
  ) {}

  /**
   * Space ids from the claim (deduplicated, UUIDs only), or null when the
   * claim is missing or not an array.
   */
  static readSpacesClaim(claims: SsoClaims): string[] | null {
    const value = claims?.[SPACES_CLAIM];
    if (!Array.isArray(value)) return null;
    const ids = value
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.trim().toLowerCase())
      .filter((v) => UUID_REGEX.test(v));
    return [...new Set(ids)].slice(0, MAX_CLAIMED_SPACES);
  }

  /** Signup gate: does the claim name at least one existing space of the workspace? */
  async hasAccessibleSpace(
    spaceIds: string[],
    workspaceId: string,
    trx?: KyselyTransaction,
  ): Promise<boolean> {
    const spaces = await this.repo.findSpaces(spaceIds, workspaceId, trx);
    return spaces.length > 0;
  }

  /** Login of an existing user: sync in its own transaction. */
  async apply(
    user: Pick<User, 'id' | 'workspaceId'>,
    claims: SsoClaims,
    provider: Pick<AuthProvider, 'id' | 'groupSync'>,
  ): Promise<void> {
    if (!provider.groupSync) return;

    const spaceIds = SsoGroupSync.readSpacesClaim(claims);
    if (spaceIds === null) {
      this.logger.warn(
        `provider ${provider.id} has group sync on but sent no "${SPACES_CLAIM}" claim for user ${user.id}; memberships left unchanged`,
      );
      return;
    }

    const result = await executeTx(this.db, (trx) =>
      this.syncInTransaction(user, spaceIds, trx),
    );
    await this.afterCommit(user, result);
  }

  async syncInTransaction(
    user: Pick<User, 'id' | 'workspaceId'>,
    spaceIds: string[],
    trx: KyselyTransaction,
  ): Promise<SsoGroupSyncResult> {
    const workspaceId = user.workspaceId;
    const audit: AuditLogPayload[] = [];

    const spaces = await this.repo.findSpaces(spaceIds, workspaceId, trx);
    if (spaces.length < spaceIds.length) {
      const known = new Set(spaces.map((sp) => sp.id));
      const missing = spaceIds.filter((id) => !known.has(id));
      this.logger.warn(
        `skipping ${missing.length} unknown or deleted space(s) for user ${user.id}: ${missing.slice(0, 20).join(', ')}`,
      );
    }

    const desired = new Map<
      string,
      { group: ManagedGroup; space: SyncSpace }
    >();
    for (const space of spaces) {
      const group = await this.ensureManagedGroup(
        space,
        workspaceId,
        trx,
        audit,
      );
      if (group) desired.set(group.id, { group, space });
    }

    const current = await this.repo.findManagedMemberships(
      user.id,
      workspaceId,
      MANAGED_GROUP_PREFIX,
      trx,
    );
    const currentIds = new Set(current.map((g) => g.id));
    // cheap to over-invalidate: covers a group (re)joining its space too
    const affectedSpaceIds = new Set<string>(
      [...desired.values()].map(({ space }) => space.id),
    );

    for (const [groupId, { group }] of desired) {
      if (currentIds.has(groupId)) continue;
      const added = await this.repo.addUserToGroupIfAbsent(
        user.id,
        groupId,
        trx,
      );
      if (!added) continue;
      audit.push({
        event: AuditEvent.GROUP_MEMBER_ADDED,
        resourceType: AuditResource.GROUP,
        resourceId: groupId,
        changes: { after: { userId: user.id } },
        metadata: { groupName: group.name, source: AUDIT_SOURCE },
      });
    }

    const toRemove = current.filter((g) => !desired.has(g.id));
    let revoked: GroupAccess | null = null;
    if (toRemove.length > 0) {
      revoked = await this.groupUserService.getGroupAccess(
        toRemove.map((g) => g.id),
        { trx },
      );
      for (const group of toRemove) {
        await this.repo.removeUserFromGroup(user.id, group.id, trx);
        audit.push({
          event: AuditEvent.GROUP_MEMBER_REMOVED,
          resourceType: AuditResource.GROUP,
          resourceId: group.id,
          changes: { before: { userId: user.id } },
          metadata: { groupName: group.name, source: AUDIT_SOURCE },
        });
      }
      // same cleanup as a manual removal from a group (core GroupUserService)
      await this.groupUserService.removeWatchersAndFavoritesWithoutAccess(
        [user.id],
        revoked.spaceIds,
        trx,
      );
      revoked.spaceIds.forEach((id) => affectedSpaceIds.add(id));
    }

    return { affectedSpaceIds: [...affectedSpaceIds], revoked, audit };
  }

  /** Call after the transaction committed; never throws. */
  async afterCommit(
    user: Pick<User, 'id'>,
    result: SsoGroupSyncResult,
  ): Promise<void> {
    for (const payload of result.audit) {
      this.auditService.log(payload);
    }

    // drop cached space roles so the change applies immediately
    for (const spaceId of result.affectedSpaceIds) {
      try {
        await this.cacheManager.del(CacheKey.SPACE_ROLES(user.id, spaceId));
      } catch (err) {
        this.logger.warn(
          `failed to invalidate space roles cache for ${user.id}/${spaceId}: ${(err as Error)?.message}`,
        );
      }
    }

    if (result.revoked) {
      try {
        await this.groupUserService.revokeRealtimeAccess(
          [user.id],
          result.revoked,
        );
      } catch (err) {
        this.logger.warn(
          `realtime revocation failed for user ${user.id}: ${(err as Error)?.message}`,
        );
      }
    }
  }

  /** Finds the managed group of a space by external id, creating it on demand. */
  private async ensureManagedGroup(
    space: SyncSpace,
    workspaceId: string,
    trx: KyselyTransaction,
    audit: AuditLogPayload[],
  ): Promise<ManagedGroup | undefined> {
    const externalId = managedGroupExternalId(space.id);
    let group = await this.repo.findGroupByExternalId(
      externalId,
      workspaceId,
      trx,
    );

    if (!group) {
      const baseName = managedGroupName(space);
      // the second name is only used if an unrelated group has the first one
      const names = [baseName, `${baseName} ${space.id.slice(0, 8)}`];
      for (const name of names) {
        const created = await this.repo.insertGroupIfAbsent(
          {
            name,
            description: MANAGED_GROUP_DESCRIPTION,
            scimExternalId: externalId,
            workspaceId,
          },
          trx,
        );
        if (created) {
          group = created;
          audit.push({
            event: AuditEvent.GROUP_CREATED,
            resourceType: AuditResource.GROUP,
            resourceId: created.id,
            changes: { after: { name: created.name } },
            metadata: { source: AUDIT_SOURCE, spaceId: space.id },
          });
          break;
        }
        // a concurrent login may have created it in the meantime
        group = await this.repo.findGroupByExternalId(
          externalId,
          workspaceId,
          trx,
        );
        if (group) break;
      }
    }

    if (!group) {
      this.logger.error(
        `could not create the managed group for space ${space.id} (name conflict)`,
      );
      return undefined;
    }

    const joined = await this.repo.addGroupToSpaceIfAbsent(
      group.id,
      space.id,
      SpaceRole.READER,
      trx,
    );
    if (joined) {
      audit.push({
        event: AuditEvent.SPACE_MEMBER_ADDED,
        resourceType: AuditResource.SPACE_MEMBER,
        resourceId: space.id,
        spaceId: space.id,
        changes: { after: { role: SpaceRole.READER } },
        metadata: {
          spaceId: space.id,
          spaceName: space.name,
          groupId: group.id,
          groupName: group.name,
          memberType: 'group',
          source: AUDIT_SOURCE,
        },
      });
    }
    return group;
  }
}

import { Injectable } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB, KyselyTransaction } from '@docmost/db/types/kysely.types';
import { dbOrTx } from '@docmost/db/utils';

export type SyncSpace = { id: string; name: string | null; slug: string };
export type ManagedGroup = { id: string; name: string; scimExternalId: string };

/**
 * Data access for the portal-managed space reader groups (B11 Teil C3).
 * All writes are idempotent (ON CONFLICT DO NOTHING) so that concurrent
 * logins never abort the surrounding transaction.
 */
@Injectable()
export class SsoGroupSyncRepo {
  constructor(@InjectKysely() private readonly db: KyselyDB) {}

  /** Existing, not deleted spaces of the workspace among the given ids. */
  async findSpaces(
    spaceIds: string[],
    workspaceId: string,
    trx?: KyselyTransaction,
  ): Promise<SyncSpace[]> {
    if (spaceIds.length === 0) return [];
    return dbOrTx(this.db, trx)
      .selectFrom('spaces')
      .select(['id', 'name', 'slug'])
      .where('id', 'in', spaceIds)
      .where('workspaceId', '=', workspaceId)
      .where('deletedAt', 'is', null)
      .execute();
  }

  async findGroupByExternalId(
    scimExternalId: string,
    workspaceId: string,
    trx?: KyselyTransaction,
  ): Promise<ManagedGroup | undefined> {
    return dbOrTx(this.db, trx)
      .selectFrom('groups')
      .select(['id', 'name', 'scimExternalId'])
      .where('workspaceId', '=', workspaceId)
      .where('scimExternalId', '=', scimExternalId)
      .executeTakeFirst();
  }

  /** Returns the new group, or undefined if a unique constraint (external id or name) hit. */
  async insertGroupIfAbsent(
    values: {
      name: string;
      description: string;
      scimExternalId: string;
      workspaceId: string;
    },
    trx?: KyselyTransaction,
  ): Promise<ManagedGroup | undefined> {
    return dbOrTx(this.db, trx)
      .insertInto('groups')
      .values({
        ...values,
        isDefault: false,
        isExternal: true,
        creatorId: null,
      })
      .onConflict((oc) => oc.doNothing())
      .returning(['id', 'name', 'scimExternalId'])
      .executeTakeFirst();
  }

  /** Adds the group to the space; an existing membership (any role) is kept. */
  async addGroupToSpaceIfAbsent(
    groupId: string,
    spaceId: string,
    role: string,
    trx?: KyselyTransaction,
  ): Promise<boolean> {
    const row = await dbOrTx(this.db, trx)
      .insertInto('spaceMembers')
      .values({ groupId, spaceId, role })
      .onConflict((oc) => oc.columns(['spaceId', 'groupId']).doNothing())
      .returning('id')
      .executeTakeFirst();
    return !!row;
  }

  /** The user's memberships in managed groups (external id with the given prefix). */
  async findManagedMemberships(
    userId: string,
    workspaceId: string,
    externalIdPrefix: string,
    trx?: KyselyTransaction,
  ): Promise<ManagedGroup[]> {
    return dbOrTx(this.db, trx)
      .selectFrom('groupUsers')
      .innerJoin('groups', 'groups.id', 'groupUsers.groupId')
      .select(['groups.id', 'groups.name', 'groups.scimExternalId'])
      .where('groupUsers.userId', '=', userId)
      .where('groups.workspaceId', '=', workspaceId)
      .where('groups.scimExternalId', 'like', `${externalIdPrefix}%`)
      .execute();
  }

  async addUserToGroupIfAbsent(
    userId: string,
    groupId: string,
    trx?: KyselyTransaction,
  ): Promise<boolean> {
    const row = await dbOrTx(this.db, trx)
      .insertInto('groupUsers')
      .values({ userId, groupId })
      .onConflict((oc) => oc.columns(['userId', 'groupId']).doNothing())
      .returning('id')
      .executeTakeFirst();
    return !!row;
  }

  async removeUserFromGroup(
    userId: string,
    groupId: string,
    trx?: KyselyTransaction,
  ): Promise<void> {
    await dbOrTx(this.db, trx)
      .deleteFrom('groupUsers')
      .where('userId', '=', userId)
      .where('groupId', '=', groupId)
      .execute();
  }
}

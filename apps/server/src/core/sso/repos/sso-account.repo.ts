import { Injectable } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB, KyselyTransaction } from '@docmost/db/types/kysely.types';
import { dbOrTx } from '@docmost/db/utils';
import { AuthAccount } from '@docmost/db/types/entity.types';
import { sql } from 'kysely';

/** Links between users and external identities (core auth_accounts table). */
@Injectable()
export class SsoAccountRepo {
  constructor(@InjectKysely() private readonly db: KyselyDB) {}

  /** The user linked to (provider, sub) in the workspace, if that user still exists. */
  async findUserIdBySubject(
    authProviderId: string,
    providerUserId: string,
    workspaceId: string,
    trx?: KyselyTransaction,
  ): Promise<string | undefined> {
    const row = await dbOrTx(this.db, trx)
      .selectFrom('authAccounts')
      .innerJoin('users', 'users.id', 'authAccounts.userId')
      .select('authAccounts.userId')
      .where('authAccounts.authProviderId', '=', authProviderId)
      .where('authAccounts.providerUserId', '=', providerUserId)
      .where('authAccounts.workspaceId', '=', workspaceId)
      .where('authAccounts.deletedAt', 'is', null)
      .where('users.workspaceId', '=', workspaceId)
      .orderBy('authAccounts.createdAt', 'asc')
      .executeTakeFirst();
    return row?.userId;
  }

  async findByUserAndProvider(
    userId: string,
    authProviderId: string,
    workspaceId: string,
    trx?: KyselyTransaction,
  ): Promise<AuthAccount | undefined> {
    return dbOrTx(this.db, trx)
      .selectFrom('authAccounts')
      .selectAll()
      .where('userId', '=', userId)
      .where('authProviderId', '=', authProviderId)
      .where('workspaceId', '=', workspaceId)
      .executeTakeFirst();
  }

  /**
   * Transaction-scoped advisory lock that serializes concurrent first logins
   * for the same key (released on commit/rollback).
   */
  async lockFirstLogin(key: string, trx: KyselyTransaction): Promise<void> {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`docmost-sso:${key}`}, 0))`.execute(
      trx,
    );
  }

  async insert(
    values: {
      userId: string;
      authProviderId: string;
      providerUserId: string;
      workspaceId: string;
    },
    trx?: KyselyTransaction,
  ): Promise<void> {
    await dbOrTx(this.db, trx)
      .insertInto('authAccounts')
      .values(values)
      .execute();
  }
}

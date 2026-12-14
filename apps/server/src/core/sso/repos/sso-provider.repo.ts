import { Injectable } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB, KyselyTransaction } from '@docmost/db/types/kysely.types';
import { dbOrTx } from '@docmost/db/utils';
import { AuthProvider } from '@docmost/db/types/entity.types';
import { OIDC_PROVIDER_TYPE } from '../sso.constants';

export type SsoProviderInsert = {
  name: string;
  oidcIssuer: string;
  oidcClientId: string;
  oidcClientSecret: string | null;
  isEnabled: boolean;
  allowSignup: boolean;
  groupSync: boolean;
  creatorId: string;
  workspaceId: string;
};

export type SsoProviderUpdate = Partial<
  Pick<
    AuthProvider,
    | 'name'
    | 'oidcIssuer'
    | 'oidcClientId'
    | 'oidcClientSecret'
    | 'isEnabled'
    | 'allowSignup'
    | 'groupSync'
  >
>;

/** OIDC rows of the core auth_providers table (other types are ignored). */
@Injectable()
export class SsoProviderRepo {
  constructor(@InjectKysely() private readonly db: KyselyDB) {}

  async findOidcById(
    providerId: string,
    workspaceId: string,
    trx?: KyselyTransaction,
  ): Promise<AuthProvider | undefined> {
    return dbOrTx(this.db, trx)
      .selectFrom('authProviders')
      .selectAll()
      .where('id', '=', providerId)
      .where('workspaceId', '=', workspaceId)
      .where('type', '=', OIDC_PROVIDER_TYPE)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();
  }

  async listOidc(workspaceId: string): Promise<AuthProvider[]> {
    return this.db
      .selectFrom('authProviders')
      .selectAll()
      .where('workspaceId', '=', workspaceId)
      .where('type', '=', OIDC_PROVIDER_TYPE)
      .where('deletedAt', 'is', null)
      .orderBy('createdAt', 'asc')
      .execute();
  }

  async insert(values: SsoProviderInsert): Promise<AuthProvider> {
    return this.db
      .insertInto('authProviders')
      .values({ ...values, type: OIDC_PROVIDER_TYPE })
      .returningAll()
      .executeTakeFirst();
  }

  async update(
    providerId: string,
    workspaceId: string,
    values: SsoProviderUpdate,
  ): Promise<AuthProvider | undefined> {
    return this.db
      .updateTable('authProviders')
      .set({ ...values, updatedAt: new Date() })
      .where('id', '=', providerId)
      .where('workspaceId', '=', workspaceId)
      .where('type', '=', OIDC_PROVIDER_TYPE)
      .returningAll()
      .executeTakeFirst();
  }

  /** Hard delete; auth_accounts linked to the provider cascade. */
  async delete(providerId: string, workspaceId: string): Promise<void> {
    await this.db
      .deleteFrom('authProviders')
      .where('id', '=', providerId)
      .where('workspaceId', '=', workspaceId)
      .where('type', '=', OIDC_PROVIDER_TYPE)
      .execute();
  }

  async countEnabled(workspaceId: string): Promise<number> {
    const row = await this.db
      .selectFrom('authProviders')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('workspaceId', '=', workspaceId)
      .where('isEnabled', '=', true)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();
    return Number(row?.count ?? 0);
  }
}

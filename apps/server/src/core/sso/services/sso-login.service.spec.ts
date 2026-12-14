import { BadRequestException } from '@nestjs/common';
import {
  extractIdentity,
  SsoIdentity,
  SsoLoginService,
} from './sso-login.service';
import { SsoErrorCode, SsoLoginError } from '../sso.constants';

const WS = 'ws-1';
const PROVIDER = 'prov-1';

function makeProvider(overrides: Record<string, any> = {}) {
  return {
    id: PROVIDER,
    workspaceId: WS,
    type: 'oidc',
    isEnabled: true,
    allowSignup: false,
    groupSync: false,
    ...overrides,
  } as any;
}

function makeWorkspace(overrides: Record<string, any> = {}) {
  return {
    id: WS,
    emailDomains: [],
    settings: { defaultLocale: 'de-DE', defaultPageEditMode: 'read' },
    ...overrides,
  } as any;
}

function makeUser(overrides: Record<string, any> = {}) {
  return {
    id: 'user-1',
    name: 'Max Muster',
    email: 'max@gevekom.de',
    role: 'member',
    workspaceId: WS,
    emailVerifiedAt: new Date(),
    deactivatedAt: null,
    deletedAt: null,
    ...overrides,
  } as any;
}

const identity = (overrides: Partial<SsoIdentity> = {}): SsoIdentity => ({
  sub: 'T1_42',
  email: 'max@gevekom.de',
  name: 'Max Muster',
  ...overrides,
});

async function expectSsoError(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toBeInstanceOf(SsoLoginError);
  await expect(promise).rejects.toMatchObject({ code });
}

describe('SsoLoginService.resolveUser', () => {
  let accountRepo: any;
  let userRepo: any;
  let groupUserRepo: any;
  let workspaceService: any;
  let seatService: any;
  let groupSync: any;
  let db: any;
  let audit: any;
  let service: SsoLoginService;
  const trx = { trx: true };

  beforeEach(() => {
    accountRepo = {
      findUserIdBySubject: jest.fn().mockResolvedValue(undefined),
      findByUserAndProvider: jest.fn().mockResolvedValue(undefined),
      insert: jest.fn().mockResolvedValue(undefined),
      lockFirstLogin: jest.fn().mockResolvedValue(undefined),
    };
    userRepo = {
      findById: jest.fn(),
      findByEmail: jest.fn().mockResolvedValue(undefined),
      insertUser: jest.fn(async (u) =>
        makeUser({ id: 'new-user', ...u, password: undefined }),
      ),
      updateUser: jest.fn().mockResolvedValue(undefined),
    };
    groupUserRepo = { addUserToDefaultGroup: jest.fn() };
    workspaceService = { addUserToWorkspace: jest.fn() };
    seatService = {
      assertSeatForNewMember: jest.fn().mockResolvedValue(undefined),
    };
    groupSync = {
      apply: jest.fn().mockResolvedValue(undefined),
      hasAccessibleSpace: jest.fn().mockResolvedValue(true),
      syncInTransaction: jest.fn().mockResolvedValue({
        affectedSpaceIds: [],
        revoked: null,
        audit: [],
      }),
      afterCommit: jest.fn().mockResolvedValue(undefined),
    };
    db = { transaction: () => ({ execute: (cb: any) => cb(trx) }) };
    audit = { log: jest.fn(), setActorId: jest.fn() };
    service = new SsoLoginService(
      accountRepo,
      userRepo,
      groupUserRepo,
      workspaceService,
      seatService,
      groupSync,
      db,
      audit,
    );
  });

  describe('existing link by sub', () => {
    it('logs in the linked user without touching e-mail lookup', async () => {
      const user = makeUser();
      accountRepo.findUserIdBySubject.mockResolvedValue(user.id);
      userRepo.findById.mockResolvedValue(user);

      const result = await service.resolveUser(
        makeProvider(),
        makeWorkspace(),
        identity(),
        { sub: 'T1_42' },
      );

      expect(result).toEqual(user);
      expect(accountRepo.findUserIdBySubject).toHaveBeenCalledWith(
        PROVIDER,
        'T1_42',
        WS,
        undefined,
      );
      expect(accountRepo.lockFirstLogin).not.toHaveBeenCalled();
      expect(userRepo.findByEmail).not.toHaveBeenCalled();
      expect(accountRepo.insert).not.toHaveBeenCalled();
      expect(userRepo.updateUser).not.toHaveBeenCalled();
      expect(groupSync.apply).toHaveBeenCalledWith(
        user,
        { sub: 'T1_42' },
        expect.objectContaining({ id: PROVIDER }),
      );
    });

    it('works without an email claim once linked', async () => {
      const user = makeUser();
      accountRepo.findUserIdBySubject.mockResolvedValue(user.id);
      userRepo.findById.mockResolvedValue(user);
      await expect(
        service.resolveUser(
          makeProvider(),
          makeWorkspace(),
          identity({ email: null, name: null }),
          {},
        ),
      ).resolves.toEqual(user);
    });

    it('rejects a deactivated linked user', async () => {
      accountRepo.findUserIdBySubject.mockResolvedValue('user-1');
      userRepo.findById.mockResolvedValue(
        makeUser({ deactivatedAt: new Date() }),
      );
      const p = service.resolveUser(
        makeProvider(),
        makeWorkspace(),
        identity(),
        {},
      );
      await expectSsoError(p, SsoErrorCode.ACCOUNT_DEACTIVATED);
      await expect(p).rejects.toMatchObject({ userId: 'user-1' });
    });

    it('rejects a deleted linked user', async () => {
      accountRepo.findUserIdBySubject.mockResolvedValue('user-1');
      userRepo.findById.mockResolvedValue(makeUser({ deletedAt: new Date() }));
      await expectSsoError(
        service.resolveUser(makeProvider(), makeWorkspace(), identity(), {}),
        SsoErrorCode.ACCOUNT_DEACTIVATED,
      );
    });

    it('falls through to e-mail lookup when the linked user vanished', async () => {
      accountRepo.findUserIdBySubject.mockResolvedValue('gone');
      userRepo.findById.mockResolvedValue(undefined);
      const user = makeUser();
      userRepo.findByEmail.mockResolvedValueOnce(user).mockResolvedValue(user);
      await expect(
        service.resolveUser(makeProvider(), makeWorkspace(), identity(), {}),
      ).resolves.toEqual(user);
      expect(accountRepo.insert).toHaveBeenCalled();
    });
  });

  describe('one-time link by e-mail', () => {
    it('links an existing unlinked user and audits it', async () => {
      const user = makeUser({ emailVerifiedAt: null });
      userRepo.findByEmail.mockResolvedValue(user);

      const result = await service.resolveUser(
        makeProvider(),
        makeWorkspace(),
        identity(),
        {},
      );

      expect(result.id).toBe('user-1');
      expect(accountRepo.findByUserAndProvider).toHaveBeenCalledWith(
        'user-1',
        PROVIDER,
        WS,
        trx,
      );
      expect(accountRepo.insert).toHaveBeenCalledWith(
        {
          userId: 'user-1',
          authProviderId: PROVIDER,
          providerUserId: 'T1_42',
          workspaceId: WS,
        },
        trx,
      );
      expect(userRepo.updateUser).toHaveBeenCalledWith(
        { emailVerifiedAt: expect.any(Date) },
        'user-1',
        WS,
        trx,
      );
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'user.updated',
          metadata: expect.objectContaining({
            source: 'oidc',
            ssoLinked: true,
          }),
        }),
      );
      expect(userRepo.insertUser).not.toHaveBeenCalled();
    });

    it('does not re-verify an already verified e-mail', async () => {
      userRepo.findByEmail.mockResolvedValue(makeUser());
      await service.resolveUser(
        makeProvider(),
        makeWorkspace(),
        identity(),
        {},
      );
      expect(userRepo.updateUser).not.toHaveBeenCalled();
    });

    it('refuses when the user is already linked to another sub (identity_mismatch)', async () => {
      userRepo.findByEmail.mockResolvedValue(makeUser());
      accountRepo.findByUserAndProvider.mockResolvedValue({
        userId: 'user-1',
        providerUserId: 'T1_OTHER',
      });
      const p = service.resolveUser(
        makeProvider(),
        makeWorkspace(),
        identity(),
        {},
      );
      await expectSsoError(p, SsoErrorCode.IDENTITY_MISMATCH);
      expect(accountRepo.insert).not.toHaveBeenCalled();
    });

    it('rethrows other insert errors', async () => {
      userRepo.findByEmail.mockResolvedValue(makeUser());
      accountRepo.insert.mockRejectedValue(new Error('db down'));
      await expect(
        service.resolveUser(makeProvider(), makeWorkspace(), identity(), {}),
      ).rejects.toThrow('db down');
    });

    it('does not link a deactivated user', async () => {
      userRepo.findByEmail.mockResolvedValue(
        makeUser({ deactivatedAt: new Date() }),
      );
      await expectSsoError(
        service.resolveUser(makeProvider(), makeWorkspace(), identity(), {}),
        SsoErrorCode.ACCOUNT_DEACTIVATED,
      );
      expect(accountRepo.insert).not.toHaveBeenCalled();
    });

    it('needs an e-mail when no link exists', async () => {
      await expectSsoError(
        service.resolveUser(
          makeProvider(),
          makeWorkspace(),
          identity({ email: null }),
          {},
        ),
        SsoErrorCode.EMAIL_MISSING,
      );
    });

    it('links regardless of the allowlist (existing members)', async () => {
      userRepo.findByEmail.mockResolvedValue(
        makeUser({ email: 'x@other.org' }),
      );
      await expect(
        service.resolveUser(
          makeProvider(),
          makeWorkspace({ emailDomains: ['gevekom.de'] }),
          identity({ email: 'x@other.org' }),
          {},
        ),
      ).resolves.toBeDefined();
    });
  });

  describe('signup', () => {
    it('is refused when signup is disabled', async () => {
      await expectSsoError(
        service.resolveUser(
          makeProvider({ allowSignup: false }),
          makeWorkspace(),
          identity(),
          {},
        ),
        SsoErrorCode.SIGNUP_DISABLED,
      );
      expect(userRepo.insertUser).not.toHaveBeenCalled();
    });

    it('creates a verified member with an unusable password, locale and link', async () => {
      const result = await service.resolveUser(
        makeProvider({ allowSignup: true }),
        makeWorkspace(),
        identity(),
        {},
      );

      expect(result.id).toBe('new-user');
      const [values, passedTrx, opts] = userRepo.insertUser.mock.calls[0];
      expect(values).toMatchObject({
        name: 'Max Muster',
        email: 'max@gevekom.de',
        role: 'member',
        workspaceId: WS,
        hasGeneratedPassword: true,
        emailVerifiedAt: expect.any(Date),
      });
      expect(typeof values.password).toBe('string');
      expect(values.password.length).toBeGreaterThanOrEqual(40);
      expect(passedTrx).toBe(trx);
      expect(opts).toEqual({ pageEditMode: 'read', locale: 'de-DE' });
      expect(workspaceService.addUserToWorkspace).toHaveBeenCalledWith(
        'new-user',
        WS,
        'member',
        trx,
      );
      expect(groupUserRepo.addUserToDefaultGroup).toHaveBeenCalledWith(
        'new-user',
        WS,
        trx,
      );
      expect(accountRepo.insert).toHaveBeenCalledWith(
        {
          userId: 'new-user',
          authProviderId: PROVIDER,
          providerUserId: 'T1_42',
          workspaceId: WS,
        },
        trx,
      );
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'user.created',
          metadata: expect.objectContaining({ source: 'oidc' }),
        }),
      );
    });

    it('generates a different password for every signup', async () => {
      await service.resolveUser(
        makeProvider({ allowSignup: true }),
        makeWorkspace(),
        identity(),
        {},
      );
      await service.resolveUser(
        makeProvider({ allowSignup: true }),
        makeWorkspace(),
        identity({ sub: 'T1_43' }),
        {},
      );
      expect(userRepo.insertUser.mock.calls[0][0].password).not.toBe(
        userRepo.insertUser.mock.calls[1][0].password,
      );
    });

    it('omits the name when the IdP sends none', async () => {
      await service.resolveUser(
        makeProvider({ allowSignup: true }),
        makeWorkspace(),
        identity({ name: null }),
        {},
      );
      expect(userRepo.insertUser.mock.calls[0][0].name).toBeUndefined();
    });

    it.each([
      [['gevekom.de'], 'max@gevekom.de', true],
      [['GEVEKOM.DE'], 'max@gevekom.de', true],
      [['svntn.ai', 'max@gevekom.de'], 'max@gevekom.de', true],
      [['svntn.ai', 'MAX@gevekom.de'], 'max@gevekom.de', true],
      [['svntn.ai', 'other@gevekom.de'], 'max@gevekom.de', false],
      [['svntn.ai'], 'max@gevekom.de', false],
      [['gevekom.de'], 'max@sub.gevekom.de', false],
    ])(
      'allowlist %p for %s -> allowed=%p',
      async (emailDomains, email, allowed) => {
        const p = service.resolveUser(
          makeProvider({ allowSignup: true }),
          makeWorkspace({ emailDomains }),
          identity({ email }),
          {},
        );
        if (allowed) {
          await expect(p).resolves.toBeDefined();
        } else {
          await expectSsoError(p, SsoErrorCode.EMAIL_DOMAIN_NOT_ALLOWED);
          expect(userRepo.insertUser).not.toHaveBeenCalled();
        }
      },
    );

    it('maps a missing seat to signup_disabled', async () => {
      seatService.assertSeatForNewMember.mockRejectedValue(
        new BadRequestException('no seats'),
      );
      await expectSsoError(
        service.resolveUser(
          makeProvider({ allowSignup: true }),
          makeWorkspace(),
          identity(),
          {},
        ),
        SsoErrorCode.SIGNUP_DISABLED,
      );
    });
  });

  describe('profile sync', () => {
    beforeEach(() => {
      accountRepo.findUserIdBySubject.mockResolvedValue('user-1');
    });

    it('updates the name', async () => {
      userRepo.findById.mockResolvedValue(makeUser({ name: 'Old' }));
      const result = await service.resolveUser(
        makeProvider(),
        makeWorkspace(),
        identity(),
        {},
      );
      expect(userRepo.updateUser).toHaveBeenCalledWith(
        { name: 'Max Muster' },
        'user-1',
        WS,
      );
      expect(result.name).toBe('Max Muster');
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'user.updated',
          changes: { before: { name: 'Old' }, after: { name: 'Max Muster' } },
        }),
      );
    });

    it('updates the e-mail when it is free', async () => {
      userRepo.findById.mockResolvedValue(
        makeUser({ email: 'old@gevekom.de' }),
      );
      userRepo.findByEmail.mockResolvedValue(undefined);
      const result = await service.resolveUser(
        makeProvider(),
        makeWorkspace(),
        identity(),
        {},
      );
      expect(userRepo.updateUser).toHaveBeenCalledWith(
        { email: 'max@gevekom.de' },
        'user-1',
        WS,
      );
      expect(result.email).toBe('max@gevekom.de');
    });

    it('keeps the e-mail when another user has it', async () => {
      userRepo.findById.mockResolvedValue(
        makeUser({ email: 'old@gevekom.de' }),
      );
      userRepo.findByEmail.mockResolvedValue(makeUser({ id: 'someone-else' }));
      const result = await service.resolveUser(
        makeProvider(),
        makeWorkspace(),
        identity(),
        {},
      );
      expect(userRepo.updateUser).not.toHaveBeenCalled();
      expect(result.email).toBe('old@gevekom.de');
    });

    it('treats a case-only difference as unchanged', async () => {
      userRepo.findById.mockResolvedValue(
        makeUser({ email: 'MAX@gevekom.de' }),
      );
      await service.resolveUser(
        makeProvider(),
        makeWorkspace(),
        identity(),
        {},
      );
      expect(userRepo.findByEmail).not.toHaveBeenCalled();
      expect(userRepo.updateUser).not.toHaveBeenCalled();
    });

    it('skips the e-mail when the holder is the user itself (race)', async () => {
      userRepo.findById.mockResolvedValue(
        makeUser({ email: 'old@gevekom.de', name: 'Max Muster' }),
      );
      userRepo.findByEmail.mockResolvedValue(makeUser({ id: 'user-1' }));
      await service.resolveUser(
        makeProvider(),
        makeWorkspace(),
        identity(),
        {},
      );
      expect(userRepo.updateUser).not.toHaveBeenCalled();
    });

    it('swallows a unique violation during sync', async () => {
      const user = makeUser({ email: 'old@gevekom.de' });
      userRepo.findById.mockResolvedValue(user);
      userRepo.updateUser.mockRejectedValue(
        Object.assign(new Error('dup'), { code: '23505' }),
      );
      await expect(
        service.resolveUser(makeProvider(), makeWorkspace(), identity(), {}),
      ).resolves.toEqual(user);
    });

    it('rethrows other sync errors', async () => {
      userRepo.findById.mockResolvedValue(makeUser({ name: 'Old' }));
      userRepo.updateUser.mockRejectedValue(new Error('db down'));
      await expect(
        service.resolveUser(makeProvider(), makeWorkspace(), identity(), {}),
      ).rejects.toThrow('db down');
    });
  });

  describe('concurrent first logins', () => {
    const dup = () =>
      Object.assign(new Error('duplicate key'), {
        code: '23505',
        constraint: 'users_email_workspace_id_unique',
      });

    it('locks sub, then e-mail, inside the transaction before any write', async () => {
      await service.resolveUser(
        makeProvider({ allowSignup: true }),
        makeWorkspace(),
        identity({ email: 'Max@Gevekom.de' }),
        {},
      );
      expect(accountRepo.lockFirstLogin.mock.calls).toEqual([
        [`sub:${PROVIDER}:T1_42`, trx],
        [`email:${WS}:max@gevekom.de`, trx],
      ]);
      const lockOrder = accountRepo.lockFirstLogin.mock.invocationCallOrder;
      expect(lockOrder[1]).toBeLessThan(
        userRepo.insertUser.mock.invocationCallOrder[0],
      );
      // lookups repeated under the lock, inside the transaction
      expect(accountRepo.findUserIdBySubject).toHaveBeenLastCalledWith(
        PROVIDER,
        'T1_42',
        WS,
        trx,
      );
      expect(userRepo.findByEmail).toHaveBeenCalledWith('Max@Gevekom.de', WS, {
        trx,
      });
    });

    it('loser of a same-sub race finds the winner under the lock and continues', async () => {
      const winner = makeUser({ id: 'winner' });
      accountRepo.findUserIdBySubject
        .mockResolvedValueOnce(undefined) // fast path, before the lock
        .mockResolvedValueOnce('winner'); // under the lock
      userRepo.findById.mockResolvedValue(winner);

      const result = await service.resolveUser(
        makeProvider({ allowSignup: true }),
        makeWorkspace(),
        identity(),
        {},
      );
      expect(result.id).toBe('winner');
      expect(userRepo.insertUser).not.toHaveBeenCalled();
      expect(accountRepo.insert).not.toHaveBeenCalled();
      expect(accountRepo.lockFirstLogin).toHaveBeenCalledTimes(1);
      expect(audit.log).not.toHaveBeenCalledWith(
        expect.objectContaining({ event: 'user.created' }),
      );
      // treated as an existing user
      expect(groupSync.apply).toHaveBeenCalled();
    });

    it('a concurrent signup with another sub for the same e-mail ends in identity_mismatch', async () => {
      userRepo.findByEmail.mockResolvedValue(makeUser({ id: 'winner' }));
      accountRepo.findByUserAndProvider.mockResolvedValue({
        userId: 'winner',
        providerUserId: 'T1_OTHER',
      });
      await expectSsoError(
        service.resolveUser(
          makeProvider({ allowSignup: true }),
          makeWorkspace(),
          identity(),
          {},
        ),
        SsoErrorCode.IDENTITY_MISMATCH,
      );
      expect(userRepo.insertUser).not.toHaveBeenCalled();
    });

    it('retries once after a unique violation and continues as existing user', async () => {
      const other = makeUser({ id: 'created-elsewhere' });
      userRepo.insertUser.mockRejectedValueOnce(dup());
      // second attempt: the user now exists (e.g. invitation accepted meanwhile)
      userRepo.findByEmail
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(other)
        .mockResolvedValue(other);

      const result = await service.resolveUser(
        makeProvider({ allowSignup: true }),
        makeWorkspace(),
        identity(),
        {},
      );
      expect(result.id).toBe('created-elsewhere');
      expect(userRepo.insertUser).toHaveBeenCalledTimes(1);
      expect(accountRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'created-elsewhere' }),
        trx,
      );
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'user.updated',
          metadata: expect.objectContaining({ ssoLinked: true }),
        }),
      );
      expect(audit.log).not.toHaveBeenCalledWith(
        expect.objectContaining({ event: 'user.created' }),
      );
    });

    it('a link race (auth_accounts unique) retries and resolves by sub', async () => {
      const user = makeUser();
      userRepo.findByEmail.mockResolvedValue(user);
      accountRepo.insert.mockRejectedValueOnce(
        Object.assign(dup(), {
          constraint: 'auth_accounts_user_id_auth_provider_id_unique',
        }),
      );
      accountRepo.findUserIdBySubject
        .mockResolvedValueOnce(undefined) // fast path
        .mockResolvedValueOnce(undefined) // attempt 1 under lock
        .mockResolvedValueOnce('user-1'); // attempt 2 under lock
      userRepo.findById.mockResolvedValue(user);

      await expect(
        service.resolveUser(makeProvider(), makeWorkspace(), identity(), {}),
      ).resolves.toMatchObject({ id: 'user-1' });
      expect(accountRepo.insert).toHaveBeenCalledTimes(1);
    });

    it('gives up after the second unique violation', async () => {
      userRepo.insertUser.mockRejectedValue(dup());
      await expect(
        service.resolveUser(
          makeProvider({ allowSignup: true }),
          makeWorkspace(),
          identity(),
          {},
        ),
      ).rejects.toMatchObject({ code: '23505' });
      expect(userRepo.insertUser).toHaveBeenCalledTimes(2);
    });

    it('does not retry decision errors', async () => {
      await expectSsoError(
        service.resolveUser(makeProvider(), makeWorkspace(), identity(), {}),
        SsoErrorCode.SIGNUP_DISABLED,
      );
      expect(accountRepo.lockFirstLogin).toHaveBeenCalledTimes(2);
    });
  });

  describe('group sync (Teil C3)', () => {
    const S1 = '0190a1b2-0000-7000-8000-000000000001';
    const syncProvider = (o: Record<string, any> = {}) =>
      makeProvider({ groupSync: true, allowSignup: true, ...o });

    it('signup syncs the claimed spaces inside the signup transaction', async () => {
      const claims = { sub: 'T1_42', docmost_spaces: [S1] };
      const result = await service.resolveUser(
        syncProvider(),
        makeWorkspace(),
        identity(),
        claims,
      );
      expect(groupSync.hasAccessibleSpace).toHaveBeenCalledWith([S1], WS, trx);
      expect(groupSync.syncInTransaction).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'new-user' }),
        [S1],
        trx,
      );
      expect(groupSync.afterCommit).toHaveBeenCalledWith(
        expect.objectContaining({ id: result.id }),
        expect.objectContaining({ affectedSpaceIds: [] }),
      );
      // not synced a second time
      expect(groupSync.apply).not.toHaveBeenCalled();
    });

    it.each([
      ['empty claim', { docmost_spaces: [] }],
      ['missing claim', {}],
      ['claim not an array', { docmost_spaces: S1 }],
      ['only invalid entries', { docmost_spaces: ['x', 1] }],
    ])('%s: no signup (no_space_access)', async (_label, claims) => {
      await expectSsoError(
        service.resolveUser(
          syncProvider(),
          makeWorkspace(),
          identity(),
          claims,
        ),
        SsoErrorCode.NO_SPACE_ACCESS,
      );
      expect(userRepo.insertUser).not.toHaveBeenCalled();
      expect(groupSync.syncInTransaction).not.toHaveBeenCalled();
    });

    it('no signup when no claimed space exists in the workspace', async () => {
      groupSync.hasAccessibleSpace.mockResolvedValue(false);
      await expectSsoError(
        service.resolveUser(syncProvider(), makeWorkspace(), identity(), {
          docmost_spaces: [S1],
        }),
        SsoErrorCode.NO_SPACE_ACCESS,
      );
      expect(userRepo.insertUser).not.toHaveBeenCalled();
    });

    it('signup_disabled still wins over the space check', async () => {
      await expectSsoError(
        service.resolveUser(
          syncProvider({ allowSignup: false }),
          makeWorkspace(),
          identity(),
          {},
        ),
        SsoErrorCode.SIGNUP_DISABLED,
      );
    });

    it('does not sync on signup without group sync', async () => {
      await service.resolveUser(
        makeProvider({ allowSignup: true }),
        makeWorkspace(),
        identity(),
        { docmost_spaces: [] },
      );
      expect(groupSync.hasAccessibleSpace).not.toHaveBeenCalled();
      expect(groupSync.syncInTransaction).not.toHaveBeenCalled();
      expect(groupSync.afterCommit).not.toHaveBeenCalled();
    });

    it.each([
      ['empty claim', { docmost_spaces: [] }],
      ['missing claim', {}],
    ])(
      'existing user (by sub) with %s logs in and is synced via apply',
      async (_l, claims) => {
        accountRepo.findUserIdBySubject.mockResolvedValue('user-1');
        userRepo.findById.mockResolvedValue(makeUser());
        const provider = syncProvider();
        await expect(
          service.resolveUser(provider, makeWorkspace(), identity(), claims),
        ).resolves.toMatchObject({ id: 'user-1' });
        expect(groupSync.apply).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'user-1' }),
          claims,
          provider,
        );
        expect(groupSync.hasAccessibleSpace).not.toHaveBeenCalled();
      },
    );

    it('linking by e-mail counts as existing user', async () => {
      userRepo.findByEmail.mockResolvedValue(makeUser());
      await expect(
        service.resolveUser(syncProvider(), makeWorkspace(), identity(), {
          docmost_spaces: [],
        }),
      ).resolves.toMatchObject({ id: 'user-1' });
      expect(accountRepo.insert).toHaveBeenCalled();
      expect(groupSync.apply).toHaveBeenCalled();
      expect(userRepo.insertUser).not.toHaveBeenCalled();
    });

    it('a deactivated user is refused before any sync', async () => {
      accountRepo.findUserIdBySubject.mockResolvedValue('user-1');
      userRepo.findById.mockResolvedValue(
        makeUser({ deactivatedAt: new Date() }),
      );
      await expectSsoError(
        service.resolveUser(syncProvider(), makeWorkspace(), identity(), {
          docmost_spaces: [S1],
        }),
        SsoErrorCode.ACCOUNT_DEACTIVATED,
      );
      expect(groupSync.apply).not.toHaveBeenCalled();
    });
  });
});

describe('extractIdentity', () => {
  it('reads sub, lower-cased email and name', () => {
    expect(
      extractIdentity({
        sub: ' T1_42 ',
        email: ' Max@Gevekom.DE ',
        name: 'Max',
      }),
    ).toEqual({ sub: 'T1_42', email: 'max@gevekom.de', name: 'Max' });
  });

  it('builds the name from given/family name, then preferred_username', () => {
    expect(
      extractIdentity({ sub: 's', given_name: 'Max', family_name: 'Muster' })
        .name,
    ).toBe('Max Muster');
    expect(extractIdentity({ sub: 's', family_name: 'Muster' }).name).toBe(
      'Muster',
    );
    expect(extractIdentity({ sub: 's', preferred_username: 'max' }).name).toBe(
      'max',
    );
    expect(extractIdentity({ sub: 's' }).name).toBeNull();
  });

  it('truncates very long names', () => {
    expect(
      extractIdentity({ sub: 's', name: 'x'.repeat(500) }).name,
    ).toHaveLength(100);
  });

  it.each([
    [{ sub: 's' }],
    [{ sub: 's', email: 42 }],
    [{ sub: 's', email: '   ' }],
    [{ sub: 's', email: 'not-an-email' }],
    [{ sub: 's', email: 'a b@c.de' }],
    [{ sub: 's', email: 'max@localhost' }],
    [{ sub: 's', email: 'x'.repeat(250) + '@a.de' }],
  ])('treats %p as having no usable email', (claims) => {
    expect(extractIdentity(claims as any).email).toBeNull();
  });

  it.each([[{}], [{ sub: '' }], [{ sub: 42 }], [{ sub: 'x'.repeat(256) }]])(
    'rejects claims without usable sub %p',
    (claims) => {
      expect(() => extractIdentity(claims as any)).toThrow(SsoLoginError);
      try {
        extractIdentity(claims as any);
      } catch (err) {
        expect((err as SsoLoginError).code).toBe(SsoErrorCode.IDP_ERROR);
      }
    },
  );
});

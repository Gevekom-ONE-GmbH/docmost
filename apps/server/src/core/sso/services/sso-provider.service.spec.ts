import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SsoProviderService } from './sso-provider.service';
import { decryptSecret, encryptSecret } from '../utils/sso-crypto.util';

const APP_SECRET = 'y'.repeat(40);
const PROVIDER_ID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

describe('SsoProviderService', () => {
  let repo: any;
  let oidcClient: any;
  let env: any;
  let domainService: any;
  let audit: any;
  let service: SsoProviderService;
  const workspace = {
    id: 'ws-1',
    hostname: 'wiki.example.com',
    enforceSso: false,
  } as any;
  const user = { id: 'admin-1', role: 'admin' } as any;
  const created = new Date('2026-12-01T00:00:00Z');

  const row = (overrides: Record<string, any> = {}) => ({
    id: PROVIDER_ID,
    name: 'Anmeldedienst',
    type: 'oidc',
    oidcIssuer: 'https://auth.example.com',
    oidcClientId: 'docmost',
    oidcClientSecret: encryptSecret('top-secret', APP_SECRET),
    isEnabled: true,
    allowSignup: false,
    groupSync: false,
    workspaceId: 'ws-1',
    createdAt: created,
    updatedAt: created,
    deletedAt: null,
    ...overrides,
  });

  beforeEach(() => {
    repo = {
      findOidcById: jest.fn().mockResolvedValue(row()),
      listOidc: jest.fn().mockResolvedValue([row()]),
      insert: jest.fn(async (v) => row({ ...v })),
      update: jest.fn(async (_id, _ws, v) => row({ ...v })),
      delete: jest.fn(),
      countEnabled: jest.fn().mockResolvedValue(0),
    };
    oidcClient = { invalidate: jest.fn() };
    env = { getAppSecret: () => APP_SECRET, getNodeEnv: () => 'production' };
    domainService = {
      getWorkspaceUrl: jest.fn().mockReturnValue('https://wiki.example.com'),
    };
    audit = { log: jest.fn() };
    service = new SsoProviderService(
      repo,
      oidcClient,
      env,
      domainService,
      audit,
    );
  });

  it('builds the callback URL from the workspace URL', () => {
    expect(service.getCallbackUrl(workspace, PROVIDER_ID)).toBe(
      `https://wiki.example.com/api/sso/oidc/${PROVIDER_ID}/callback`,
    );
    expect(domainService.getWorkspaceUrl).toHaveBeenCalledWith(workspace);
  });

  it('lists providers in the client shape without the secret', async () => {
    const [dto] = await service.list(workspace);
    expect(dto).toEqual({
      id: PROVIDER_ID,
      name: 'Anmeldedienst',
      type: 'oidc',
      oidcIssuer: 'https://auth.example.com',
      oidcClientId: 'docmost',
      hasSecret: true,
      isEnabled: true,
      allowSignup: false,
      groupSync: false,
      daemonAutoLogin: false,
      callbackUrl: `https://wiki.example.com/api/sso/oidc/${PROVIDER_ID}/callback`,
      createdAt: created,
      updatedAt: created,
    });
    expect(JSON.stringify(dto)).not.toContain('v1:');
    expect(repo.listOidc).toHaveBeenCalledWith('ws-1');
  });

  describe('findLoginProvider', () => {
    it('returns an enabled provider of the workspace', async () => {
      await expect(
        service.findLoginProvider(PROVIDER_ID, workspace),
      ).resolves.toMatchObject({ id: PROVIDER_ID });
      expect(repo.findOidcById).toHaveBeenCalledWith(PROVIDER_ID, 'ws-1');
    });

    it.each([
      ['not a uuid', 'abc', row()],
      ['non-string', 42, row()],
      ['missing', PROVIDER_ID, undefined],
      ['disabled', PROVIDER_ID, row({ isEnabled: false })],
      ['other workspace', PROVIDER_ID, row({ workspaceId: 'ws-2' })],
      ['no issuer', PROVIDER_ID, row({ oidcIssuer: null })],
      ['no client id', PROVIDER_ID, row({ oidcClientId: null })],
    ])('returns undefined when %s', async (_label, id, found) => {
      repo.findOidcById.mockResolvedValue(found);
      await expect(
        service.findLoginProvider(id as any, workspace),
      ).resolves.toBeUndefined();
    });
  });

  describe('create', () => {
    it('encrypts the secret and audits without it', async () => {
      const dto = await service.create(
        {
          name: 'Anmeldedienst',
          oidcIssuer: 'https://auth.example.com',
          oidcClientId: 'docmost',
          oidcClientSecret: 'plain-secret',
          isEnabled: true,
          allowSignup: true,
        },
        user,
        workspace,
      );
      const inserted = repo.insert.mock.calls[0][0];
      expect(inserted.oidcClientSecret.startsWith('v1:')).toBe(true);
      expect(decryptSecret(inserted.oidcClientSecret, APP_SECRET)).toBe(
        'plain-secret',
      );
      expect(inserted).toMatchObject({
        isEnabled: true,
        allowSignup: true,
        creatorId: 'admin-1',
        workspaceId: 'ws-1',
      });
      expect(dto.hasSecret).toBe(true);
      const auditCall = audit.log.mock.calls[0][0];
      expect(auditCall.event).toBe('sso.provider_created');
      expect(JSON.stringify(auditCall)).not.toContain('plain-secret');
      expect(JSON.stringify(auditCall)).not.toContain('v1:');
    });

    it('defaults to disabled without signup and no secret', async () => {
      await service.create(
        {
          name: 'X',
          oidcIssuer: 'https://auth.example.com',
          oidcClientId: 'c',
        },
        user,
        workspace,
      );
      expect(repo.insert.mock.calls[0][0]).toMatchObject({
        isEnabled: false,
        allowSignup: false,
        groupSync: false,
        oidcClientSecret: null,
      });
    });

    it('stores group sync when requested', async () => {
      const dto = await service.create(
        {
          name: 'X',
          oidcIssuer: 'https://auth.example.com',
          oidcClientId: 'c',
          groupSync: true,
        },
        user,
        workspace,
      );
      expect(repo.insert.mock.calls[0][0].groupSync).toBe(true);
      expect(dto.groupSync).toBe(true);
    });

    it('stores the daemon auto-login flag (B12), off by default', async () => {
      await service.create(
        { name: 'X', oidcIssuer: 'https://auth.example.com', oidcClientId: 'c' },
        user,
        workspace,
      );
      expect(repo.insert.mock.calls[0][0].daemonAutoLogin).toBe(false);

      repo.insert.mockImplementationOnce(async (v) =>
        row({ ...v, settings: { daemonAutoLogin: v.daemonAutoLogin } }),
      );
      const dto = await service.create(
        {
          name: 'X',
          oidcIssuer: 'https://auth.example.com',
          oidcClientId: 'c',
          daemonAutoLogin: true,
        },
        user,
        workspace,
      );
      expect(repo.insert.mock.calls[1][0].daemonAutoLogin).toBe(true);
      expect(dto.daemonAutoLogin).toBe(true);
      expect(audit.log.mock.calls[1][0].changes.after.daemonAutoLogin).toBe(
        true,
      );
    });

    it('refuses enabling without a secret', async () => {
      await expect(
        service.create(
          {
            name: 'X',
            oidcIssuer: 'https://auth.example.com',
            oidcClientId: 'c',
            isEnabled: true,
            oidcClientSecret: '',
          },
          user,
          workspace,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('creates a disabled provider without client id and secret', async () => {
      await service.create(
        { name: 'X', oidcIssuer: 'https://auth.example.com' },
        user,
        workspace,
      );
      expect(repo.insert.mock.calls[0][0]).toMatchObject({
        oidcClientId: null,
        oidcClientSecret: null,
        isEnabled: false,
      });
    });

    it.each([
      [undefined, 's'],
      ['', 's'],
      ['c', undefined],
    ])('refuses enabling with client id %p and secret %p', async (id, sec) => {
      await expect(
        service.create(
          {
            name: 'X',
            oidcIssuer: 'https://auth.example.com',
            oidcClientId: id,
            oidcClientSecret: sec,
            isEnabled: true,
          },
          user,
          workspace,
        ),
      ).rejects.toThrow(
        'Client ID and client secret are required to enable the provider',
      );
      expect(repo.insert).not.toHaveBeenCalled();
    });

    it('creates an enabled provider with client id and secret', async () => {
      await service.create(
        {
          name: 'X',
          oidcIssuer: 'https://auth.example.com',
          oidcClientId: 'c',
          oidcClientSecret: 's',
          isEnabled: true,
        },
        user,
        workspace,
      );
      expect(repo.insert.mock.calls[0][0]).toMatchObject({
        oidcClientId: 'c',
        isEnabled: true,
      });
    });

    it.each(['http://auth.example.com', 'http://localhost:8080', 'nonsense'])(
      'refuses issuer %p in production',
      async (issuer) => {
        await expect(
          service.create(
            { name: 'X', oidcIssuer: issuer, oidcClientId: 'c' },
            user,
            workspace,
          ),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(repo.insert).not.toHaveBeenCalled();
      },
    );

    it('allows a localhost http issuer outside production', async () => {
      env.getNodeEnv = () => 'development';
      await service.create(
        { name: 'X', oidcIssuer: 'http://localhost:8080', oidcClientId: 'c' },
        user,
        workspace,
      );
      expect(repo.insert).toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('keeps the secret when omitted or empty', async () => {
      await service.update({ providerId: PROVIDER_ID, name: 'Neu' }, workspace);
      await service.update(
        { providerId: PROVIDER_ID, oidcClientSecret: '' },
        workspace,
      );
      expect(repo.update.mock.calls[0][2]).toEqual({ name: 'Neu' });
      expect(repo.update).toHaveBeenCalledTimes(1);
      expect(oidcClient.invalidate).toHaveBeenCalledTimes(2);
    });

    it('re-encrypts a new secret and audits the change flag only', async () => {
      await service.update(
        { providerId: PROVIDER_ID, oidcClientSecret: 'rotated' },
        workspace,
      );
      const values = repo.update.mock.calls[0][2];
      expect(decryptSecret(values.oidcClientSecret, APP_SECRET)).toBe(
        'rotated',
      );
      const auditCall = audit.log.mock.calls[0][0];
      expect(auditCall.event).toBe('sso.provider_updated');
      expect(auditCall.metadata).toEqual({ type: 'oidc', secretChanged: true });
      expect(JSON.stringify(auditCall)).not.toContain('rotated');
    });

    it('audits changed fields with before/after', async () => {
      await service.update(
        {
          providerId: PROVIDER_ID,
          name: 'Neu',
          oidcIssuer: 'https://auth2.example.com',
          oidcClientId: 'docmost2',
          allowSignup: true,
          isEnabled: true,
        },
        workspace,
      );
      expect(audit.log.mock.calls[0][0].changes).toEqual({
        before: {
          name: 'Anmeldedienst',
          oidcIssuer: 'https://auth.example.com',
          oidcClientId: 'docmost',
          allowSignup: false,
        },
        after: {
          name: 'Neu',
          oidcIssuer: 'https://auth2.example.com',
          oidcClientId: 'docmost2',
          allowSignup: true,
        },
      });
    });

    it('switches group sync on and audits it', async () => {
      const dto = await service.update(
        { providerId: PROVIDER_ID, groupSync: true },
        workspace,
      );
      expect(repo.update.mock.calls[0][2]).toEqual({ groupSync: true });
      expect(dto.groupSync).toBe(true);
      expect(audit.log.mock.calls[0][0].changes).toEqual({
        before: { groupSync: false },
        after: { groupSync: true },
      });
    });

    it('switches daemon auto-login (B12) and audits it', async () => {
      repo.update.mockImplementationOnce(async (_id, _ws, v) =>
        row({ settings: { daemonAutoLogin: v.daemonAutoLogin } }),
      );
      const dto = await service.update(
        { providerId: PROVIDER_ID, daemonAutoLogin: true },
        workspace,
      );
      expect(repo.update.mock.calls[0][2]).toEqual({ daemonAutoLogin: true });
      expect(dto.daemonAutoLogin).toBe(true);
      expect(audit.log.mock.calls[0][0].changes).toEqual({
        before: { daemonAutoLogin: false },
        after: { daemonAutoLogin: true },
      });
    });

    it('leaves daemon auto-login alone when the update omits it', async () => {
      repo.findOidcById.mockResolvedValueOnce(
        row({ settings: { daemonAutoLogin: true } }),
      );
      repo.update.mockImplementationOnce(async (_id, _ws, v) =>
        row({ ...v, settings: { daemonAutoLogin: true } }),
      );
      const dto = await service.update(
        { providerId: PROVIDER_ID, name: 'Neu' },
        workspace,
      );
      expect(repo.update.mock.calls[0][2]).toEqual({ name: 'Neu' });
      expect(dto.daemonAutoLogin).toBe(true);
      expect(audit.log.mock.calls[0][0].changes.after).toEqual({ name: 'Neu' });
    });

    it('does not audit a no-op update', async () => {
      await service.update({ providerId: PROVIDER_ID }, workspace);
      expect(audit.log).not.toHaveBeenCalled();
    });

    it('refuses enabling a provider that has no secret', async () => {
      repo.findOidcById.mockResolvedValue(
        row({ isEnabled: false, oidcClientSecret: null }),
      );
      await expect(
        service.update({ providerId: PROVIDER_ID, isEnabled: true }, workspace),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('allows enabling when the secret comes with the same update', async () => {
      repo.findOidcById.mockResolvedValue(
        row({ isEnabled: false, oidcClientSecret: null }),
      );
      await expect(
        service.update(
          { providerId: PROVIDER_ID, isEnabled: true, oidcClientSecret: 's' },
          workspace,
        ),
      ).resolves.toMatchObject({ isEnabled: true, hasSecret: true });
    });

    it('refuses enabling a provider that has no client id', async () => {
      repo.findOidcById.mockResolvedValue(
        row({ isEnabled: false, oidcClientId: null }),
      );
      await expect(
        service.update({ providerId: PROVIDER_ID, isEnabled: true }, workspace),
      ).rejects.toThrow('Client ID and client secret are required');
    });

    it('refuses clearing the client id of an enabled provider', async () => {
      await expect(
        service.update({ providerId: PROVIDER_ID, oidcClientId: '' }, workspace),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('allows enabling when the client id comes with the same update', async () => {
      repo.findOidcById.mockResolvedValue(
        row({ isEnabled: false, oidcClientId: null }),
      );
      await expect(
        service.update(
          { providerId: PROVIDER_ID, isEnabled: true, oidcClientId: 'c' },
          workspace,
        ),
      ).resolves.toMatchObject({ isEnabled: true });
    });

    it('validates a changed issuer', async () => {
      await expect(
        service.update(
          { providerId: PROVIDER_ID, oidcIssuer: 'http://evil.example.com' },
          workspace,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('404s for unknown providers', async () => {
      repo.findOidcById.mockResolvedValue(undefined);
      await expect(
        service.update({ providerId: PROVIDER_ID, name: 'x' }, workspace),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('allows disabling the last provider with enforced SSO (owners stay exempt)', async () => {
      const enforced = { ...workspace, enforceSso: true };
      await expect(
        service.update({ providerId: PROVIDER_ID, isEnabled: false }, enforced),
      ).resolves.toMatchObject({ isEnabled: false });
      expect(repo.countEnabled).toHaveBeenCalledWith('ws-1');
    });

    it('does not count providers when SSO is not enforced', async () => {
      await service.update(
        { providerId: PROVIDER_ID, isEnabled: false },
        workspace,
      );
      expect(repo.countEnabled).not.toHaveBeenCalled();
    });

    it('does not warn when other providers remain enabled', async () => {
      repo.countEnabled.mockResolvedValue(1);
      await expect(
        service.update(
          { providerId: PROVIDER_ID, isEnabled: false },
          { ...workspace, enforceSso: true },
        ),
      ).resolves.toBeDefined();
    });
  });

  describe('delete', () => {
    it('deletes, invalidates the cache and audits', async () => {
      await service.delete(PROVIDER_ID, { ...workspace, enforceSso: true });
      expect(repo.delete).toHaveBeenCalledWith(PROVIDER_ID, 'ws-1');
      expect(oidcClient.invalidate).toHaveBeenCalledWith(PROVIDER_ID);
      expect(audit.log.mock.calls[0][0]).toMatchObject({
        event: 'sso.provider_deleted',
        resourceId: PROVIDER_ID,
      });
      expect(repo.countEnabled).toHaveBeenCalled();
    });

    it('skips the enforcement check for a disabled provider', async () => {
      repo.findOidcById.mockResolvedValue(row({ isEnabled: false }));
      await service.delete(PROVIDER_ID, { ...workspace, enforceSso: true });
      expect(repo.countEnabled).not.toHaveBeenCalled();
    });

    it('404s for unknown providers', async () => {
      repo.findOidcById.mockResolvedValue(undefined);
      await expect(
        service.delete(PROVIDER_ID, workspace),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(repo.delete).not.toHaveBeenCalled();
    });
  });
});

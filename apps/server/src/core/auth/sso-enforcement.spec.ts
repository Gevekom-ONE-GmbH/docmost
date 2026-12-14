/**
 * Gevekom B11: enforced SSO exempts workspace owners from the password
 * restrictions (login, forgot password, password reset, token verification).
 */
import { BadRequestException } from '@nestjs/common';
import {
  isEmailAllowed,
  setAuthCookie,
  SSO_ENFORCED_MESSAGE,
  validateAllowedEmail,
  validateSsoEnforcementForUser,
} from './auth.util';
import { AuthService } from './services/auth.service';
import { AuthController } from './auth.controller';

const enforced = { id: 'ws-1', enforceSso: true } as any;
const open = { id: 'ws-1', enforceSso: false } as any;

describe('validateSsoEnforcementForUser', () => {
  it('lets everyone through when SSO is not enforced', () => {
    expect(() => validateSsoEnforcementForUser(open, undefined)).not.toThrow();
    expect(() =>
      validateSsoEnforcementForUser(open, { role: 'member' }),
    ).not.toThrow();
  });

  it('exempts owners', () => {
    expect(() =>
      validateSsoEnforcementForUser(enforced, { role: 'owner' }),
    ).not.toThrow();
  });

  it.each([['admin'], ['member'], [null]])('blocks role %p', (role) => {
    expect(() => validateSsoEnforcementForUser(enforced, { role })).toThrow(
      SSO_ENFORCED_MESSAGE,
    );
  });

  it('blocks unknown accounts with the same message', () => {
    expect(() => validateSsoEnforcementForUser(enforced, undefined)).toThrow(
      SSO_ENFORCED_MESSAGE,
    );
    expect(() => validateSsoEnforcementForUser(enforced, null)).toThrow(
      BadRequestException,
    );
  });
});

describe('isEmailAllowed / validateAllowedEmail', () => {
  it.each([
    [[], 'anyone@anywhere.org', true],
    [null, 'anyone@anywhere.org', true],
    [undefined, 'anyone@anywhere.org', true],
    [['svntn.ai'], 'max@svntn.ai', true],
    [['svntn.ai'], 'MAX@SVNTN.AI', true],
    [['SVNTN.AI '], 'max@svntn.ai', true],
    [['@svntn.ai'], 'max@svntn.ai', true],
    [['svntn.ai'], 'max@sub.svntn.ai', false],
    [['svntn.ai'], 'max@gevekom.de', false],
    [
      ['svntn.ai', 'markus.enderlein@gevekom.de'],
      'markus.enderlein@gevekom.de',
      true,
    ],
    [
      ['svntn.ai', 'Markus.Enderlein@gevekom.de'],
      'MARKUS.ENDERLEIN@GEVEKOM.DE',
      true,
    ],
    [['svntn.ai', 'markus.enderlein@gevekom.de'], 'other@gevekom.de', false],
    [['markus.enderlein@gevekom.de'], 'xmarkus.enderlein@gevekom.de', false],
    [['gevekom.de'], 'not-an-email', false],
    [['gevekom.de'], '@gevekom.de', false],
    [['', '  '], 'max@gevekom.de', false],
    [['gevekom.de'], undefined, false],
  ])('list %p, email %p -> %p', (list, email, expected) => {
    expect(isEmailAllowed(email as any, list as any)).toBe(expected);
  });

  it('validateAllowedEmail throws for disallowed addresses only', () => {
    const ws = {
      emailDomains: ['svntn.ai', 'markus.enderlein@gevekom.de'],
    } as any;
    expect(() =>
      validateAllowedEmail('markus.enderlein@gevekom.de', ws),
    ).not.toThrow();
    expect(() => validateAllowedEmail('x@gevekom.de', ws)).toThrow(
      'The email domain "gevekom.de" is not approved for this workspace.',
    );
    expect(() => validateAllowedEmail('broken', ws)).toThrow(
      'The email domain ""',
    );
  });
});

describe('setAuthCookie', () => {
  it('uses the session cookie options', () => {
    const res = { setCookie: jest.fn() } as any;
    const expires = new Date();
    setAuthCookie(res, 'tok', {
      getCookieExpiresIn: () => expires,
      isHttps: () => true,
    } as any);
    expect(res.setCookie).toHaveBeenCalledWith('authToken', 'tok', {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      expires,
      secure: true,
    });
  });
});

describe('AuthService SSO enforcement lookups', () => {
  let userRepo: any;
  let userTokenRepo: any;
  let service: AuthService;

  beforeEach(() => {
    userRepo = { findByEmail: jest.fn(), findById: jest.fn() };
    userTokenRepo = { findById: jest.fn() };
    const none = undefined as any;
    service = new AuthService(
      none, // signupService
      none, // tokenService
      none, // sessionService
      none, // userSessionRepo
      userRepo,
      userTokenRepo,
      none, // mailService
      none, // domainService
      none, // environmentService
      none, // eventEmitter
      none, // db
      none, // auditService
      none, // wsService
    );
  });

  describe('by e-mail (login, forgot password)', () => {
    it('does not look anything up when SSO is not enforced', async () => {
      await expect(
        service.validateSsoEnforcementByEmail(open, 'a@b.de'),
      ).resolves.toBeUndefined();
      expect(userRepo.findByEmail).not.toHaveBeenCalled();
    });

    it('allows the owner', async () => {
      userRepo.findByEmail.mockResolvedValue({ role: 'owner' });
      await expect(
        service.validateSsoEnforcementByEmail(enforced, 'Owner@x.de'),
      ).resolves.toBeUndefined();
      expect(userRepo.findByEmail).toHaveBeenCalledWith('Owner@x.de', 'ws-1');
    });

    it.each([[{ role: 'admin' }], [{ role: 'member' }], [undefined]])(
      'blocks %p with the generic message',
      async (user) => {
        userRepo.findByEmail.mockResolvedValue(user);
        await expect(
          service.validateSsoEnforcementByEmail(enforced, 'a@b.de'),
        ).rejects.toThrow(SSO_ENFORCED_MESSAGE);
      },
    );

    it('blocks a missing e-mail without a lookup', async () => {
      await expect(
        service.validateSsoEnforcementByEmail(enforced, '' as any),
      ).rejects.toThrow(SSO_ENFORCED_MESSAGE);
      await expect(
        service.validateSsoEnforcementByEmail(enforced, undefined),
      ).rejects.toThrow(SSO_ENFORCED_MESSAGE);
      expect(userRepo.findByEmail).not.toHaveBeenCalled();
    });
  });

  describe('by token (password reset, verify token)', () => {
    it('does not look anything up when SSO is not enforced', async () => {
      await expect(
        service.validateSsoEnforcementByToken(open, 'tok'),
      ).resolves.toBeUndefined();
      expect(userTokenRepo.findById).not.toHaveBeenCalled();
    });

    it('allows the owner who requested the reset', async () => {
      userTokenRepo.findById.mockResolvedValue({ userId: 'owner-1' });
      userRepo.findById.mockResolvedValue({ role: 'owner' });
      await expect(
        service.validateSsoEnforcementByToken(enforced, 'tok'),
      ).resolves.toBeUndefined();
      expect(userTokenRepo.findById).toHaveBeenCalledWith('tok', 'ws-1');
      expect(userRepo.findById).toHaveBeenCalledWith('owner-1', 'ws-1');
    });

    it('blocks a member token', async () => {
      userTokenRepo.findById.mockResolvedValue({ userId: 'm-1' });
      userRepo.findById.mockResolvedValue({ role: 'member' });
      await expect(
        service.validateSsoEnforcementByToken(enforced, 'tok'),
      ).rejects.toThrow(SSO_ENFORCED_MESSAGE);
    });

    it('blocks an unknown token', async () => {
      userTokenRepo.findById.mockResolvedValue(undefined);
      await expect(
        service.validateSsoEnforcementByToken(enforced, 'tok'),
      ).rejects.toThrow(SSO_ENFORCED_MESSAGE);
      expect(userRepo.findById).not.toHaveBeenCalled();
    });

    it('blocks a missing token without a lookup', async () => {
      await expect(
        service.validateSsoEnforcementByToken(enforced, undefined),
      ).rejects.toThrow(SSO_ENFORCED_MESSAGE);
      expect(userTokenRepo.findById).not.toHaveBeenCalled();
    });
  });
});

describe('AuthController uses the owner exemption', () => {
  let authService: any;
  let controller: AuthController;
  const res = { setCookie: jest.fn() } as any;
  const env = {
    getCookieExpiresIn: () => new Date(),
    isHttps: () => false,
  } as any;

  beforeEach(() => {
    authService = {
      validateSsoEnforcementByEmail: jest.fn().mockResolvedValue(undefined),
      validateSsoEnforcementByToken: jest.fn().mockResolvedValue(undefined),
      login: jest.fn().mockResolvedValue('jwt'),
      forgotPassword: jest.fn().mockResolvedValue(undefined),
      passwordReset: jest.fn().mockResolvedValue({ authToken: 'jwt' }),
      verifyUserToken: jest.fn().mockResolvedValue(undefined),
    };
    controller = new AuthController(
      authService,
      {} as any,
      env,
      {} as any,
      { log: jest.fn() } as any,
    );
    res.setCookie.mockClear();
  });

  it('login: owner passes and gets the auth cookie', async () => {
    await controller.login(enforced, res, {
      email: 'owner@x.de',
      password: 'pw',
    } as any);
    expect(authService.validateSsoEnforcementByEmail).toHaveBeenCalledWith(
      enforced,
      'owner@x.de',
    );
    expect(authService.login).toHaveBeenCalled();
    expect(res.setCookie).toHaveBeenCalledWith(
      'authToken',
      'jwt',
      expect.any(Object),
    );
  });

  it('login: non-owner is refused before the password check', async () => {
    authService.validateSsoEnforcementByEmail.mockRejectedValue(
      new BadRequestException(SSO_ENFORCED_MESSAGE),
    );
    await expect(
      controller.login(enforced, res, {
        email: 'm@x.de',
        password: 'pw',
      } as any),
    ).rejects.toThrow(SSO_ENFORCED_MESSAGE);
    expect(authService.login).not.toHaveBeenCalled();
    expect(res.setCookie).not.toHaveBeenCalled();
  });

  it('forgot password: checked by e-mail', async () => {
    await controller.forgotPassword({ email: 'owner@x.de' } as any, enforced);
    expect(authService.validateSsoEnforcementByEmail).toHaveBeenCalledWith(
      enforced,
      'owner@x.de',
    );
    expect(authService.forgotPassword).toHaveBeenCalled();

    authService.validateSsoEnforcementByEmail.mockRejectedValue(
      new BadRequestException(SSO_ENFORCED_MESSAGE),
    );
    authService.forgotPassword.mockClear();
    await expect(
      controller.forgotPassword({ email: 'm@x.de' } as any, enforced),
    ).rejects.toThrow(SSO_ENFORCED_MESSAGE);
    expect(authService.forgotPassword).not.toHaveBeenCalled();
  });

  it('password reset and verify token: checked by token', async () => {
    await controller.passwordReset(
      res,
      { token: 't1', newPassword: 'x' } as any,
      enforced,
    );
    expect(authService.validateSsoEnforcementByToken).toHaveBeenCalledWith(
      enforced,
      't1',
    );
    expect(authService.passwordReset).toHaveBeenCalled();

    await controller.verifyResetToken(
      { token: 't2', type: 'forgot-password' } as any,
      enforced,
    );
    expect(authService.validateSsoEnforcementByToken).toHaveBeenCalledWith(
      enforced,
      't2',
    );

    authService.validateSsoEnforcementByToken.mockRejectedValue(
      new BadRequestException(SSO_ENFORCED_MESSAGE),
    );
    authService.passwordReset.mockClear();
    authService.verifyUserToken.mockClear();
    await expect(
      controller.passwordReset(
        res,
        { token: 't1', newPassword: 'x' } as any,
        enforced,
      ),
    ).rejects.toThrow(SSO_ENFORCED_MESSAGE);
    await expect(
      controller.verifyResetToken(
        { token: 't2', type: 'forgot-password' } as any,
        enforced,
      ),
    ).rejects.toThrow(SSO_ENFORCED_MESSAGE);
    expect(authService.passwordReset).not.toHaveBeenCalled();
    expect(authService.verifyUserToken).not.toHaveBeenCalled();
  });
});

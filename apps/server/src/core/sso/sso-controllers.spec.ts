import { ForbiddenException } from '@nestjs/common';
import { SsoProviderController } from './sso-provider.controller';
import { SsoOidcController } from './sso-oidc.controller';
import { SsoErrorCode, SsoLoginError } from './sso.constants';

describe('SsoProviderController', () => {
  const workspace = { id: 'ws-1' } as any;
  let service: any;
  let controller: SsoProviderController;

  beforeEach(() => {
    service = {
      list: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({ id: 'p' }),
      update: jest.fn().mockResolvedValue({ id: 'p' }),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    controller = new SsoProviderController(service);
  });

  it.each(['owner', 'admin'])('allows %s', async (role) => {
    const user = { id: 'u', role } as any;
    await expect(controller.list(user, workspace)).resolves.toEqual([]);
    await controller.create({ name: 'x' } as any, user, workspace);
    await controller.update({ providerId: 'p' } as any, user, workspace);
    await expect(
      controller.delete({ providerId: 'p' }, user, workspace),
    ).resolves.toEqual({ success: true });
    expect(service.create).toHaveBeenCalledWith({ name: 'x' }, user, workspace);
    expect(service.update).toHaveBeenCalledWith({ providerId: 'p' }, workspace);
    expect(service.delete).toHaveBeenCalledWith('p', workspace);
  });

  it.each(['member', null])('forbids role %p', async (role) => {
    const user = { id: 'u', role } as any;
    await expect(controller.list(user, workspace)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      controller.create({} as any, user, workspace),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      controller.update({} as any, user, workspace),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      controller.delete({ providerId: 'p' }, user, workspace),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.list).not.toHaveBeenCalled();
    expect(service.create).not.toHaveBeenCalled();
    expect(service.update).not.toHaveBeenCalled();
    expect(service.delete).not.toHaveBeenCalled();
  });
});

describe('SsoOidcController error handling', () => {
  const env = {
    isHttps: () => true,
    getCookieExpiresIn: () => new Date(),
  } as any;
  const workspace = { id: 'ws-1' } as any;

  function reply() {
    return {
      redirect: jest.fn().mockReturnThis(),
      setCookie: jest.fn(),
      clearCookie: jest.fn(),
    } as any;
  }

  it('maps unexpected errors to idp_error without details', async () => {
    const flow = {
      completeLogin: jest
        .fn()
        .mockRejectedValue(new Error('connection to db lost: secret dsn')),
      logFailure: jest.fn(),
    } as any;
    const controller = new SsoOidcController(flow, env);
    const res = reply();
    await controller.callback(
      'p',
      workspace,
      { url: '/api/sso/oidc/p/callback?code=1', cookies: {} } as any,
      res,
    );
    expect(res.redirect).toHaveBeenCalledWith('/sso/error?code=idp_error', 302);
    expect(flow.logFailure).not.toHaveBeenCalled();
    expect(res.clearCookie).toHaveBeenCalledWith('docmost_sso_state', {
      httpOnly: true,
      sameSite: 'lax',
      path: '/api/sso',
      secure: true,
    });
  });

  it('passes the error code and audits known users', async () => {
    const err = new SsoLoginError(
      SsoErrorCode.ACCOUNT_DEACTIVATED,
      'x',
      'user-1',
    );
    const flow = {
      completeLogin: jest.fn().mockRejectedValue(err),
      logFailure: jest.fn(),
    } as any;
    const controller = new SsoOidcController(flow, env);
    const res = reply();
    await controller.callback(
      'p',
      workspace,
      { url: '/x', cookies: undefined } as any,
      res,
    );
    expect(flow.completeLogin).toHaveBeenCalledWith(
      expect.objectContaining({ stateCookie: undefined }),
    );
    expect(res.redirect).toHaveBeenCalledWith(
      '/sso/error?code=account_deactivated',
      302,
    );
    expect(flow.logFailure).toHaveBeenCalledWith(err, 'p');
  });

  it('sets a secure state cookie on https', async () => {
    const flow = {
      startLogin: jest.fn().mockResolvedValue({
        authorizationUrl: 'https://idp/authorize',
        stateCookie: 'c',
      }),
    } as any;
    const controller = new SsoOidcController(flow, env);
    const res = reply();
    await controller.login('p', '/home', workspace, res);
    expect(res.setCookie).toHaveBeenCalledWith('docmost_sso_state', 'c', {
      httpOnly: true,
      sameSite: 'lax',
      path: '/api/sso',
      maxAge: 600,
      secure: true,
    });
    expect(res.redirect).toHaveBeenCalledWith('https://idp/authorize', 302);
  });
});

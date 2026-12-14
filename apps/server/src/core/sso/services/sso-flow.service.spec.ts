import { SsoFlowService } from './sso-flow.service';
import { SsoErrorCode, SsoLoginError } from '../sso.constants';
import { signState, verifyState } from '../utils/sso-crypto.util';

const APP_SECRET = 'x'.repeat(40);
const WS = { id: 'ws-1', hostname: 'docmost.example.com' } as any;
const PROVIDER_ID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const CALLBACK = `https://docmost.example.com/api/sso/oidc/${PROVIDER_ID}/callback`;

describe('SsoFlowService', () => {
  let providerService: any;
  let oidcClient: any;
  let loginService: any;
  let sessionService: any;
  let userRepo: any;
  let env: any;
  let audit: any;
  let flow: SsoFlowService;
  const provider = {
    id: PROVIDER_ID,
    workspaceId: 'ws-1',
    isEnabled: true,
  } as any;
  const user = { id: 'user-1', workspaceId: 'ws-1' } as any;

  beforeEach(() => {
    providerService = {
      findLoginProvider: jest.fn().mockResolvedValue(provider),
      getCallbackUrl: jest.fn().mockReturnValue(CALLBACK),
    };
    oidcClient = {
      createAuthorizationRequest: jest.fn().mockResolvedValue({
        url: 'https://idp.example.com/authorize?x=1',
        state: 'st',
        nonce: 'no',
        codeVerifier: 'cv',
      }),
      exchangeCode: jest.fn().mockResolvedValue({
        sub: 'T1_42',
        email: 'max@gevekom.de',
        name: 'Max',
      }),
    };
    loginService = { resolveUser: jest.fn().mockResolvedValue(user) };
    sessionService = {
      createSessionAndToken: jest.fn().mockResolvedValue('jwt-token'),
    };
    userRepo = { updateLastLogin: jest.fn() };
    env = { getAppSecret: () => APP_SECRET };
    audit = { log: jest.fn(), setActorId: jest.fn() };
    flow = new SsoFlowService(
      providerService,
      oidcClient,
      loginService,
      sessionService,
      userRepo,
      env,
      audit,
    );
  });

  const validCookie = (overrides: Record<string, any> = {}) =>
    signState(
      {
        state: 'st',
        nonce: 'no',
        codeVerifier: 'cv',
        providerId: PROVIDER_ID,
        workspaceId: 'ws-1',
        redirect: '/s/general/p/abc',
        exp: Math.floor(Date.now() / 1000) + 600,
        ...overrides,
      },
      APP_SECRET,
    );

  describe('startLogin', () => {
    it('returns the IdP URL and a signed state cookie with sanitized redirect', async () => {
      const result = await flow.startLogin({
        providerId: PROVIDER_ID,
        workspace: WS,
        redirect: '/s/general/p/abc',
      });
      expect(result.authorizationUrl).toBe(
        'https://idp.example.com/authorize?x=1',
      );
      expect(oidcClient.createAuthorizationRequest).toHaveBeenCalledWith(
        provider,
        CALLBACK,
      );

      const state = verifyState(result.stateCookie, APP_SECRET);
      expect(state).toMatchObject({
        state: 'st',
        nonce: 'no',
        codeVerifier: 'cv',
        providerId: PROVIDER_ID,
        workspaceId: 'ws-1',
        redirect: '/s/general/p/abc',
      });
      expect(state.exp).toBeGreaterThan(Date.now() / 1000 + 590);
      expect(state.exp).toBeLessThanOrEqual(Date.now() / 1000 + 600);
    });

    it.each(['//evil.com', 'https://evil.com', undefined])(
      'replaces unsafe redirect %p with /home',
      async (redirect) => {
        const result = await flow.startLogin({
          providerId: PROVIDER_ID,
          workspace: WS,
          redirect,
        });
        expect(verifyState(result.stateCookie, APP_SECRET).redirect).toBe(
          '/home',
        );
      },
    );

    it('refuses an unknown/disabled/foreign provider', async () => {
      providerService.findLoginProvider.mockResolvedValue(undefined);
      await expect(
        flow.startLogin({ providerId: PROVIDER_ID, workspace: WS }),
      ).rejects.toMatchObject({ code: SsoErrorCode.PROVIDER_DISABLED });
    });

    it('maps discovery failures to idp_error', async () => {
      oidcClient.createAuthorizationRequest.mockRejectedValue(
        new Error('ECONNREFUSED'),
      );
      await expect(
        flow.startLogin({ providerId: PROVIDER_ID, workspace: WS }),
      ).rejects.toMatchObject({ code: SsoErrorCode.IDP_ERROR });
    });
  });

  describe('completeLogin', () => {
    const query = new URLSearchParams({ code: 'abc', state: 'st' });

    it('exchanges the code and creates a session', async () => {
      const result = await flow.completeLogin({
        providerId: PROVIDER_ID,
        workspace: WS,
        query,
        stateCookie: validCookie(),
      });

      expect(result).toEqual({
        authToken: 'jwt-token',
        redirect: '/s/general/p/abc',
      });
      const [, currentUrl, checks] = oidcClient.exchangeCode.mock.calls[0];
      expect(currentUrl.href).toBe(`${CALLBACK}?code=abc&state=st`);
      expect(checks).toEqual({
        expectedState: 'st',
        expectedNonce: 'no',
        pkceCodeVerifier: 'cv',
      });
      expect(loginService.resolveUser).toHaveBeenCalledWith(
        provider,
        WS,
        { sub: 'T1_42', email: 'max@gevekom.de', name: 'Max' },
        expect.objectContaining({ sub: 'T1_42' }),
      );
      expect(sessionService.createSessionAndToken).toHaveBeenCalledWith(user);
      expect(userRepo.updateLastLogin).toHaveBeenCalledWith('user-1', 'ws-1');
      expect(audit.setActorId).toHaveBeenCalledWith('user-1');
      expect(audit.log).toHaveBeenCalledWith({
        event: 'user.login',
        resourceType: 'user',
        resourceId: 'user-1',
        metadata: { source: 'oidc', providerId: PROVIDER_ID },
      });
    });

    it.each([
      ['missing cookie', undefined],
      ['garbage cookie', 'garbage'],
      ['other provider', () => validCookie({ providerId: 'another' })],
      ['other workspace', () => validCookie({ workspaceId: 'ws-2' })],
      [
        'expired',
        () => validCookie({ exp: Math.floor(Date.now() / 1000) - 1 }),
      ],
    ])('rejects %s with session_expired', async (_label, cookie) => {
      const stateCookie = typeof cookie === 'function' ? cookie() : cookie;
      await expect(
        flow.completeLogin({
          providerId: PROVIDER_ID,
          workspace: WS,
          query,
          stateCookie,
        }),
      ).rejects.toMatchObject({ code: SsoErrorCode.SESSION_EXPIRED });
      expect(oidcClient.exchangeCode).not.toHaveBeenCalled();
    });

    it('rejects a provider disabled in the meantime', async () => {
      providerService.findLoginProvider.mockResolvedValue(undefined);
      await expect(
        flow.completeLogin({
          providerId: PROVIDER_ID,
          workspace: WS,
          query,
          stateCookie: validCookie(),
        }),
      ).rejects.toMatchObject({ code: SsoErrorCode.PROVIDER_DISABLED });
    });

    it('maps exchange/validation errors to idp_error', async () => {
      oidcClient.exchangeCode.mockRejectedValue(
        Object.assign(new Error('unexpected JWT "nonce" claim value'), {
          code: 'OAUTH_JWT_CLAIM_COMPARISON_FAILED',
        }),
      );
      await expect(
        flow.completeLogin({
          providerId: PROVIDER_ID,
          workspace: WS,
          query,
          stateCookie: validCookie(),
        }),
      ).rejects.toMatchObject({ code: SsoErrorCode.IDP_ERROR });
      expect(sessionService.createSessionAndToken).not.toHaveBeenCalled();
    });

    it('propagates decisions from the login service without a session', async () => {
      loginService.resolveUser.mockRejectedValue(
        new SsoLoginError(SsoErrorCode.SIGNUP_DISABLED, 'nope'),
      );
      await expect(
        flow.completeLogin({
          providerId: PROVIDER_ID,
          workspace: WS,
          query,
          stateCookie: validCookie(),
        }),
      ).rejects.toMatchObject({ code: SsoErrorCode.SIGNUP_DISABLED });
      expect(sessionService.createSessionAndToken).not.toHaveBeenCalled();
    });

    it('re-sanitizes the redirect from the cookie', async () => {
      const result = await flow.completeLogin({
        providerId: PROVIDER_ID,
        workspace: WS,
        query,
        stateCookie: validCookie({ redirect: '//evil.com' }),
      });
      expect(result.redirect).toBe('/home');
    });
  });

  describe('logFailure', () => {
    it('audits refused logins of known users', () => {
      flow.logFailure(
        new SsoLoginError(SsoErrorCode.ACCOUNT_DEACTIVATED, 'x', 'user-9'),
        PROVIDER_ID,
      );
      expect(audit.log).toHaveBeenCalledWith({
        event: 'user.login_failed',
        resourceType: 'user',
        resourceId: 'user-9',
        metadata: {
          source: 'oidc',
          providerId: PROVIDER_ID,
          reason: 'account_deactivated',
        },
      });
    });

    it('does nothing without a user', () => {
      flow.logFailure(new SsoLoginError(SsoErrorCode.IDP_ERROR), PROVIDER_ID);
      expect(audit.log).not.toHaveBeenCalled();
    });
  });
});

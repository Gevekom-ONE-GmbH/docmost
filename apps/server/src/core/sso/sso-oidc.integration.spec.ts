/**
 * Integration test for the OIDC login (B11) against an in-process mock issuer:
 * discovery, JWKS and token endpoint are served over real HTTP and the
 * id_token is signed with a freshly generated RSA key. The Docmost side runs
 * the real controller, flow, provider, login and openid-client code inside a
 * Nest/Fastify app; only persistence and session creation are in-memory.
 *
 * @fastify/cookie loads its ESM "cookie" dependency via dynamic import(),
 * which Jest cannot run without --experimental-vm-modules, so a minimal
 * cookie shim with the same reply/request API stands in for it here.
 */
import { Test } from '@nestjs/testing';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import {
  createServer,
  IncomingMessage,
  Server,
  ServerResponse,
} from 'node:http';
import { AddressInfo } from 'node:net';
import {
  createHash,
  generateKeyPairSync,
  KeyObject,
  randomBytes,
  sign as cryptoSign,
} from 'node:crypto';
import { EnvironmentService } from '../../integrations/environment/environment.service';
import { OutboundUrlGuard } from '../../integrations/outbound/outbound-url.guard';
import { OutboundAgentFactory } from '../../integrations/outbound/outbound-agent.factory';
import { SsoOidcController } from './sso-oidc.controller';
import { SsoFlowService } from './services/sso-flow.service';
import { SsoProviderService } from './services/sso-provider.service';
import { OidcClientService } from './services/oidc-client.service';
import { SsoLoginService } from './services/sso-login.service';
import { SsoGroupSync } from './services/sso-group-sync.service';
import { encryptSecret } from './utils/sso-crypto.util';
import { InMemoryGroupSyncRepo } from './repos/sso-group-sync.fake.testspec';
import { managedGroupExternalId } from './services/sso-group-sync.service';
import { SSO_STATE_COOKIE } from './sso.constants';

const APP_SECRET = 'integration-test-secret-'.padEnd(48, 'z');
const CLIENT_ID = 'docmost';
const CLIENT_SECRET = 'client-secret-123';
const PROVIDER_ID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const WORKSPACE_URL = 'http://docmost.test';
const SPACE_A = '0190a1b2-0000-7000-8000-00000000000a';
const SPACE_B = '0190a1b2-0000-7000-8000-00000000000b';
const WORKSPACE = {
  id: 'ws-1',
  hostname: 'docmost.test',
  enforceSso: false,
  emailDomains: ['gevekom.de'],
  settings: {},
} as any;

// --------------------------------------------------------------------------
// Mock OIDC issuer
// --------------------------------------------------------------------------

type IssuedCode = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  nonce: string;
  claims: Record<string, unknown>;
};

class MockIssuer {
  server: Server;
  issuer: string;
  privateKey: KeyObject;
  jwk: Record<string, unknown>;
  codes = new Map<string, IssuedCode>();
  /** Claims for the next login; tests override per case. */
  nextClaims: Record<string, unknown> = {};
  /** Lets a test break the nonce check. */
  nonceOverride: string | null = null;
  /** Served by /userinfo; null = endpoint answers 500. */
  userinfoClaims: Record<string, unknown> | null = null;
  accessTokens = new Map<string, string>();
  lastAuthorizeParams: URLSearchParams | null = null;
  tokenRequests = 0;
  discoveryRequests = 0;

  async start() {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    this.privateKey = privateKey;
    this.jwk = {
      ...publicKey.export({ format: 'jwk' }),
      kid: 'test-key',
      alg: 'RS256',
      use: 'sig',
    };
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) =>
      this.server.listen(0, '127.0.0.1', resolve),
    );
    const { port } = this.server.address() as AddressInfo;
    this.issuer = `http://127.0.0.1:${port}`;
  }

  async stop() {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private json(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
    });
    res.end(JSON.stringify(body));
  }

  private signIdToken(payload: Record<string, unknown>): string {
    const header = { alg: 'RS256', typ: 'JWT', kid: 'test-key' };
    const encode = (v: unknown) =>
      Buffer.from(JSON.stringify(v)).toString('base64url');
    const input = `${encode(header)}.${encode(payload)}`;
    const signature = cryptoSign(
      'RSA-SHA256',
      Buffer.from(input),
      this.privateKey,
    );
    return `${input}.${signature.toString('base64url')}`;
  }

  private async readBody(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url, this.issuer);

    if (url.pathname === '/.well-known/openid-configuration') {
      this.discoveryRequests++;
      return this.json(res, 200, {
        issuer: this.issuer,
        authorization_endpoint: `${this.issuer}/authorize`,
        token_endpoint: `${this.issuer}/token`,
        jwks_uri: `${this.issuer}/jwks`,
        userinfo_endpoint: `${this.issuer}/userinfo`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_post'],
        scopes_supported: ['openid', 'email', 'profile'],
      });
    }

    if (url.pathname === '/userinfo') {
      const token = String(req.headers.authorization ?? '').replace(
        /^Bearer /,
        '',
      );
      const sub = this.accessTokens.get(token);
      if (!sub) return this.json(res, 401, { error: 'invalid_token' });
      if (!this.userinfoClaims)
        return this.json(res, 500, { error: 'server_error' });
      return this.json(res, 200, { sub, ...this.userinfoClaims });
    }

    if (url.pathname === '/jwks') {
      return this.json(res, 200, { keys: [this.jwk] });
    }

    if (url.pathname === '/authorize') {
      const p = url.searchParams;
      this.lastAuthorizeParams = p;
      const redirectUri = p.get('redirect_uri');
      if (p.get('client_id') !== CLIENT_ID || !redirectUri) {
        return this.json(res, 400, { error: 'invalid_request' });
      }
      const code = randomBytes(16).toString('hex');
      this.codes.set(code, {
        clientId: p.get('client_id'),
        redirectUri,
        codeChallenge: p.get('code_challenge'),
        nonce: p.get('nonce'),
        // like the gevekom identity provider: docmost_spaces only when the scope was requested
        claims: (p.get('scope') ?? '').split(' ').includes('docmost_spaces')
          ? { ...this.nextClaims }
          : (({ docmost_spaces: _omit, ...rest }) => rest)(this.nextClaims as Record<string, unknown>),
      });
      const target = new URL(redirectUri);
      target.searchParams.set('code', code);
      target.searchParams.set('state', p.get('state'));
      res.writeHead(302, { location: target.href });
      return res.end();
    }

    if (url.pathname === '/token' && req.method === 'POST') {
      this.tokenRequests++;
      const body = new URLSearchParams(await this.readBody(req));
      const issued = this.codes.get(body.get('code'));
      if (
        body.get('grant_type') !== 'authorization_code' ||
        body.get('client_id') !== CLIENT_ID ||
        body.get('client_secret') !== CLIENT_SECRET
      ) {
        return this.json(res, 401, { error: 'invalid_client' });
      }
      if (!issued || issued.redirectUri !== body.get('redirect_uri')) {
        return this.json(res, 400, { error: 'invalid_grant' });
      }
      const challenge = createHash('sha256')
        .update(body.get('code_verifier') ?? '')
        .digest('base64url');
      if (challenge !== issued.codeChallenge) {
        return this.json(res, 400, {
          error: 'invalid_grant',
          error_description: 'PKCE verification failed',
        });
      }
      this.codes.delete(body.get('code'));

      const now = Math.floor(Date.now() / 1000);
      const idToken = this.signIdToken({
        iss: this.issuer,
        aud: CLIENT_ID,
        iat: now,
        exp: now + 300,
        nonce: this.nonceOverride ?? issued.nonce,
        ...issued.claims,
      });
      const accessToken = randomBytes(16).toString('hex');
      this.accessTokens.set(accessToken, String(issued.claims.sub));
      return this.json(res, 200, {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: 300,
        id_token: idToken,
      });
    }

    this.json(res, 404, { error: 'not_found' });
  }
}

// --------------------------------------------------------------------------
// Minimal stand-in for @fastify/cookie (setCookie, clearCookie, req.cookies)
// --------------------------------------------------------------------------

function registerCookieShim(fastify: any) {
  const serialize = (name: string, value: string, opts: any = {}) => {
    const parts = [`${name}=${value}`];
    if (opts.maxAge !== undefined) parts.push(`Max-Age=${opts.maxAge}`);
    if (opts.expires) parts.push(`Expires=${opts.expires.toUTCString()}`);
    if (opts.path) parts.push(`Path=${opts.path}`);
    if (opts.httpOnly) parts.push('HttpOnly');
    if (opts.secure) parts.push('Secure');
    if (opts.sameSite) {
      const s = String(opts.sameSite);
      parts.push(`SameSite=${s[0].toUpperCase()}${s.slice(1)}`);
    }
    return parts.join('; ');
  };
  fastify.decorateRequest('cookies', null);
  fastify.addHook('onRequest', (req: any, _reply: any, done: () => void) => {
    req.cookies = Object.fromEntries(
      String(req.headers.cookie ?? '')
        .split(';')
        .map((c) => c.trim())
        .filter(Boolean)
        .map((c) => [c.slice(0, c.indexOf('=')), c.slice(c.indexOf('=') + 1)]),
    );
    done();
  });
  fastify.decorateReply(
    'setCookie',
    function (this: any, name: string, value: string, opts: any) {
      const existing = this.getHeader('set-cookie');
      const list = Array.isArray(existing)
        ? existing
        : existing
          ? [existing]
          : [];
      this.header('set-cookie', [...list, serialize(name, value, opts)]);
      return this;
    },
  );
  fastify.decorateReply(
    'clearCookie',
    function (this: any, name: string, opts: any) {
      return this.setCookie(name, '', {
        ...opts,
        maxAge: undefined,
        expires: new Date(0),
      });
    },
  );
}

// --------------------------------------------------------------------------
// In-memory persistence
// --------------------------------------------------------------------------

/** Lets concurrent requests interleave at every repository call. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

function uniqueViolation(constraint: string) {
  return Object.assign(
    new Error(`duplicate key value violates "${constraint}"`),
    {
      code: '23505',
      constraint,
    },
  );
}

function createStores() {
  const users = new Map<string, any>();
  const accounts: any[] = [];
  let seq = 0;

  // pg_advisory_xact_lock stand-in: per-key FIFO mutex released at "commit"
  const lockTails = new Map<string, Promise<void>>();
  const db = {
    transaction: () => ({
      execute: async (cb: (trx: any) => Promise<any>) => {
        const trx = { releases: [] as Array<() => void> };
        try {
          return await cb(trx);
        } finally {
          trx.releases.forEach((release) => release());
        }
      },
    }),
  };
  const lockFirstLogin = jest.fn(async (key: string, trx: any) => {
    const previous = lockTails.get(key) ?? Promise.resolve();
    let release: () => void;
    const current = new Promise<void>((resolve) => (release = resolve));
    lockTails.set(
      key,
      previous.then(() => current),
    );
    await previous;
    trx.releases.push(release);
  });

  const userRepo = {
    findById: jest.fn(async (id: string) => users.get(id)),
    findByEmail: jest.fn(async (email: string) => {
      await tick();
      return [...users.values()].find(
        (u) => u.email.toLowerCase() === email.toLowerCase(),
      );
    }),
    insertUser: jest.fn(async (values: any) => {
      await tick();
      const taken = [...users.values()].some(
        (u) => u.email.toLowerCase() === values.email.toLowerCase(),
      );
      if (taken) throw uniqueViolation('users_email_workspace_id_unique');
      const user = {
        ...values,
        id: `user-${++seq}`,
        password: undefined,
        deactivatedAt: null,
        deletedAt: null,
      };
      users.set(user.id, user);
      return user;
    }),
    updateUser: jest.fn(async (values: any, id: string) => {
      users.set(id, { ...users.get(id), ...values });
    }),
    updateLastLogin: jest.fn(async () => undefined),
  };

  const accountRepo = {
    findUserIdBySubject: jest.fn(async (providerId: string, sub: string) => {
      await tick();
      const link = accounts.find(
        (a) => a.authProviderId === providerId && a.providerUserId === sub,
      );
      return link && users.has(link.userId) ? link.userId : undefined;
    }),
    findByUserAndProvider: jest.fn(async (userId: string, providerId: string) =>
      accounts.find(
        (a) => a.userId === userId && a.authProviderId === providerId,
      ),
    ),
    insert: jest.fn(async (values: any) => {
      await tick();
      if (
        accounts.some(
          (a) =>
            a.userId === values.userId &&
            a.authProviderId === values.authProviderId,
        )
      ) {
        throw uniqueViolation('auth_accounts_user_id_auth_provider_id_unique');
      }
      accounts.push(values);
    }),
    lockFirstLogin,
  };

  return { users, accounts, userRepo, accountRepo, db };
}

// --------------------------------------------------------------------------

describe('OIDC login against a mock issuer (integration)', () => {
  const idp = new MockIssuer();
  let app: NestFastifyApplication;
  let stores: ReturnType<typeof createStores>;
  let provider: any;
  let sessionService: any;
  let audit: any;
  let spaceRepo: InMemoryGroupSyncRepo;
  let groupUserService: any;

  beforeAll(async () => {
    await idp.start();
  });

  afterAll(async () => {
    await idp.stop();
  });

  beforeEach(async () => {
    stores = createStores();
    spaceRepo = new InMemoryGroupSyncRepo();
    spaceRepo.spaces = [
      {
        id: SPACE_A,
        name: 'Vertrieb',
        slug: 'vertrieb',
        workspaceId: WORKSPACE.id,
      },
      {
        id: SPACE_B,
        name: 'Technik',
        slug: 'technik',
        workspaceId: WORKSPACE.id,
      },
    ];
    groupUserService = {
      getGroupAccess: jest.fn(async (groupIds: string[]) => ({
        spaceIds: spaceRepo.spaceMembers
          .filter((m) => m.groupId && groupIds.includes(m.groupId))
          .map((m) => m.spaceId),
        pageIds: [],
      })),
      removeWatchersAndFavoritesWithoutAccess: jest.fn(),
      revokeRealtimeAccess: jest.fn(),
    };
    idp.nextClaims = {
      sub: 'T1_4711',
      email: 'Max.Muster@gevekom.de',
      name: 'Max Muster',
    };
    idp.nonceOverride = null;
    idp.userinfoClaims = null;

    provider = {
      id: PROVIDER_ID,
      name: 'Anmeldedienst',
      type: 'oidc',
      workspaceId: WORKSPACE.id,
      oidcIssuer: idp.issuer,
      oidcClientId: CLIENT_ID,
      oidcClientSecret: encryptSecret(CLIENT_SECRET, APP_SECRET),
      isEnabled: true,
      allowSignup: true,
      groupSync: false,
    };

    const env = {
      getAppSecret: () => APP_SECRET,
      getNodeEnv: () => 'test',
      isHttps: () => false,
      isCloud: () => false,
      getCookieExpiresIn: () => new Date(Date.now() + 86_400_000),
      // allow the loopback mock issuer through the SSRF guard
      getAllowedPrivateNetworks: () => '127.0.0.1/32',
    } as unknown as EnvironmentService;

    const providerRepo = {
      findOidcById: jest.fn(async (id: string, workspaceId: string) =>
        id === provider.id && workspaceId === provider.workspaceId
          ? provider
          : undefined,
      ),
    };
    const domainService = { getWorkspaceUrl: () => WORKSPACE_URL };
    audit = { log: jest.fn(), setActorId: jest.fn() };
    sessionService = {
      createSessionAndToken: jest.fn(
        async (user: any) => `session-for-${user.id}`,
      ),
    };

    const urlGuard = new OutboundUrlGuard(env);
    const oidcClient = new OidcClientService(
      env,
      new OutboundAgentFactory(urlGuard),
    );
    const providerService = new SsoProviderService(
      providerRepo as any,
      oidcClient,
      env,
      domainService as any,
      audit,
    );
    const loginService = new SsoLoginService(
      stores.accountRepo as any,
      stores.userRepo as any,
      { addUserToDefaultGroup: jest.fn() } as any,
      { addUserToWorkspace: jest.fn() } as any,
      { assertSeatForNewMember: jest.fn() } as any,
      new SsoGroupSync(
        spaceRepo as any,
        groupUserService,
        { del: jest.fn() } as any,
        { transaction: () => ({ execute: (cb: any) => cb({}) }) } as any,
        audit,
      ),
      stores.db as any,
      audit,
    );
    const flow = new SsoFlowService(
      providerService,
      oidcClient,
      loginService,
      sessionService,
      stores.userRepo as any,
      env,
      audit,
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [SsoOidcController],
      providers: [
        { provide: SsoFlowService, useValue: flow },
        { provide: EnvironmentService, useValue: env },
      ],
    }).compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
      { logger: false },
    );
    app.setGlobalPrefix('api');
    registerCookieShim(app.getHttpAdapter().getInstance());
    // stands in for DomainMiddleware (host -> workspace)
    app
      .getHttpAdapter()
      .getInstance()
      .addHook('onRequest', (req: any, _reply: any, done: () => void) => {
        req.raw.workspace = WORKSPACE;
        req.raw.workspaceId = WORKSPACE.id;
        done();
      });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterEach(async () => {
    await app.close();
  });

  const inject = (url: string, cookie?: string) =>
    app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });

  function cookiesOf(res: { headers: Record<string, any> }): string[] {
    const raw = res.headers['set-cookie'];
    return Array.isArray(raw) ? raw : raw ? [raw] : [];
  }

  /** Runs login -> IdP authorize -> callback like a browser would. */
  async function browserLogin(redirect = '/s/general/p/abc') {
    const login = await inject(
      `/api/sso/oidc/${PROVIDER_ID}/login?redirect=${encodeURIComponent(redirect)}`,
    );
    expect(login.statusCode).toBe(302);
    const stateCookieHeader = cookiesOf(login).find((c) =>
      c.startsWith(`${SSO_STATE_COOKIE}=`),
    );
    expect(stateCookieHeader).toBeDefined();
    const stateCookie = stateCookieHeader.split(';')[0];

    const authorize = await fetch(login.headers.location as string, {
      redirect: 'manual',
    });
    expect(authorize.status).toBe(302);
    const callback = new URL(authorize.headers.get('location'));
    expect(callback.origin).toBe(WORKSPACE_URL);

    const result = await inject(
      `${callback.pathname}${callback.search}`,
      stateCookie,
    );
    return {
      login,
      stateCookieHeader,
      stateCookie,
      callbackUrl: callback,
      result,
    };
  }

  it('signs up on first login, sets the session cookie and redirects back', async () => {
    const { login, stateCookieHeader, result } = await browserLogin();

    // login: authorization request with PKCE S256, state and nonce
    const authUrl = new URL(login.headers.location as string);
    expect(authUrl.origin + authUrl.pathname).toBe(`${idp.issuer}/authorize`);
    expect(authUrl.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(authUrl.searchParams.get('response_type')).toBe('code');
    expect(authUrl.searchParams.get('scope')).toBe('openid email profile');
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authUrl.searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/);
    expect(authUrl.searchParams.get('state')).toBeTruthy();
    expect(authUrl.searchParams.get('nonce')).toBeTruthy();
    expect(authUrl.searchParams.get('redirect_uri')).toBe(
      `${WORKSPACE_URL}/api/sso/oidc/${PROVIDER_ID}/callback`,
    );
    expect(stateCookieHeader).toMatch(/Path=\/api\/sso/);
    expect(stateCookieHeader).toMatch(/HttpOnly/);
    expect(stateCookieHeader).toMatch(/SameSite=Lax/);
    expect(stateCookieHeader).toMatch(/Max-Age=600/);
    // the verifier never travels in clear text to the IdP
    expect(login.headers.location).not.toContain(
      stateCookieHeader.split('=')[1].split('.')[0],
    );

    // callback: session cookie + redirect target
    expect(result.statusCode).toBe(302);
    expect(result.headers.location).toBe('/s/general/p/abc');
    const cookies = cookiesOf(result);
    const authCookie = cookies.find((c) => c.startsWith('authToken='));
    expect(authCookie).toMatch(/^authToken=session-for-user-1;/);
    expect(authCookie).toMatch(/HttpOnly/);
    expect(authCookie).toMatch(/SameSite=Lax/);
    expect(authCookie).toMatch(/Path=\//);
    const cleared = cookies.find((c) => c.startsWith(`${SSO_STATE_COOKIE}=`));
    expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/);

    // user + link created
    const user = stores.users.get('user-1');
    expect(user).toMatchObject({
      email: 'max.muster@gevekom.de',
      name: 'Max Muster',
      role: 'member',
      hasGeneratedPassword: true,
    });
    expect(stores.accounts).toEqual([
      expect.objectContaining({ userId: 'user-1', providerUserId: 'T1_4711' }),
    ]);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'user.login',
        metadata: { source: 'oidc', providerId: PROVIDER_ID },
      }),
    );
  });

  it('reuses the link by sub on the next login and syncs the e-mail', async () => {
    await browserLogin();
    idp.nextClaims = {
      sub: 'T1_4711',
      email: 'max.neu@gevekom.de',
      name: 'Max Muster',
    };

    const { result } = await browserLogin('/home');
    expect(result.statusCode).toBe(302);
    expect(result.headers.location).toBe('/home');
    expect(stores.users.size).toBe(1);
    expect(stores.users.get('user-1').email).toBe('max.neu@gevekom.de');
    expect(sessionService.createSessionAndToken).toHaveBeenCalledTimes(2);
  });

  it('links an existing account by e-mail once, then refuses another sub', async () => {
    stores.users.set('existing', {
      id: 'existing',
      email: 'max.muster@gevekom.de',
      name: 'Max',
      role: 'member',
      deactivatedAt: null,
      deletedAt: null,
      emailVerifiedAt: new Date(),
    });
    provider.allowSignup = false;

    const first = await browserLogin();
    expect(first.result.headers.location).toBe('/s/general/p/abc');
    expect(stores.accounts).toEqual([
      expect.objectContaining({
        userId: 'existing',
        providerUserId: 'T1_4711',
      }),
    ]);

    idp.nextClaims = { sub: 'T2_9999', email: 'max.muster@gevekom.de' };
    const second = await browserLogin();
    expect(second.result.headers.location).toBe(
      '/sso/error?code=identity_mismatch',
    );
    expect(
      cookiesOf(second.result).some((c) => c.startsWith('authToken=')),
    ).toBe(false);
  });

  it('refuses signup when disabled', async () => {
    provider.allowSignup = false;
    const { result } = await browserLogin();
    expect(result.headers.location).toBe('/sso/error?code=signup_disabled');
    expect(stores.users.size).toBe(0);
  });

  it('refuses addresses outside the allowlist', async () => {
    idp.nextClaims = { sub: 'X_1', email: 'someone@elsewhere.org' };
    const { result } = await browserLogin();
    expect(result.headers.location).toBe(
      '/sso/error?code=email_domain_not_allowed',
    );
  });

  it('refuses a login without e-mail', async () => {
    idp.nextClaims = { sub: 'X_2' };
    const { result } = await browserLogin();
    expect(result.headers.location).toBe('/sso/error?code=email_missing');
  });

  it('refuses a deactivated account', async () => {
    await browserLogin();
    stores.users.get('user-1').deactivatedAt = new Date();
    const { result } = await browserLogin();
    expect(result.headers.location).toBe('/sso/error?code=account_deactivated');
  });

  it('turns an open redirect into /home', async () => {
    const { result } = await browserLogin('//evil.example.com/x');
    expect(result.headers.location).toBe('/home');
  });

  it('rejects a callback without the state cookie', async () => {
    const { callbackUrl } = await browserLogin();
    const replay = await inject(`${callbackUrl.pathname}${callbackUrl.search}`);
    expect(replay.statusCode).toBe(302);
    expect(replay.headers.location).toBe('/sso/error?code=session_expired');
  });

  it('rejects a tampered state cookie', async () => {
    const login = await inject(`/api/sso/oidc/${PROVIDER_ID}/login`);
    const cookie = cookiesOf(login)[0].split(';')[0];
    const authorize = await fetch(login.headers.location as string, {
      redirect: 'manual',
    });
    const callback = new URL(authorize.headers.get('location'));
    const tampered =
      cookie.slice(0, -3) + (cookie.endsWith('AAA') ? 'BBB' : 'AAA');
    const result = await inject(
      `${callback.pathname}${callback.search}`,
      tampered,
    );
    expect(result.headers.location).toBe('/sso/error?code=session_expired');
    expect(idp.codes.size).toBe(1); // code never redeemed
  });

  it('rejects a mismatching state parameter', async () => {
    const login = await inject(`/api/sso/oidc/${PROVIDER_ID}/login`);
    const cookie = cookiesOf(login)[0].split(';')[0];
    const authorize = await fetch(login.headers.location as string, {
      redirect: 'manual',
    });
    const callback = new URL(authorize.headers.get('location'));
    callback.searchParams.set('state', 'forged');
    const result = await inject(
      `${callback.pathname}${callback.search}`,
      cookie,
    );
    expect(result.headers.location).toBe('/sso/error?code=idp_error');
  });

  it('rejects an id_token with a wrong nonce', async () => {
    idp.nonceOverride = 'replayed-nonce';
    const { result } = await browserLogin();
    expect(result.headers.location).toBe('/sso/error?code=idp_error');
    expect(stores.users.size).toBe(0);
  });

  it('maps an IdP error response to idp_error', async () => {
    const login = await inject(`/api/sso/oidc/${PROVIDER_ID}/login`);
    const cookie = cookiesOf(login)[0].split(';')[0];
    const state = new URL(login.headers.location as string).searchParams.get(
      'state',
    );
    const result = await inject(
      `/api/sso/oidc/${PROVIDER_ID}/callback?error=access_denied&state=${state}`,
      cookie,
    );
    expect(result.headers.location).toBe('/sso/error?code=idp_error');
  });

  it('maps a wrong client secret to idp_error', async () => {
    provider.oidcClientSecret = encryptSecret('wrong-secret', APP_SECRET);
    const { result } = await browserLogin();
    expect(result.headers.location).toBe('/sso/error?code=idp_error');
  });

  it('refuses unknown and disabled providers at login', async () => {
    const unknown = await inject(
      '/api/sso/oidc/0190a1b2-0000-7000-8000-000000000000/login',
    );
    expect(unknown.statusCode).toBe(302);
    expect(unknown.headers.location).toBe('/sso/error?code=provider_disabled');

    const notUuid = await inject('/api/sso/oidc/not-a-uuid/login');
    expect(notUuid.headers.location).toBe('/sso/error?code=provider_disabled');

    provider.isEnabled = false;
    const disabled = await inject(`/api/sso/oidc/${PROVIDER_ID}/login`);
    expect(disabled.headers.location).toBe('/sso/error?code=provider_disabled');
  });

  it('refuses a provider of another workspace', async () => {
    provider.workspaceId = 'ws-2';
    const res = await inject(`/api/sso/oidc/${PROVIDER_ID}/login`);
    expect(res.headers.location).toBe('/sso/error?code=provider_disabled');
  });

  it('refuses the callback when the provider was disabled meanwhile', async () => {
    const login = await inject(`/api/sso/oidc/${PROVIDER_ID}/login`);
    const cookie = cookiesOf(login)[0].split(';')[0];
    const authorize = await fetch(login.headers.location as string, {
      redirect: 'manual',
    });
    const callback = new URL(authorize.headers.get('location'));
    provider.isEnabled = false;
    const result = await inject(
      `${callback.pathname}${callback.search}`,
      cookie,
    );
    expect(result.headers.location).toBe('/sso/error?code=provider_disabled');
  });

  it('maps an unreachable issuer to idp_error', async () => {
    provider.oidcIssuer = 'http://127.0.0.1:1';
    const res = await inject(`/api/sso/oidc/${PROVIDER_ID}/login`);
    expect(res.headers.location).toBe('/sso/error?code=idp_error');
  });

  it('caches discovery per provider', async () => {
    const before = idp.discoveryRequests;
    await inject(`/api/sso/oidc/${PROVIDER_ID}/login`);
    await inject(`/api/sso/oidc/${PROVIDER_ID}/login`);
    expect(idp.discoveryRequests - before).toBe(1);
  });

  it('falls back to userinfo when the id_token has no e-mail', async () => {
    idp.nextClaims = { sub: 'T1_5000', name: 'Erika' };
    idp.userinfoClaims = { email: 'erika@gevekom.de', name: 'Ignored' };
    const { result } = await browserLogin();
    expect(result.headers.location).toBe('/s/general/p/abc');
    expect(stores.users.get('user-1')).toMatchObject({
      email: 'erika@gevekom.de',
      name: 'Erika',
    });
  });

  it('reports email_missing when userinfo fails as well', async () => {
    idp.nextClaims = { sub: 'T1_5001' };
    idp.userinfoClaims = null;
    const { result } = await browserLogin();
    expect(result.headers.location).toBe('/sso/error?code=email_missing');
  });

  it('accepts a legacy plaintext client secret', async () => {
    provider.oidcClientSecret = CLIENT_SECRET;
    const { result } = await browserLogin();
    expect(result.headers.location).toBe('/s/general/p/abc');
  });

  it('maps an undecryptable client secret to idp_error', async () => {
    provider.oidcClientSecret = encryptSecret(
      CLIENT_SECRET,
      'another-app-secret-'.padEnd(40, 'q'),
    );
    const res = await inject(`/api/sso/oidc/${PROVIDER_ID}/login`);
    expect(res.headers.location).toBe('/sso/error?code=idp_error');
  });

  it('re-discovers when the provider configuration changes', async () => {
    const before = idp.discoveryRequests;
    await inject(`/api/sso/oidc/${PROVIDER_ID}/login`);
    provider.oidcClientSecret = encryptSecret('rotated', APP_SECRET);
    await inject(`/api/sso/oidc/${PROVIDER_ID}/login`);
    expect(idp.discoveryRequests - before).toBe(2);
  });

  it('maps a provider without secret to idp_error', async () => {
    provider.oidcClientSecret = null;
    const res = await inject(`/api/sso/oidc/${PROVIDER_ID}/login`);
    expect(res.headers.location).toBe('/sso/error?code=idp_error');
  });

  describe('group sync (docmost_spaces claim)', () => {
    beforeEach(() => {
      provider.groupSync = true;
    });

    it('requests the docmost_spaces scope only when group sync is on', async () => {
      idp.nextClaims = { sub: 'T1_7100', email: 'scope@gevekom.de', docmost_spaces: [SPACE_A] };
      const { login } = await browserLogin();
      expect(new URL(login.headers.location as string).searchParams.get('scope')).toBe(
        'openid email profile docmost_spaces',
      );
    });

    it('signs up with spaces: user lands in the managed reader groups', async () => {
      idp.nextClaims = {
        sub: 'T1_7000',
        email: 'leser@gevekom.de',
        docmost_spaces: [SPACE_A, SPACE_B],
      };
      const { result } = await browserLogin();
      expect(result.headers.location).toBe('/s/general/p/abc');
      expect(spaceRepo.roleOf('user-1', SPACE_A)).toBe('reader');
      expect(spaceRepo.roleOf('user-1', SPACE_B)).toBe('reader');
      expect(
        spaceRepo.groups.map((g) => [g.name, g.scimExternalId, g.isExternal]),
      ).toEqual([
        ['Vertrieb · Leser (Portal)', managedGroupExternalId(SPACE_A), true],
        ['Technik · Leser (Portal)', managedGroupExternalId(SPACE_B), true],
      ]);
    });

    it('re-login with fewer spaces removes the lost read access', async () => {
      idp.nextClaims = {
        sub: 'T1_7001',
        email: 'leser@gevekom.de',
        docmost_spaces: [SPACE_A, SPACE_B],
      };
      await browserLogin();
      idp.nextClaims = { ...idp.nextClaims, docmost_spaces: [SPACE_B] };

      const { result } = await browserLogin();
      expect(result.headers.location).toBe('/s/general/p/abc');
      expect(spaceRepo.roleOf('user-1', SPACE_A)).toBeUndefined();
      expect(spaceRepo.roleOf('user-1', SPACE_B)).toBe('reader');
      expect(groupUserService.revokeRealtimeAccess).toHaveBeenCalledWith(
        ['user-1'],
        { spaceIds: [SPACE_A], pageIds: [] },
      );
    });

    it('an empty claim prevents the signup', async () => {
      idp.nextClaims = {
        sub: 'T1_7002',
        email: 'leser@gevekom.de',
        docmost_spaces: [],
      };
      const { result } = await browserLogin();
      expect(result.headers.location).toBe('/sso/error?code=no_space_access');
      expect(stores.users.size).toBe(0);
      expect(spaceRepo.groups).toHaveLength(0);
    });

    it('an existing user with an empty claim keeps the account but loses read access', async () => {
      idp.nextClaims = {
        sub: 'T1_7003',
        email: 'leser@gevekom.de',
        docmost_spaces: [SPACE_A],
      };
      await browserLogin();
      idp.nextClaims = { ...idp.nextClaims, docmost_spaces: [] };
      const { result } = await browserLogin();
      expect(result.headers.location).toBe('/s/general/p/abc');
      expect(spaceRepo.roleOf('user-1', SPACE_A)).toBeUndefined();
    });

    it('an existing user without the claim keeps the memberships', async () => {
      idp.nextClaims = {
        sub: 'T1_7004',
        email: 'leser@gevekom.de',
        docmost_spaces: [SPACE_A],
      };
      await browserLogin();
      idp.nextClaims = { sub: 'T1_7004', email: 'leser@gevekom.de' };
      const { result } = await browserLogin();
      expect(result.headers.location).toBe('/s/general/p/abc');
      expect(spaceRepo.roleOf('user-1', SPACE_A)).toBe('reader');
    });
  });

  describe('concurrent first logins', () => {
    /** Starts n logins and runs their callbacks in parallel. */
    async function parallelCallbacks(
      claimsPerLogin: Record<string, unknown>[],
    ) {
      const prepared = [];
      for (const claims of claimsPerLogin) {
        idp.nextClaims = claims;
        const login = await inject(`/api/sso/oidc/${PROVIDER_ID}/login`);
        const cookie = cookiesOf(login)[0].split(';')[0];
        const authorize = await fetch(login.headers.location as string, {
          redirect: 'manual',
        });
        const callback = new URL(authorize.headers.get('location'));
        prepared.push({
          cookie,
          path: `${callback.pathname}${callback.search}`,
        });
      }
      return Promise.all(prepared.map((p) => inject(p.path, p.cookie)));
    }

    it('6 parallel callbacks for the same new person create exactly one user', async () => {
      const claims = {
        sub: 'T1_8000',
        email: 'parallel@gevekom.de',
        name: 'Par Allel',
      };
      const results = await parallelCallbacks(Array(6).fill(claims));

      expect(results.map((r) => r.headers.location)).toEqual(
        Array(6).fill('/home'),
      );
      expect(stores.users.size).toBe(1);
      expect(stores.accounts).toHaveLength(1);
      expect(sessionService.createSessionAndToken).toHaveBeenCalledTimes(6);
      expect(
        audit.log.mock.calls.filter(([p]) => p.event === 'user.created'),
      ).toHaveLength(1);
    });

    it('parallel first logins with different subs for one e-mail: one wins, the rest identity_mismatch', async () => {
      const results = await parallelCallbacks(
        ['T1_9001', 'T1_9002', 'T1_9003'].map((sub) => ({
          sub,
          email: 'shared@gevekom.de',
        })),
      );
      const locations = results.map((r) => r.headers.location).sort();
      expect(locations).toEqual([
        '/home',
        '/sso/error?code=identity_mismatch',
        '/sso/error?code=identity_mismatch',
      ]);
      expect(stores.users.size).toBe(1);
      expect(stores.accounts).toHaveLength(1);
    });
  });
});

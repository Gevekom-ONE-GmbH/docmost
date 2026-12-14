import { isLocalHttpIssuerAllowed, validateIssuer } from './sso-issuer.util';

describe('validateIssuer', () => {
  it.each([
    ['https://auth.example.com', 'production'],
    ['https://auth.example.com/realms/x', 'production'],
    ['  https://auth.example.com/  ', 'production'],
    ['http://localhost:8080', 'development'],
    ['http://127.0.0.1:9000/oidc', 'test'],
    ['http://[::1]:9000', 'development'],
  ])('accepts %p in %s', (raw, env) => {
    const result = validateIssuer(raw, env);
    expect(result).toEqual({ issuer: raw.trim() });
  });

  it.each([
    ['http://localhost:8080', 'production', 'https'],
    ['http://auth.example.com', 'development', 'https'],
    ['ftp://auth.example.com', 'development', 'https'],
    ['not a url', 'development', 'valid URL'],
    ['', 'development', 'valid URL'],
    [undefined, 'development', 'valid URL'],
    ['https://user:pw@auth.example.com', 'production', 'credentials'],
    ['https://auth.example.com?x=1', 'production', 'query'],
    ['https://auth.example.com#frag', 'production', 'query'],
  ])('rejects %p in %s', (raw, env, message) => {
    const result = validateIssuer(raw as any, env);
    expect('error' in result && result.error).toContain(message);
  });
});

describe('isLocalHttpIssuerAllowed', () => {
  it('only allows local hosts outside production', () => {
    expect(isLocalHttpIssuerAllowed(new URL('http://localhost'), 'test')).toBe(
      true,
    );
    expect(
      isLocalHttpIssuerAllowed(new URL('http://localhost'), 'production'),
    ).toBe(false);
    expect(
      isLocalHttpIssuerAllowed(new URL('http://example.com'), 'test'),
    ).toBe(false);
  });
});

import { resolveRedirect, sanitizeRedirect } from './sso-redirect.util';

describe('sanitizeRedirect', () => {
  it.each([
    ['/home', '/home'],
    ['/s/general/p/page-abc123', '/s/general/p/page-abc123'],
    ['/s/x/p/y?commentId=1#c-1', '/s/x/p/y?commentId=1#c-1'],
    ['/a/../b', '/b'],
    ['/%2F%2Fevil.com', '/%2F%2Fevil.com'],
    ['/settings/../home?x=https://evil.com', '/home?x=https://evil.com'],
  ])('accepts same-origin path %p', (input, expected) => {
    expect(sanitizeRedirect(input)).toBe(expected);
  });

  it.each([
    ['protocol-relative', '//evil.com'],
    ['protocol-relative with path', '//evil.com/home'],
    ['backslash host', '/\\evil.com'],
    ['double backslash', '\\\\evil.com'],
    ['backslash in path', '/foo\\bar'],
    ['absolute https', 'https://evil.com'],
    ['javascript scheme', 'javascript:alert(1)'],
    ['data scheme', 'data:text/html,hi'],
    ['relative without slash', 'home'],
    ['empty', ''],
    ['tab trick', '/\t/evil.com'],
    ['newline', '/home\nSet-Cookie: x=1'],
    ['null byte', '/home\u0000'],
    ['dot-segment collapse', '/..//evil.com'],
    ['dot-segment collapse deeper', '/a/../..//evil.com/x'],
    ['too long', '/' + 'a'.repeat(2048)],
  ])('rejects %s', (_label, input) => {
    expect(sanitizeRedirect(input)).toBeNull();
  });

  it.each([undefined, null, 42, ['/home'], { url: '/home' }])(
    'rejects non-string %p',
    (input) => {
      expect(sanitizeRedirect(input)).toBeNull();
    },
  );

  it('rejects input the URL parser cannot handle', () => {
    const spy = jest.spyOn(global, 'URL' as any).mockImplementationOnce(() => {
      throw new TypeError('Invalid URL');
    });
    try {
      expect(sanitizeRedirect('/home')).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it('rejects when parsing changes the origin', () => {
    const spy = jest.spyOn(global, 'URL' as any).mockImplementationOnce(
      () =>
        ({
          origin: 'https://evil.com',
          pathname: '/',
          search: '',
          hash: '',
        }) as any,
    );
    try {
      expect(sanitizeRedirect('/home')).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('resolveRedirect', () => {
  it('falls back to /home', () => {
    expect(resolveRedirect(undefined)).toBe('/home');
    expect(resolveRedirect('//evil.com')).toBe('/home');
  });

  it('keeps a valid path', () => {
    expect(resolveRedirect('/settings/account')).toBe('/settings/account');
  });
});

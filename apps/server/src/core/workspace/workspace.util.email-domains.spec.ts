import {
  isValidEmailDomainEntry,
  normalizeEmailDomainEntry,
} from './workspace.util';

// Gevekom B11: workspace e-mail allowlist accepts domains and full addresses
describe('email allowlist entries', () => {
  it.each([
    [' Gevekom.DE ', 'gevekom.de'],
    ['@svntn.ai', 'svntn.ai'],
    ['Markus.Enderlein@Gevekom.de', 'markus.enderlein@gevekom.de'],
    [undefined, ''],
  ])('normalizes %p to %p', (input, expected) => {
    expect(normalizeEmailDomainEntry(input as any)).toBe(expected);
  });

  it.each([
    'gevekom.de',
    'svntn.ai',
    'my.hey-contact-heroes.de',
    'markus.enderlein@gevekom.de',
    "o'brien+wiki@svntn.ai",
  ])('accepts %p', (entry) => {
    expect(isValidEmailDomainEntry(entry)).toBe(true);
  });

  it.each([
    '',
    'localhost',
    'gevekom',
    '-bad.de',
    'bad-.de',
    'with space.de',
    'a@b@c.de',
    '@gevekom.de',
    'max@',
    'max@localhost',
    '.max@gevekom.de',
    'max.@gevekom.de',
    'ma..x@gevekom.de',
    'ma x@gevekom.de',
    'x'.repeat(65) + '@gevekom.de',
    'a'.repeat(250) + '.de',
    'https://gevekom.de',
  ])('rejects %p', (entry) => {
    expect(isValidEmailDomainEntry(entry)).toBe(false);
  });

  it('normalize + validate + dedupe like WorkspaceService.update', () => {
    const input = [
      'svntn.ai',
      'SVNTN.AI',
      '@svntn.ai',
      'Markus.Enderlein@gevekom.de',
    ];
    const normalized = [...new Set(input.map(normalizeEmailDomainEntry))];
    expect(normalized).toEqual(['svntn.ai', 'markus.enderlein@gevekom.de']);
    expect(normalized.every(isValidEmailDomainEntry)).toBe(true);
  });
});

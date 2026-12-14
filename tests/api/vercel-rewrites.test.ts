// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { pathToRegexp, type Key } from 'path-to-regexp';
import vercelConfig from '../../vercel.json';

// Mirrors @vercel/routing-utils `sourceToRegex`: path-to-regexp v6, case-sensitive, strict, '/' delimiter.
const compiled = vercelConfig.rewrites.map((rule) => {
  const keys: Key[] = [];
  const regex = pathToRegexp(rule.source, keys, { strict: true, sensitive: true, delimiter: '/' });
  return { ...rule, regex, keys };
});

/** Runs the real vercel.json rewrites in order (first match wins); returns the destination or null. */
function rewrite(pathname: string): string | null {
  for (const rule of compiled) {
    const match = rule.regex.exec(pathname);
    if (!match) continue;
    const params = new Map(rule.keys.map((key, i) => [String(key.name), match[i + 1] ?? '']));
    return rule.destination.replace(/:([A-Za-z_]\w*)/g, (token, name: string) =>
      params.has(name) ? (params.get(name) as string) : token
    );
  }
  return null;
}

describe('vercel.json rewrite table', () => {
  it.each([
    '/wp-login.php',
    '/index.PHP',
    '/.env',
    '/.env.local',
    '/.git/config',
    '/wp-admin',
    '/wp-admin/x',
  ])('routes bot probe %s to the edge-cacheable probe 404', (pathname) => {
    expect(rewrite(pathname)).toBe('/api/not-found?probe=1');
  });

  it.each([
    ['/collection/php-lamp', '/api/collection?id=php-lamp'],
    ['/products/x.php', '/api/product?id=x.php'],
    ['/blog/a.php', '/api/journal?id=a.php'],
  ])('keeps real route %s on its handler ahead of the probe rules', (pathname, destination) => {
    expect(rewrite(pathname)).toBe(destination);
  });

  it('leaves /api paths untouched', () => {
    expect(rewrite('/api/x.php')).toBeNull();
  });

  it.each(['/xphp', '/.environment', '/wp-admin-guide'])(
    'sends look-alike %s to the plain, uncached 404 (no probe flag)',
    (pathname) => {
      expect(rewrite(pathname)).toBe('/api/not-found');
    }
  );
});

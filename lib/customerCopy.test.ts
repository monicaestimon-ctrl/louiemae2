// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { DAMAGE_GUARANTEE, RETURNS_SHIPPING, RETURNS_WINDOW } from './customerCopy';

it('matches the approved return and damage guarantee copy in public/terms.html', () => {
  const html = readFileSync(resolve(process.cwd(), 'public/terms.html'), 'utf8');
  const text = html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
  expect(text).toContain(RETURNS_WINDOW);
  expect(text).toContain(RETURNS_SHIPPING);
  expect(text).toContain(DAMAGE_GUARANTEE);
});

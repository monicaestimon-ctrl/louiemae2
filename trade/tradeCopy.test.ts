// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const app = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'app.ts'), 'utf8');

describe('trade site copy stays truthful', () => {
  it('promises no flat discount, empty meters, sample trends or toast-only requests', () => {
    expect(app).not.toMatch(/\d+% off retail/i);
    expect(app).not.toMatch(/width:\s*'0%'/);
    expect(app).not.toMatch(/this month \(sample\)/);
    expect(app).not.toMatch(/COM request noted/);
  });

  it('shows tax exemption only from the approved server account, never a local tray flag', () => {
    expect(app).not.toMatch(/tray\.taxExempt|taxExempt:\s*false/);
    expect(app).toMatch(/ctx\.me\.taxExemptApproved===true\?'Exempt/);
  });
});

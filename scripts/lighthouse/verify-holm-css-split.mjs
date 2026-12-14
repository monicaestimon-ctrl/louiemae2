/**
 * Guards the HOLM stylesheet split (trade/critical.css → trade/app.css → lazy trade/editors.css).
 *
 * 1. Every selector in editors.css must name at least one class that no module outside the lazy
 *    editors chunk can render. editors.css only arrives with trade/editors.ts, so a selector whose
 *    classes all appear in a startup or other deferred module (Create board, Tray, Manage, shared
 *    boards, house staff) would leave that screen unstyled until someone opens an editor.
 * 2. critical.css loads before app.css, so a selector declared in both with a different value for
 *    the same property is silently overridden by app.css: the critical value is dead and the first
 *    paint shifts. Such duplicates must agree (or live in one file).
 *
 * Usage detection is deliberately conservative: a class counts as used by a module when its name
 * appears as a word in any string or template literal of that module, and a literal ending in
 * "prefix-" or "prefix-${…}" counts as using every class that starts with that prefix.
 */
import { readFile, readdir } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CODE = /\.(?:[cm]?[jt]sx?)$/;
const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.node\.mjs$/;

/** Parse CSS into flat rules: { context, selectors, decls: Map(prop → value) }, plus keyframe names. */
export function parseCss(source) {
  const css = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  const keyframes = new Set();
  let i = 0;
  function block(context) {
    while (i < css.length) {
      const open = css.indexOf('{', i);
      const close = css.indexOf('}', i);
      if (close !== -1 && (open === -1 || close < open)) {
        i = close + 1;
        return;
      }
      if (open === -1) {
        i = css.length;
        return;
      }
      const prelude = css.slice(i, open).trim();
      i = open + 1;
      if (/^@keyframes\b/i.test(prelude) || /^@-webkit-keyframes\b/i.test(prelude)) {
        keyframes.add(prelude.split(/\s+/)[1]);
        skipBlock();
      } else if (/^@(?:media|supports|container|layer)\b/i.test(prelude)) {
        block(context ? `${context} ${prelude}` : prelude);
      } else if (prelude.startsWith('@')) {
        skipBlock();
      } else {
        const end = css.indexOf('}', i);
        const body = css.slice(i, end);
        i = end + 1;
        const decls = new Map();
        for (const part of body.split(';')) {
          const colon = part.indexOf(':');
          if (colon === -1) continue;
          decls.set(part.slice(0, colon).trim().toLowerCase(), part.slice(colon + 1).trim().replace(/\s+/g, ' '));
        }
        rules.push({ context: context || '', selectors: splitSelectors(prelude), decls });
      }
    }
  }
  function skipBlock() {
    let depth = 1;
    while (i < css.length && depth) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') depth--;
      i++;
    }
  }
  block('');
  return { rules, keyframes };
}

function splitSelectors(prelude) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let k = 0; k < prelude.length; k++) {
    if (prelude[k] === '(') depth++;
    else if (prelude[k] === ')') depth--;
    else if (prelude[k] === ',' && !depth) {
      out.push(prelude.slice(start, k).trim().replace(/\s+/g, ' '));
      start = k + 1;
    }
  }
  out.push(prelude.slice(start).trim().replace(/\s+/g, ' '));
  return out.filter(Boolean);
}

/** Class names a selector requires (ignoring those only inside :not()/:is()-style functions). */
export function selectorClasses(selector) {
  let bare = selector;
  // Strip functional pseudo-classes whose arguments don't have to match (:not, :has, :is, :where).
  for (let guard = 0; guard < 10 && /:(?:not|has|is|where)\(/.test(bare); guard++)
    bare = bare.replace(/:(?:not|has|is|where)\([^()]*\)/g, '');
  bare = bare.replace(/\[[^\]]*\]/g, '');
  return [...bare.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]);
}

/** Text of every string and template literal in a JS/TS module (template expressions are lexed as code). */
export function stringLiterals(source) {
  const out = [];
  const stack = []; // brace depth per open template expression
  let i = 0;
  let depth = 0;
  let buf = '';
  const n = source.length;
  function template() {
    buf = '';
    while (i < n) {
      const c = source[i];
      if (c === '\\') {
        buf += source.slice(i, i + 2);
        i += 2;
      } else if (c === '`') {
        out.push(buf);
        i++;
        return;
      } else if (c === '$' && source[i + 1] === '{') {
        // Keep a marker so "prefix-${x}" is visible as a prefix use.
        out.push(buf + '${');
        i += 2;
        stack.push(depth);
        depth = 0;
        return;
      } else {
        buf += c;
        i++;
      }
    }
  }
  while (i < n) {
    const c = source[i];
    if (c === '/' && source[i + 1] === '/') {
      i = source.indexOf('\n', i);
      if (i === -1) break;
    } else if (c === '/' && source[i + 1] === '*') {
      i = source.indexOf('*/', i + 2);
      if (i === -1) break;
      i += 2;
    } else if (c === '"' || c === "'") {
      let k = i + 1;
      let s = '';
      while (k < n && source[k] !== c && source[k] !== '\n') {
        if (source[k] === '\\') {
          s += source.slice(k, k + 2);
          k += 2;
        } else s += source[k++];
      }
      out.push(s);
      i = k + 1;
    } else if (c === '`') {
      i++;
      template();
    } else if (c === '{') {
      depth++;
      i++;
    } else if (c === '}') {
      if (!depth && stack.length) {
        depth = stack.pop();
        i++;
        template();
      } else {
        depth--;
        i++;
      }
    } else i++;
  }
  return out;
}

/** Words used as class names (and "prefix-" wildcards) in one module's literals. */
export function classUsage(source, { html = false } = {}) {
  const words = new Set();
  const prefixes = new Set();
  const texts = html ? [source] : stringLiterals(source);
  for (const text of texts) {
    for (const m of text.matchAll(/(?<![\w-])(-?[_a-zA-Z][\w-]*)/g)) words.add(m[1]);
    for (const m of text.matchAll(/(?<![\w-])([_a-zA-Z][\w-]*-)(?:\$\{|$)/g)) prefixes.add(m[1]);
  }
  return { words, prefixes };
}

const IMPORT = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|\b(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]/g;

function resolveImport(from, spec) {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(from), spec);
  for (const candidate of [base, ...['.ts', '.tsx', '.js', '.jsx', '.mjs'].map((e) => base + e), ...['/index.ts', '/index.tsx', '/index.js'].map((e) => base + e)]) {
    if (existsSync(candidate) && statSync(candidate).isFile() && CODE.test(candidate)) return candidate;
  }
  return null;
}

async function reach(entries, stopAt = new Set()) {
  const seen = new Set();
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file) || stopAt.has(file)) continue;
    seen.add(file);
    const source = await readFile(file, 'utf8');
    for (const m of source.matchAll(IMPORT)) {
      const target = resolveImport(file, m[1] || m[2] || m[3]);
      if (target && !seen.has(target)) queue.push(target);
    }
  }
  return seen;
}

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else out.push(full);
  }
  return out;
}

/**
 * Pure audit. `modules` are { file, source, html? } for every module that can render without
 * editors.css. Returns human-readable violations (empty when the split is sound).
 */
export function auditSplit({ editorsCss, criticalCss, appCss, modules }) {
  const violations = [];
  const words = new Set();
  const prefixes = new Set();
  const usedBy = new Map();
  for (const mod of modules) {
    const usage = classUsage(mod.source, { html: mod.html });
    for (const w of usage.words) {
      words.add(w);
      if (!usedBy.has(w)) usedBy.set(w, mod.file);
    }
    for (const p of usage.prefixes) {
      prefixes.add(p);
      if (!usedBy.has(p + '*')) usedBy.set(p + '*', mod.file);
    }
  }
  const outside = (cls) => words.has(cls) || [...prefixes].some((p) => cls.startsWith(p));
  const where = (cls) => usedBy.get(cls) || usedBy.get([...prefixes].find((p) => cls.startsWith(p)) + '*');

  const editors = parseCss(editorsCss);
  for (const rule of editors.rules) {
    for (const selector of rule.selectors) {
      const classes = selectorClasses(selector);
      if (!classes.length) {
        violations.push(`editors.css: "${selector}" has no class, so it would restyle startup screens once editors load`);
        continue;
      }
      if (classes.every(outside))
        violations.push(
          `editors.css: "${selector}" ${rule.context ? `(${rule.context}) ` : ''}is used outside the lazy editors chunk (${classes
            .map((c) => `.${c} in ${where(c)}`)
            .join(', ')}); move it to app.css`
        );
    }
  }
  const startupCss = criticalCss + '\n' + appCss;
  for (const name of editors.keyframes)
    if (new RegExp(`animation(?:-name)?\\s*:[^;}]*(?<![\\w-])${name}(?![\\w-])`).test(startupCss))
      violations.push(`editors.css: @keyframes ${name} is referenced by critical.css/app.css; move it to app.css`);

  const critical = new Map();
  for (const rule of parseCss(criticalCss).rules)
    for (const selector of rule.selectors) {
      const key = `${rule.context}|${selector}`;
      critical.set(key, new Map([...(critical.get(key) || []), ...rule.decls]));
    }
  for (const rule of parseCss(appCss).rules)
    for (const selector of rule.selectors) {
      const first = critical.get(`${rule.context}|${selector}`);
      if (!first) continue;
      for (const [prop, value] of rule.decls)
        if (first.has(prop) && first.get(prop) !== value)
          violations.push(
            `critical.css/app.css: "${selector}"${rule.context ? ` (${rule.context})` : ''} sets ${prop} to "${first.get(prop)}" in critical.css but app.css (loaded later) overrides it with "${value}"`
          );
    }
  return violations;
}

export async function verifyHolmCssSplit(root = process.cwd()) {
  const trade = path.join(root, 'trade');
  const editorsEntry = path.join(trade, 'editors.ts');
  const startup = await reach([path.join(trade, 'main.tsx')], new Set([editorsEntry]));
  const editorReach = await reach([editorsEntry]);
  const editorOnly = new Set([...editorReach].filter((f) => !startup.has(f)));
  const candidates = new Set(startup);
  for (const file of await walk(trade))
    if ((CODE.test(file) || file.endsWith('.html')) && !TEST.test(file) && !editorOnly.has(file)) candidates.add(file);
  const modules = [];
  for (const file of candidates)
    modules.push({ file: path.relative(root, file).replaceAll('\\', '/'), source: await readFile(file, 'utf8'), html: file.endsWith('.html') });
  const [editorsCss, criticalCss, appCss] = await Promise.all(
    ['editors.css', 'critical.css', 'app.css'].map((f) => readFile(path.join(trade, f), 'utf8'))
  );
  return {
    violations: auditSplit({ editorsCss, criticalCss, appCss, modules }),
    editorOnly: [...editorOnly].map((f) => path.relative(root, f).replaceAll('\\', '/')).sort(),
    scanned: modules.length,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { violations, editorOnly, scanned } = await verifyHolmCssSplit();
  if (violations.length) {
    console.error(`HOLM CSS split is unsound (${violations.length}):\n- ${violations.join('\n- ')}`);
    process.exit(1);
  }
  console.log(`HOLM CSS split verified: editors.css is used only by ${editorOnly.length} editor-only modules (${editorOnly.join(', ')}); ${scanned} other modules scanned; critical.css and app.css agree.`);
}

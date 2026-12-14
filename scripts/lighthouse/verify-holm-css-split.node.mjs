import assert from 'node:assert/strict';
import test from 'node:test';
import { auditSplit, classUsage, verifyHolmCssSplit } from './verify-holm-css-split.mjs';

const mod = (source, file = 'trade/app.ts') => ({ file, source });

test('flags editor selectors whose classes a startup module renders', () => {
  const violations = auditSplit({
    editorsCss: '.share{padding:28px}\n.sx-share .modecards{margin:0}\n.modecard.on{border-color:red}',
    criticalCss: '',
    appCss: '',
    modules: [mod('html`<form className="sheet share">`; const c = "modecard" + (on ? " on" : "")')],
  });
  assert.equal(violations.length, 2);
  assert.match(violations[0], /"\.share" is used outside/);
  assert.match(violations[1], /"\.modecard\.on" is used outside/);
});

test('treats template and concatenation prefixes as uses of every matching class', () => {
  const { prefixes } = classUsage('const a = `pl-${kind}`; const b = "sx-" + name;');
  assert.deepEqual([...prefixes].sort(), ['pl-', 'sx-']);
  const violations = auditSplit({ editorsCss: '.pl-side{}', criticalCss: '', appCss: '', modules: [mod('`pl-${kind}`')] });
  assert.equal(violations.length, 1);
});

test('ignores words in comments and identifiers but not in markup', () => {
  const clean = auditSplit({ editorsCss: '.layer{}', criticalCss: '', appCss: '', modules: [mod('// layer\nconst layer = 1;')] });
  assert.deepEqual(clean, []);
  const html = auditSplit({ editorsCss: '.layer{}', criticalCss: '', appCss: '', modules: [{ file: 'trade/index.html', source: '<div class="layer">', html: true }] });
  assert.equal(html.length, 1);
});

test('flags classless editor selectors and startup animations defined only in editors.css', () => {
  const violations = auditSplit({
    editorsCss: 'dialog{margin:0}\n@keyframes ring{to{opacity:0}}',
    criticalCss: '',
    appCss: '.pulse{animation:ring 1s infinite}',
    modules: [],
  });
  assert.equal(violations.length, 2);
});

test('flags critical.css values that app.css silently overrides', () => {
  const violations = auditSplit({
    editorsCss: '',
    criticalCss: '.rh-card h3{font-size:30px;margin-top:0}\n@media (max-width:760px){.hf h1{font-size:40px}}',
    appCss: '.rh-card h3{font-size:32px;margin-top:0}\n@media (max-width:760px){.hf h1{font-size:40px}}\n.hf h1{font-size:60px}',
    modules: [],
  });
  assert.equal(violations.length, 1);
  assert.match(violations[0], /"\.rh-card h3" sets font-size to "30px"/);
});

test('the committed HOLM stylesheets are split soundly', async () => {
  const { violations, editorOnly } = await verifyHolmCssSplit();
  assert.deepEqual(violations, []);
  assert.ok(editorOnly.includes('trade/editors.ts'));
  assert.ok(!editorOnly.includes('trade/app.ts'));
  assert.ok(!editorOnly.includes('trade/editorShared.ts'), 'shared board previews render outside the editors chunk');
});

/* global document */
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

/** Read the split HOLM stylesheets in exact production cascade order. */
export async function readHolmStyles({ includeEditors = false } = {}) {
  const files = [
    'trade/critical.css',
    'trade/app.css',
    ...(includeEditors ? ['trade/editors.css'] : []),
  ];
  return (await Promise.all(files.map((file) => readFile(file, 'utf8')))).join('\n');
}

/**
 * esbuild plugin for fixtures that bundle the whole HOLM app without code splitting. esbuild
 * inlines import('./editors'), so a plain CSS import would put editors.css into the startup CSS
 * and hide a style that production only delivers with the editors chunk. Instead the stylesheet
 * is appended when the editors module itself evaluates, exactly when Vite would load it.
 */
export const editorStylesWithChunk = {
  name: 'editor-styles-with-chunk',
  setup(b) {
    b.onResolve({ filter: /(^|\/)editors\.css$/ }, () => ({ path: 'editors.css', namespace: 'lazy-editor-css' }));
    b.onLoad({ filter: /.*/, namespace: 'lazy-editor-css' }, async () => ({
      loader: 'js',
      contents: `const style=document.createElement('style');style.dataset.holmEditors='';style.textContent=${JSON.stringify(await readFile('trade/editors.css', 'utf8'))};document.head.append(style);`,
    }));
  },
};

/** A selector only editors.css defines; its absence proves a page runs on startup styles alone. */
export const EDITOR_ONLY_SELECTOR = '.pl-side';

/** A selector only app.css defines; its presence proves app styles arrived before editors. */
export const APP_ONLY_SELECTOR = '.pin-open';

/**
 * Locate and validate the built HOLM stylesheet chunks in production cascade order:
 * critical (trade-*.css) -> app (app-*.css) -> lazy editors (editors-*.css).
 */
export async function readBuiltHolmStartupStyles(assetsDir = 'dist/assets') {
  const assets = await readdir(assetsDir).catch((cause) => {
    throw new Error('Missing production assets. Run "npm run build" first.', { cause });
  });
  const criticalFile = assets.find((file) => /^trade-.*\.css$/.test(file));
  const appFile = assets.find((file) => /^app-.*\.css$/.test(file));
  const editorsFile = assets.find((file) => /^editors-.*\.css$/.test(file));
  assert.ok(criticalFile, `Missing ${assetsDir}/trade-*.css. Run "npm run build" first.`);
  assert.ok(appFile, `Missing ${assetsDir}/app-*.css. Run "npm run build" first.`);
  assert.ok(editorsFile, `Missing ${assetsDir}/editors-*.css. Run "npm run build" first.`);
  const [criticalCss, appCss, editorsCss] = await Promise.all(
    [criticalFile, appFile, editorsFile].map((file) => readFile(`${assetsDir}/${file}`, 'utf8'))
  );
  assert.ok(!criticalCss.includes(EDITOR_ONLY_SELECTOR), `${criticalFile} must not include editor-only CSS`);
  assert.ok(!appCss.includes(EDITOR_ONLY_SELECTOR), `${appFile} must not include editor-only CSS`);
  assert.ok(appCss.includes(APP_ONLY_SELECTOR), `${appFile} must include HOLM app styles (${APP_ONLY_SELECTOR})`);
  assert.ok(editorsCss.includes(EDITOR_ONLY_SELECTOR), `${editorsFile} must include editor-only CSS (${EDITOR_ONLY_SELECTOR})`);
  return {
    criticalFile,
    appFile,
    editorsFile,
    criticalCss,
    appCss,
    editorsCss,
    startupStyles: `${criticalCss}\n${appCss}`,
  };
}

/** In-page check (pass to page.evaluate) that a CSS rule with the exact selector is present. */
export function editorStylesLoaded(selector) {
  return [...document.styleSheets].some((sheet) => {
    try {
      return [...sheet.cssRules].some((rule) => rule.selectorText === selector);
    } catch {
      return false;
    }
  });
}

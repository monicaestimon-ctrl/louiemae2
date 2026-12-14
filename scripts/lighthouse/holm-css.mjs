/* global document */
import { readFile } from 'node:fs/promises';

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

/** In-page check (pass to page.evaluate) that no editors.css rule is present. */
export function editorStylesLoaded(selector) {
  return [...document.styleSheets].some((sheet) => {
    try {
      return [...sheet.cssRules].some((rule) => rule.selectorText === selector);
    } catch {
      return false;
    }
  });
}

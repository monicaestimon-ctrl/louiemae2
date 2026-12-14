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

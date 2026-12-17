import { test } from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { parse } from 'acorn';

test('all bundled scripts parse as ECMAScript 2020 for older Android WebView', async () => {
  const directory = new URL('../app/src/main/assets/js/', import.meta.url);
  for (const name of await readdir(directory)) {
    if (!name.endsWith('.js')) continue;
    parse(await readFile(new URL(name, directory), 'utf8'), { ecmaVersion: 2020, sourceType: 'module' });
  }
});

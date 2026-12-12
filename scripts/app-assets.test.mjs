import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';

test('起動時にキャッシュを更新するモジュール一覧にすべてのアプリのモジュールが含まれる', async () => {
  const [markup, files] = await Promise.all([
    readFile(new URL('../app.html', import.meta.url), 'utf8'),
    readdir(new URL('../src/', import.meta.url)),
  ]);
  const manifest = markup.match(/<meta name="app-modules" content="([^"]+)">/);
  assert.ok(manifest);
  assert.deepEqual(manifest[1].trim().split(/\s+/).sort(), files.filter(file => file.endsWith('.js')).sort());
});

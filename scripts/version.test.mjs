import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { appVersion, loadDataVersions } from '../src/version.js';

test('アプリケーションバージョンは MAJOR.MINOR.PATCH 形式', () => {
  assert.match(appVersion, /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/);
});

test('配布する教材のリビジョンを読み込める', async context => {
  const file = new URL('../data/versions.json', import.meta.url);
  const contents = await readFile(file, 'utf8');
  context.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.href, file.href);
    return new Response(contents);
  });

  assert.deepEqual(await loadDataVersions(), JSON.parse(contents));
});

test('単語と英文のリビジョンを独立して読み込む', async context => {
  const versions = { vocabulary: 2, sentences: 3 };
  context.mock.method(globalThis, 'fetch', async () => Response.json(versions));

  assert.deepEqual(await loadDataVersions(), versions);
});

test('教材リビジョンの欠落、文字列、正の整数以外を拒否する', async context => {
  const fetchMock = context.mock.method(globalThis, 'fetch');
  for (const invalid of [{}, { vocabulary: '1', sentences: 1 }, { vocabulary: 1, sentences: 0 },
    { vocabulary: 1, sentences: 1.5 }, { vocabulary: -1, sentences: 1 }]) {
    fetchMock.mock.mockImplementationOnce(async () => Response.json(invalid));
    await assert.rejects(loadDataVersions, /正の整数/);
  }
});

test('教材リビジョンの取得失敗を検出する', async context => {
  context.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));

  await assert.rejects(loadDataVersions, /読み込めませんでした/);
});

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { validateMaterials } from '../src/materials.js';

const [words, sentences] = await Promise.all(['words', 'sentences'].map(async name => {
  const file = new URL(`../data/${name}.json`, import.meta.url);
  return JSON.parse(await readFile(file, 'utf8'));
}));

function* structureNodes(nodes) {
  for (const node of nodes) {
    yield node;
    if (node.children) yield* structureNodes(node.children);
  }
}

test('複数の構文パターンの部分和訳を保持する', () => {
  const { sentence } = validateMaterials(words, sentences);
  const examples = [
    ['s000001', 'which had occurred', '実際に起きた'],
    ['s000002', 'how quickly', 'どれほど速く'],
    ['s000005', 'we used last year', '私たちが昨年使った'],
    ['s000007', 'did', undefined],
    ['s000010', 'can maintain', '維持できる'],
  ];
  for (const [id, phrase, translation] of examples) {
    const card = sentence.find(item => item.id === id);
    const node = Array.from(structureNodes(card.structure)).find(item =>
      card.sentence.slice(item.start, item.end) === phrase);
    assert.ok(node, phrase);
    assert.equal(node.translation, translation);
  }
});

test('部分和訳を持たない旧教材とネストした null を受け入れる', () => {
  const legacy = structuredClone(sentences);
  for (const card of legacy) {
    for (const node of structureNodes(card.structure)) delete node.translation;
  }
  assert.deepEqual(validateMaterials(words, legacy).sentence, legacy);

  const child = legacy[0].structure[0].children[1];
  child.translation = null;
  assert.equal(validateMaterials(words, legacy).sentence[0].structure[0].children[1].translation, null);
});

test('ネストしたノードの空文字、空白、文字列以外を拒否する', () => {
  const card = structuredClone(sentences[0]);
  const child = card.structure[0].children[0];
  for (const translation of ['', ' 　', 1, false, [], {}]) {
    child.translation = translation;
    assert.throws(() => validateMaterials(words, [card]), /s000001 .*部分和訳/);
  }
});

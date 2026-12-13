import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { summarizeAchievements } from '../src/achievements.js';
import { loadMaterials, validateMaterials } from '../src/materials.js';
import { availableCards, localDay, shuffledCards, studyQueue } from '../src/study.js';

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

test('配布する教材を読み込み、優先カードだけを教材順とIDで参照できる', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    assert.match(url.pathname, /\/data\/(words|sentences)\.json$/);
    return new Response(await readFile(url, 'utf8'));
  });
  const materials = await loadMaterials();
  const priority = words.filter(card => card.priority);
  assert.ok(priority.length > 0 && priority.length < words.length);
  assert.equal(new Set(words.map(card => card.id)).size, words.length);
  assert.deepEqual(materials.word, priority);
  assert.deepEqual([...materials.wordMap.values()], priority);
  assert.deepEqual(materials.sentence, sentences);

  const approach = materials.word.filter(card => card.word === 'approach');
  assert.deepEqual(new Set(approach.map(card => card.pos)), new Set(['NOUN', 'VERB']));
  assert.equal(new Set(approach.map(card => card.id)).size, 2);
  const reference = materials.sentence.find(card => card.id === 's000005');
  assert.ok(reference.word_ids.includes(approach.find(card => card.pos === 'NOUN').id));
  for (const card of approach) {
    assert.deepEqual(materials.sentencesByWordId.get(card.id) ?? [],
      sentences.filter(sentence => sentence.word_ids.includes(card.id)));
  }
});

test('優先対象外と旧IDは出題や現在の集計から外れ、累計には残る', () => {
  const retained = { ...words[0], priority: true };
  const fresh = { ...words[1], priority: true };
  const inactive = { ...words[2], priority: false };
  const materials = validateMaterials([retained, fresh, inactive], []);
  const now = new Date(2026, 0, 10, 12).getTime();
  const day = localDay(now);
  const reviewed = [retained.id, inactive.id, 'retired-card'];
  const data = {
    progress: reviewed.map(cardId => ({
      type: 'word', cardId, dueAt: now, mastered: true, firstMastered: { day, reviewedAt: now },
    })),
    review_logs: reviewed.map(cardId => ({ type: 'word', cardId, day, mode: 'free' })),
  };
  const available = availableCards(materials.word, data.progress, data.review_logs,
    { newLimit: 20, reviewLimit: 100 }, day, now);
  assert.deepEqual(available.fresh, [fresh]);
  assert.deepEqual(available.due, [retained]);
  assert.deepEqual(new Set(studyQueue(available, 'word')), new Set([retained, fresh]));
  assert.deepEqual(new Set(shuffledCards(materials.word)), new Set([retained, fresh]));
  assert.equal(materials.wordMap.has(inactive.id), false);

  const summary = summarizeAchievements(data, now, materials);
  assert.equal(summary.word.studied, 1);
  assert.equal(summary.word.current, 1);
  assert.equal(materials.word.length - summary.word.studied, 1);
  assert.equal(summary.word.total, 3);
  assert.equal(summary.word.today, 3);
  assert.equal(summary.answers, 3);
  assert.equal(summary.series.at(-1).word, 3);
});

test('優先対象外も必須フィールドとIDの一意性を検証する', () => {
  const card = { ...words[0], priority: false };
  for (const [field, value] of Object.entries({
    word: '', pos: '', duplicate: 0, score: '100', meaning: '', priority: 'false',
  })) {
    assert.throws(() => validateMaterials([{ ...card, [field]: value }], []), /単語データが不正/);
  }
  assert.throws(() => validateMaterials([{ ...card, id: undefined }], []), /空または重複したID/);
  assert.throws(() => validateMaterials([card, { ...card, priority: true }], []), /空または重複したID/);
});

test('英文の出現形を検証し、対象外の単語を参照する英文も保持する', () => {
  const card = structuredClone(sentences[0]);
  const [id, otherId] = card.word_ids;
  const vocabulary = words.filter(word => card.word_ids.includes(word.id))
    .map(word => ({ ...word, priority: word.id !== id }));
  const materials = validateMaterials(vocabulary, [card]);
  assert.deepEqual(materials.sentence, [card]);
  assert.equal(materials.wordMap.has(id), false);
  assert.ok(materials.wordMap.has(otherId));
  assert.throws(() => validateMaterials(vocabulary.slice(0, 1), [card]), /参照または出現箇所/);
  const { word_forms, ...withoutForms } = card;
  assert.throws(() => validateMaterials(vocabulary, [withoutForms]), /参照または出現箇所/);
  assert.throws(() => validateMaterials(vocabulary, [{ ...card, word_forms: { [id]: 'maintains' } }]),
    /参照または出現箇所/);
  assert.throws(() => validateMaterials(vocabulary, [{ ...card, word_forms: { ...word_forms, unknown: 'maintained' } }]),
    /出現形は word_ids/);
});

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

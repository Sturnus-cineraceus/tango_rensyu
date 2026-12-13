import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyTags, createWordIndex, matchDrafts } from './match.mjs';

const card = (id, word, pos, meaning = id, priority = true) =>
  ({ id, word, pos, meaning, priority, duplicate: false, score: 1 });
const cards = [
  card('book', 'book', 'NOUN'),
  card('walk', 'walk', 'VERB'),
  card('go', 'go', 'VERB'),
  card('child', 'child', 'NOUN'),
  card('eat', 'eat', 'VERB'),
  card('can', 'can', 'AUX'),
  card('to-p', 'to', 'PART'),
  card('to-a', 'to', 'ADP'),
  card('that', 'that', 'SCONJ'),
  card('online', 'online', 'ADJ'),
  card('tomorrow', 'tomorrow', 'NOUN'),
  card('dry', 'dry', 'VERB'),
  card('build', 'build', 'VERB'),
  card('building', 'building', 'NOUN'),
  card('look', 'look', 'VERB'),
  card('look-at', 'look at', 'VERB'),
  card('go-out', 'go out', 'VERB'),
  card('put-away', 'put away', 'VERB'),
  card('record-v', 'record', 'VERB'),
  card('record-n', 'record', 'NOUN'),
  card('bank-money', 'bank', 'NOUN', '銀行'),
  card('bank-river', 'bank', 'NOUN', '川岸'),
  card('apple', 'apple', 'NOUN', 'りんご', false),
  card('bank-v', 'bank', 'VERB', '預金する', false),
];
const words = createWordIndex(cards);
const matchOne = (sentence, target_id) => matchDrafts([{ sentence, target_id }], words)[0];
const choicesFor = (match, ...ids) => match.review.map(group =>
  group.options.findIndex(card => ids.includes(card.id)) + 1);

test('原形・大小文字・規則動詞・不規則動詞・複数形を照合する', () => {
  const match = matchOne('The children walked, went home, and ate apples. The books were on a book.');
  assert.deepEqual(match.confirmed, [
    { id: 'child', form: 'children' },
    { id: 'walk', form: 'walked' },
    { id: 'go', form: 'went' },
    { id: 'eat', form: 'ate' },
    { id: 'book', form: 'books' },
  ]);
  assert.deepEqual(match.review, []);
  const capitals = matchOne('Children walked past a BOOK.');
  assert.ok(capitals.review.some(group => group.form === 'Children' && group.options[0].id === 'child'));
  assert.ok(capitals.review.some(group => group.form === 'BOOK' && group.options[0].id === 'book'));
});

test('熟語とその構成語を残し、句読点をまたいだ熟語は作らない', () => {
  const match = matchOne('Look at the dog. They went out. Look, at last, the rain has stopped.');
  assert.deepEqual(match.review.filter(group => group.options.some(card => card.id.includes('-')))
    .map(group => [group.form, group.options[0].id]), [['Look at', 'look-at'], ['went out', 'go-out']]);
  assert.ok(match.review.some(group => group.form === 'went' && group.options[0].id === 'go'));
  const gapped = matchOne('They went. Out of the room came a dog.');
  assert.ok(!gapped.review.some(group => group.options.some(card => card.id === 'go-out')));
});

test('見出し語の部分文字列や派生語をタグにしない', () => {
  const match = matchOne('The notebook has information about a building, builders, and a book-shaped toy.');
  assert.deepEqual(match.confirmed, [{ id: 'building', form: 'building' }]);
  assert.deepEqual(match.review, []);
});

test('品詞別に絞り、同じ品詞の語義は判断を要求する', () => {
  const match = matchOne('They record a record, walk to the bank, then walk past the bank.');
  assert.deepEqual(match.confirmed.filter(tag => tag.id.startsWith('record')), [
    { id: 'record-v', form: 'record' }, { id: 'record-n', form: 'record' },
  ]);
  assert.equal(match.review.length, 1);
  assert.deepEqual(match.review[0].starts, [34, 59]);
  assert.deepEqual(match.review[0].options.map(card => card.id), ['bank-money', 'bank-river']);
});

test('否定の助動詞は原文の語形を保ち、品詞推定と活用が競合する場合は候補を残す', () => {
  for (const form of ['cannot', 'can’t']) {
    const match = matchOne(`I ${form} go.`);
    assert.deepEqual(match.confirmed.find(tag => tag.id === 'can'), { id: 'can', form });
  }
  const match = matchOne('The soil dries out quickly in summer.');
  assert.ok(match.review.some(group => group.form === 'dries' && group.options[0].id === 'dry'));
});

test('後続語の品詞が辞書から確認できない to は候補を残す', () => {
  const match = matchOne('The gate is open from dawn to dusk.');
  assert.deepEqual(match.review.find(group => group.form === 'to').options.map(card => card.id), ['to-p', 'to-a']);
});

test('単語教材が片方の用法だけを収録する語も、別用法の可能性があれば判断に回す', () => {
  const match = matchOne('The books that you ordered online will arrive tomorrow.');
  for (const id of ['that', 'online', 'tomorrow']) {
    assert.ok(match.review.some(group => group.options.some(card => card.id === id)));
    assert.ok(!match.confirmed.some(tag => tag.id === id));
  }
});

test('指定品詞と異なる同綴りの対象語を自動付与しない', () => {
  const draft = { sentence: 'They kept a record.', target_id: 'record-v' };
  const [match] = matchDrafts([draft], words);
  assert.deepEqual(match.confirmed, []);
  const choices = choicesFor(match, 'record-n');
  assert.ok(choices[0] > 0);
  assert.throws(() => applyTags([draft], [{ index: 1, key: match.key, choices }], words), /対象単語 record-v/);
});

test('別の語義を選んだ対象語と、未出現の対象語を追加用JSONへ反映しない', () => {
  const draft = { sentence: 'They walk along the river bank.', target_id: 'bank-money' };
  const missing = { ...draft, target_id: 'eat' };
  const [match, absent] = matchDrafts([draft, missing], words);
  assert.equal(absent.target_missing.id, 'eat');
  assert.throws(() => applyTags([draft, missing], [
    { index: 1, key: match.key, choices: choicesFor(match, 'bank-river') },
    { index: 2, key: absent.key, choices: choicesFor(absent, 'bank-river') },
  ], words), /1 件目: 対象単語 bank-money[\s\S]+2 件目: 対象単語 eat/);
});

test('同じ語形の各出現が異なる語義の場合は、両方のカードを選択できる', () => {
  const draft = { sentence: 'The bank stands near the river bank.', target_id: 'bank-money' };
  const [match] = matchDrafts([draft], words);
  assert.equal(match.review.length, 1);
  assert.equal(match.review[0].starts.length, 2);
  const [entry] = applyTags([draft], [{ index: 1, key: match.key, choices: [[1, 2]] }], words);
  assert.deepEqual(entry.word_ids, ['bank-money', 'bank-river']);
});

test('複数英文の判断と特殊な熟語の原文範囲からタグを反映する', () => {
  const drafts = [
    { sentence: 'They went out and went out again.', target_id: 'go-out' },
    { sentence: '“Please put the books away.”', target_id: 'put-away' },
  ];
  const [first, second] = matchDrafts(drafts, words);
  assert.equal(second.target_missing.id, 'put-away');
  const reviews = [
    { index: 1, key: first.key, choices: choicesFor(first, 'go', 'go-out') },
    { index: 2, key: second.key, add: [{ id: 'put-away', start: 8, end: 26 }] },
  ];
  const entries = applyTags(drafts, reviews, words);
  assert.deepEqual(entries, [
    { sentence: drafts[0].sentence, word_ids: ['go-out', 'go'], word_forms: { 'go-out': 'went out', go: 'went' } },
    { sentence: drafts[1].sentence, word_ids: ['put-away', 'book'], word_forms: { 'put-away': 'put the books away', book: 'books' } },
  ]);
});

test('不正なドラフト、候補番号、判断の使い回し、単語IDと原文範囲を拒否する', () => {
  assert.throws(() => matchDrafts([], words), /英文がありません/);
  assert.throws(() => matchDrafts([null, { sentence: '' }], words), /1 件目[\s\S]+2 件目/);
  assert.throws(() => matchOne('An apple.', 'apple'), /target_id/);
  const draft = { sentence: 'They have a book.', target_id: 'book' };
  const match = matchDrafts([draft], words)[0];
  const review = { index: 1, key: match.key, choices: [1] };
  const apply = overrides => applyTags([draft], [{ ...review, ...overrides }], words);
  assert.throws(() => applyTags([draft], [], words), /choices/);
  assert.throws(() => applyTags([draft], [review, review], words), /index/);
  assert.throws(() => applyTags([{ ...draft, sentence: 'They have the book.' }], [review], words), /key/);
  assert.throws(() => apply({ choices: [2] }), /候補番号/);
  assert.throws(() => apply({ add: [{ id: 'bad', start: 12, end: 16 }] }), /単語ID/);
  assert.throws(() => apply({ add: [{ id: 'book', start: 12, end: 16 }] }), /重複/);
  assert.throws(() => apply({ add: [{ id: 'go', start: 13, end: 16 }] }), /原文範囲/);
  assert.throws(() => applyTags([{ ...draft, word_ids: ['book', 'book'] }], [review], words), /word_ids/);
});

test('CLIで一括照合・反映・追加し、不正なバッチでは既存教材を書き換えない', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'sentence-tags-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const run = (script, ...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const cli = join(root, 'scripts', 'edit_sentences.js');
  const fixtureCli = join(tmp, 'scripts', 'edit_sentences.js');
  const draftsPath = join(tmp, 'drafts.json');
  const reviewPath = join(tmp, 'reviews.json');
  const outputPath = join(tmp, 'output.json');
  const sentencesPath = join(tmp, 'data', 'sentences.json');
  const materialWords = JSON.parse(await readFile(join(root, 'data', 'words.json'), 'utf8'));
  const target = materialWords.find(card => card.word === 'approach' && card.pos === 'VERB' && card.priority);
  const draft = (subject, place) => ({
    target_id: target.id,
    level: 'university_entrance',
    sentence: `${subject} approached the ${place}.`,
    translation: '建物に近づいた。',
    structure: [{ role: 'S', label: '主語', start: 0, end: subject.length }],
    grammar: [{ point: 'approached', description: '過去形を使う。' }],
    grammar_tags: ['verb_pattern'],
    explanation: '主語が建物に接近した。',
  });
  await writeFile(draftsPath, JSON.stringify([draft('He', 'building'), draft('She', 'station')]));
  const matched = run(cli, 'match', '--input', draftsPath);
  assert.equal(matched.status, 0, matched.stderr);
  const reviews = JSON.parse(matched.stdout).map(match => ({
    index: match.index, key: match.key, choices: choicesFor(match, target.id),
  }));
  await writeFile(reviewPath, JSON.stringify(reviews));
  const applied = run(cli, 'apply', '--input', draftsPath, '--review', reviewPath, '--output', outputPath);
  assert.equal(applied.status, 0, applied.stderr);
  const output = JSON.parse(await readFile(outputPath, 'utf8'));
  assert.ok(output.every(entry => entry.word_ids[0] === target.id && entry.word_forms[target.id] === 'approached'));

  await Promise.all(['scripts', 'data'].map(dir => mkdir(join(tmp, dir))));
  await Promise.all([
    cp(join(root, 'src'), join(tmp, 'src'), { recursive: true }),
    cp(cli, fixtureCli),
    writeFile(join(tmp, 'data', 'words.json'), JSON.stringify(materialWords)),
    writeFile(sentencesPath, '[]\n'),
  ]);
  const appended = run(fixtureCli, 'append', outputPath);
  assert.equal(appended.status, 0, appended.stderr);
  const stored = await readFile(sentencesPath, 'utf8');
  assert.deepEqual(JSON.parse(stored), output.map((entry, index) => ({ id: `s00000${index + 1}`, ...entry })));
  const invalid = { ...output[1], sentence: 'She reached the terminal.' };
  await writeFile(outputPath, JSON.stringify([output[0], invalid]));
  const rejected = run(fixtureCli, 'append', outputPath);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /2 件目.*出現箇所/);
  assert.equal(await readFile(sentencesPath, 'utf8'), stored);
});

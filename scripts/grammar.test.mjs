import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { evaluateReview, summarizeAchievements } from '../src/achievements.js';
import { weeklyMastery } from '../src/achievement-chart.js';
import { answers, createAttempt, tokens, validateExercise } from '../src/grammar.js';
import { validateMaterials } from '../src/materials.js';
import { validateBackup } from '../src/storage.js';
import { createStudySession, selectStudy } from '../src/study-session.js';
import { localDay, recordsFor } from '../src/study.js';

const load = async path => JSON.parse(await readFile(new URL('../data/' + path + '.json', import.meta.url)));
const sentences = await load('sentences');
const words = await load('words');
const materials = validateMaterials(words, sentences);
const card = materials.grammar.find(c => c.id === 's000009');
const id = card.id;

test('未登録の英文を除き、単一・離れた空欄・部分整序の全問を原文から採点する', () => {
  assert.deepEqual(materials.grammar, sentences.filter(c => c.grammar_exercise));
  assert.ok(card);
  assert.ok(materials.grammar.some(c => c.grammar_exercise.blanks.length >= 4));
  assert.ok(materials.grammar.some(c => c.grammar_exercise.blanks.some((b, i, list) =>
    i && b.start > list[i - 1].end + 1)));
  for (const c of materials.grammar) {
    const attempt = createAttempt(c);
    const expected = answers(c);
    assert.equal(attempt.choices.length, expected.length + c.grammar_exercise.distractors.length);
    assert.equal(attempt.submit(), false);
    expected.forEach((value, index) => attempt.place(attempt.choices.findIndex((v, i) =>
      v === value && !attempt.slots.includes(i)), index));
    assert.equal(attempt.result, undefined);
    assert.ok(attempt.submit());
    assert.ok(attempt.result.every(Boolean));
    assert.deepEqual(attempt.allowedRatings, ['good', 'easy']);
  }
});

test('UTF-16の位置と重複語の選択肢を区別し、シャッフル・移動・交換・解除する', t => {
  const sentence = '📖 We want to learn to swim.';
  const blanks = tokens(sentence).filter(w => w.text === 'to');
  const sample = { ...card, sentence, grammar_exercise: { ...card.grammar_exercise, blanks, distractors: ['for'] } };
  validateExercise(sample);
  t.mock.method(Math, 'random', () => 0);
  const attempt = createAttempt(sample);
  assert.deepEqual(attempt.choices, ['to', 'for', 'to']);
  attempt.place(0, 0);
  attempt.place(0, 1);
  assert.deepEqual(attempt.slots, [null, 0]);
  attempt.place(1, 0);
  attempt.place(0, 0);
  assert.deepEqual(attempt.slots, [0, 1]);
  attempt.place(null, 1);
  assert.equal(attempt.complete, false);
  attempt.place(2, 1);
  attempt.submit();
  attempt.place(null, 0);
  assert.deepEqual(attempt.slots, [0, 2]);
  assert.deepEqual(attempt.result, [true, true]);
});

test('文法問題の不正な範囲・タグ・難易度・選択肢・解説を拒否する', () => {
  const exercise = card.grammar_exercise;
  const [blank] = exercise.blanks;
  for (const invalid of [
    { blanks: [] }, { blanks: [blank, blank] }, { blanks: [{ ...blank, end: blank.end - 1 }] },
    { focus_tag: 'unknown' }, { difficulty: 'middle' }, { distractors: [] }, { distractors: ['a', 'a'] },
    { distractors: answers(card) }, { explanation: ' ' },
  ]) assert.throws(() => validateExercise({ ...card, grammar_exercise: { ...exercise, ...invalid } }));
});

test('誤答は不正解でのみ保存し、評価前には先に進めない', async () => {
  const logs = [];
  const session = createStudySession({ save: async log => { logs.push(log); } });
  const { attempt } = session.start({ type: 'grammar', mode: 'free', queue: [card] });
  assert.equal(session.reveal(), undefined);
  attempt.place(attempt.choices.indexOf(card.grammar_exercise.distractors[0]), 0);
  session.reveal();
  for (const rating of ['hard', 'good', 'easy']) assert.equal(await session.rate(rating), undefined);
  assert.equal(logs.length, 0);
  assert.equal((await session.rate('again')).phase, 'finished');
  assert.equal(logs[0].rating, 'again');
});

test('和訳と独立した日次上限・復習・習得とバックアップを維持する', () => {
  const type = 'grammar';
  let now = new Date(2026, 0, 1, 23, 59).getTime();
  const data = { version: 5, progress: [], review_logs: [], settings: [{ type, newLimit: 1, reviewLimit: 1 }] };
  const records = () => recordsFor({ grammar: [card] }, data, type, now);
  function study(subject, kind) {
    const log = { id: data.review_logs.length + 1, type: subject, cardId: id, day: localDay(now),
      reviewedAt: now, rating: 'easy', mode: 'scheduled', kind };
    const previous = data.progress.find(row => row.type === subject);
    const next = evaluateReview(previous, log);
    data.progress = data.progress.filter(row => row !== previous).concat(next);
    data.review_logs.push(log);
    return next;
  }
  const translation = study('sentence', 'new');
  assert.equal(records().available.newCount, 1);
  assert.equal(selectStudy(records(), type, 'free').queue[0], card);
  let progress = study(type, 'new');
  assert.equal(selectStudy(records(), type).mode, 'today');
  assert.deepEqual(selectStudy(records(), type).queue, [card]);
  now += 120000;
  assert.deepEqual(selectStudy(records(), type).queue, []);
  for (let i = 0; i < 6 && !progress.mastered; i++) {
    assert.ok(progress.dueAt > now);
    now = progress.dueAt;
    assert.equal(records().available.reviewCount, 1);
    progress = study(type, 'review');
  }
  const totals = summarizeAchievements(data, now, materials);
  assert.equal(totals.grammar.current, 1);
  assert.equal(totals.grammar.total, 1);
  assert.equal(weeklyMastery(totals).at(-1).grammar, 1);
  assert.deepEqual(data.progress[0], translation);
  assert.deepEqual(validateBackup(data), data);
});

test('追加スクリプトは原文・出現番号・重複を検証し、全件成功時だけ反映する', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'grammar-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const dir of ['src', 'scripts', 'data']) await mkdir(join(cwd, dir));
  const cli = 'scripts/edit_grammar_exercises.js';
  for (const path of [cli, 'src/materials.js', 'src/grammar.js', 'src/study.js', 'src/memory.js']) {
    await copyFile(new URL('../' + path, import.meta.url), join(cwd, path));
  }
  const source = sentences.find(c => c.id === 's000007');
  const { grammar_exercise, ...plain } = source;
  const batch = [plain, { ...plain, id: 'other', sentence: plain.sentence + ' Today.' }];
  const path = join(cwd, 'data/sentences.json');
  await writeFile(path, JSON.stringify(batch));
  await writeFile(join(cwd, 'data/words.json'), JSON.stringify(words.filter(w => plain.word_ids.includes(w.id))));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
  const extracted = JSON.parse(run('extract', '--tag', 'inversion', '--count', '1').stdout);
  assert.equal(extracted[0].id, plain.id);
  const draft = { ...grammar_exercise, id: plain.id, sentence: plain.sentence,
    blanks: [{ word: 'the', occurrence: 2 }] };
  const apply = async drafts => {
    await writeFile(join(cwd, 'drafts.json'), JSON.stringify(drafts));
    return run('apply', '--input', 'drafts.json');
  };
  for (const bad of [draft, { ...draft, id: 'missing' }, { ...draft, id: 'other' },
    { ...draft, id: 'other', sentence: batch[1].sentence, blanks: [{ word: 'the' }] }]) {
    assert.equal((await apply([draft, bad])).status, 1);
    assert.equal(await readFile(path, 'utf8'), JSON.stringify(batch));
  }
  const result = await apply([draft]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(await readFile(path))[0].grammar_exercise.blanks[0].start, plain.sentence.indexOf('the team'));
  assert.equal((await apply([draft])).status, 1);
});

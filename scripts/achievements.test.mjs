import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateReview, summarizeAchievements } from '../src/achievements.js';
import { legacyNextProgress, legacyRecordMastery } from '../src/legacy-progress.js';
import { formatNumber } from '../src/format.js';
import { shareText } from '../src/share.js';
import { validateBackup } from '../src/storage.js';
import { localDay } from '../src/study.js';

const time = (day, hour = 12) => new Date(2026, 0, day, hour).getTime();
const blank = () => ({ version: 5, progress: [], review_logs: [], settings: [] });

function scheduled(data, type, cardId, rating, previous, reviewedAt = previous?.dueAt ?? time(1), legacy = false) {
  const log = {
    id: data.review_logs.length + 1, mode: 'scheduled', kind: previous ? 'review' : 'new',
    type, cardId, day: localDay(reviewedAt), reviewedAt, rating,
  };
  const next = legacy
    ? legacyRecordMastery(legacyNextProgress(type, cardId, previous, rating, reviewedAt), previous, log)
    : evaluateReview(previous, log);
  data.progress = data.progress.filter(row => row !== previous).concat(next);
  data.review_logs.push(log);
  return next;
}

function free(data, type, cardId, reviewedAt) {
  data.review_logs.push({
    id: data.review_logs.length + 1, mode: 'free', type, cardId,
    day: localDay(reviewedAt), reviewedAt, rating: 'easy',
  });
}

function master(data, type, cardId, start, legacy = false) {
  let progress;
  const answers = legacy ? 4 : 2;
  for (let count = 0; count < answers; count++) {
    progress = scheduled(data, type, cardId, 'easy', progress, progress?.dueAt ?? start, legacy);
    assert.equal(progress.firstMastered !== undefined, count === answers - 1);
  }
  return progress;
}

test('初回学習と通常復習を経て初回習得し、降格と再習得でも累計は一度だけ増える', () => {
  const data = blank();
  let word = master(data, 'word', 'same-id');
  const sentence = master(data, 'sentence', 'same-id', time(2));
  const first = word.firstMastered;
  assert.equal(word.mastered, true);
  assert.equal(first.reviewedAt, word.reviewedAt);
  let totals = summarizeAchievements(data, sentence.reviewedAt);
  assert.deepEqual(totals.word, { current: 1, total: 1, studied: 1, today: 0, undated: 0, answers: 2 });
  assert.deepEqual(totals.sentence, { current: 1, total: 1, studied: 1, today: 1, undated: 0, answers: 2 });
  assert.deepEqual(totals.series.slice(1), [
    { day: first.day, word: 1, sentence: 0, grammar: 0 },
    { day: sentence.firstMastered.day, word: 1, sentence: 1, grammar: 0 },
  ]);

  word = scheduled(data, 'word', 'same-id', 'again', word);
  assert.equal(word.mastered, true);
  for (let i = 0; i < 5 && word.mastered; i++) word = scheduled(data, 'word', 'same-id', 'again', word);
  totals = summarizeAchievements(data, word.reviewedAt);
  assert.equal(totals.word.current, 0);
  assert.equal(totals.word.total, 1);
  for (let i = 0; i < 5 && !word.mastered; i++) word = scheduled(data, 'word', 'same-id', 'easy', word);
  assert.deepEqual(word.firstMastered, first);
  totals = summarizeAchievements(data, word.reviewedAt);
  assert.equal(totals.word.current, 1);
  assert.equal(totals.word.total, 1);
  assert.equal(totals.word.today, 0);
  assert.equal(totals.series.at(-1).word, 1);
});

test('短時間および予定日前の任意学習は解答とユニーク学習件数に集計する', () => {
  const data = blank();
  const progress = scheduled(data, 'word', 'started', 'good');
  for (let i = 1; i <= 5; i++) free(data, 'word', 'started', progress.reviewedAt + i);
  free(data, 'sentence', 'free-only', time(1));
  const totals = summarizeAchievements(data, time(1));
  assert.equal(totals.answers, 7);
  assert.equal(totals.word.studied, 1);
  assert.equal(totals.sentence.studied, 1);
  assert.equal(totals.word.total + totals.sentence.total, 0);
  assert.equal(data.progress[0], progress);
  assert.equal(progress.dueAt, time(3, 0));
});

test('0時で学習日を切り替え、当日未学習時は前日までの連続学習を表示する', () => {
  const data = blank();
  free(data, 'word', 'a', time(1, 23));
  free(data, 'word', 'a', time(2, 0));
  free(data, 'sentence', 'b', time(2, 12));
  assert.equal(summarizeAchievements(data, time(2)).days, 2);
  assert.equal(summarizeAchievements(data, time(2)).streak, 2);
  assert.equal(summarizeAchievements(data, time(3, 0)).streak, 2);
  assert.equal(summarizeAchievements(data, time(4, 0)).streak, 0);
});

test('旧バックアップから初回習得を復元し、履歴に欠落があれば日時を作らない', () => {
  const data = blank();
  const word = master(data, 'word', 'old', time(1), true);
  scheduled(data, 'word', word.cardId, 'again', word, word.dueAt, true);
  const sentence = master(data, 'sentence', 'incomplete', time(1), true);
  data.review_logs.splice(5, 1);
  data.version = 1;
  data.progress = data.progress.map(({ firstMastered, ...row }) => row);
  const restored = validateBackup(data);
  assert.deepEqual(restored.progress[0].firstMastered, word.firstMastered);
  assert.equal(restored.progress[1].firstMastered, null);
  const totals = summarizeAchievements(restored, sentence.reviewedAt);
  assert.equal(totals.word.current, 0);
  assert.equal(totals.word.total, 1);
  assert.equal(totals.sentence.current, 1);
  assert.equal(totals.sentence.undated, 1);
  assert.equal(totals.sentence.today, 0);
  assert.equal(totals.series.at(-1).sentence, 0);
  assert.deepEqual(validateBackup(restored), restored);
  restored.progress[0].firstMastered.day = '2026-02-31';
  assert.throws(() => validateBackup(restored));
});

test('教材追加や教材の掲載終了で集計が変わらず、学習履歴が空なら全件0になる', () => {
  const data = blank();
  const empty = summarizeAchievements(data, time(1));
  assert.deepEqual(empty.word, { current: 0, total: 0, studied: 0, today: 0, undated: 0, answers: 0 });
  assert.deepEqual(empty.sentence, empty.word);
  assert.deepEqual([empty.answers, empty.days, empty.streak, empty.series.length], [0, 0, 0, 0]);
  const word = master(data, 'word', 'archived');
  const before = summarizeAchievements(data, word.reviewedAt);
  data.materials = { word: [{ id: 'new' }], sentence: [{ id: 'new' }] };
  assert.deepEqual(summarizeAchievements(data, word.reviewedAt), before);
});

test('累計解答数を桁数にかかわらず3桁区切りで表示する', () => {
  const cases = [
    [0, '0'], [999, '999'], [1000, '1,000'], [99999, '99,999'],
    [100000, '100,000'], [1000000, '1,000,000'], [10000000, '10,000,000'],
  ];
  for (const [count, expected] of cases) assert.equal(formatNumber(count), expected);
});

test('投稿文には累計習得数、解答数、連続日数、集計日とアプリ名を含める', () => {
  const text = shareText({
    word: { total: 1248, current: 40 }, sentence: { total: 386, current: 20 }, grammar: { total: 3 },
    answers: 8642, streak: 32, day: '2026-01-25',
  });
  assert.equal(text, '英語学習の積み重ね\n\n習得単語数：1,248語\n習得英文数：386文\n習得文法問題数：3問\n累計解答数：8,642回\n連続学習：32日\n\n単語練習 ｜ 2026-01-25 集計');
});

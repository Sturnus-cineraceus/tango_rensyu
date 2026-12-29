import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateReview, summarizeAchievements } from '../src/achievements.js';
import { shareText } from '../src/share.js';
import { validateBackup } from '../src/storage.js';
import { availableCards, getDailyUsage, localDay, nextProgress } from '../src/study.js';
import { legacyNextProgress } from '../src/legacy-progress.js';

const time = (day, hour = 12) => new Date(2026, 0, day, hour).getTime();
const answer = (reviewedAt, rating = 'good', mode = 'free', type = 'word') => ({
  type, cardId: 'card', mode, rating, reviewedAt, day: localDay(reviewedAt),
});
const schedule = ({ evaluation, firstMastered, mastered, ...row }) => row;
const expected = (previous, log) => nextProgress(log.type, log.cardId, previous, log.rating, log.reviewedAt);

test('初回任意学習の正誤を記録し、予定日まで進行を待つ', () => {
  for (const rating of ['again', 'hard', 'good', 'easy']) {
    const initial = answer(time(1), rating);
    const first = evaluateReview(undefined, initial);
    assert.deepEqual(schedule(first), expected(undefined, initial));
    assert.ok(first.dueAt >= time(2, 0));
    assert.equal(evaluateReview(first, answer(time(1, 13))), first);
    assert.equal(evaluateReview(first, answer(time(1, 23), 'easy', 'scheduled')), first);
    const due = answer(first.dueAt, 'hard');
    assert.deepEqual(schedule(evaluateReview(first, due)), expected(first, due));
  }
});

test('予定日前の正解は待機し、不正解は両モードを通じて1回だけ適用する', () => {
  const initial = evaluateReview(undefined, answer(time(1)));
  const due = evaluateReview(initial, answer(initial.dueAt, 'easy', 'scheduled'));
  assert.ok(due.dueAt > time(4));
  assert.equal(evaluateReview(due, answer(time(4))), due);
  const failure = answer(time(4, 13), 'again');
  const failed = evaluateReview(due, failure);
  assert.deepEqual(schedule(failed), expected(due, failure));
  assert.equal(evaluateReview(failed, answer(time(4, 14), 'again')), failed);
  assert.equal(evaluateReview(failed, answer(time(4, 15), 'easy')), failed);
  assert.ok(evaluateReview(failed, answer(failed.dueAt)).memory.stability > failed.memory.stability);

  const firstFailure = answer(time(1, 13), 'again');
  assert.deepEqual(schedule(evaluateReview(initial, firstFailure)), expected(undefined, firstFailure));
});

test('同日の不正解は正解前の状態から計算し、その日に初めて付いた習得を取り消す', () => {
  const log = answer(time(1), 'easy');
  const state = evaluateReview(undefined, log);
  const passing = answer(state.dueAt, 'easy', 'scheduled');
  const mastered = evaluateReview(state, passing);
  assert.ok(mastered.firstMastered);
  assert.equal(mastered.mastered, true);
  assert.ok(passing.reviewedAt - log.reviewedAt < 30 * 86400000);
  assert.equal(evaluateReview(mastered, answer(state.dueAt + 1)), mastered);
  const failure = answer(state.dueAt + 2, 'again');
  const failed = evaluateReview(mastered, failure);
  assert.deepEqual(failed, evaluateReview(state, failure));
  const later = evaluateReview(mastered, answer(mastered.dueAt, 'again'));
  assert.deepEqual(later.firstMastered, mastered.firstMastered);

  const logs = [{ ...passing, kind: 'review' }, failure];
  const totals = summarizeAchievements({ progress: [failed], review_logs: logs }, failure.reviewedAt);
  assert.deepEqual(totals.word, { current: 0, total: 0, studied: 1, today: 0, undated: 0, answers: 2 });
  assert.equal(totals.answers, 2);
  assert.equal(totals.series.length, 0);
  assert.match(shareText(totals), /習得単語数：0語\n習得英文数：0文\n習得文法問題数：0問\n累計解答数：2回/);
});

test('任意学習で進捗を更新しても通常学習の残り枠を消費しない', () => {
  const first = answer(time(1));
  const initial = evaluateReview(undefined, first);
  const due = answer(initial.dueAt);
  const reviewed = evaluateReview(initial, due);
  const cards = ['fresh', 'card', 'another-due'].map(id => ({ id }));
  const progress = [reviewed, { ...initial, cardId: 'another-due' }];
  const available = availableCards(cards, progress, [first, due], { newLimit: 1, reviewLimit: 1 }, due.day, due.reviewedAt);
  assert.deepEqual(available, {
    fresh: [cards[0]], due: [cards[2]], newCount: 1, reviewCount: 1,
  });
  assert.deepEqual(getDailyUsage([first, due]), { new: 0, review: 0 });
});

test('旧バックアップの任意学習はカード種別ごとに初回のみ初期化し、新形式は評価状況を保持する', () => {
  const rawLogs = [answer(time(1), 'again'), answer(time(3), 'easy'), answer(time(3), 'easy', 'free', 'sentence')];
  const backup = { version: 2, progress: [], settings: [], review_logs: rawLogs.map((log, i) => ({ ...log, id: i + 1 })) };
  const migrated = validateBackup(backup);
  const [word, sentence] = migrated.progress;
  assert.deepEqual(word, evaluateReview(undefined, rawLogs[0]));
  const firstSentence = legacyNextProgress('sentence', 'card', undefined, 'easy', rawLogs[2].reviewedAt);
  assert.deepEqual(sentence, { ...evaluateReview(undefined, rawLogs[2]), dueAt: firstSentence.dueAt });
  const restored = validateBackup(JSON.parse(JSON.stringify(migrated)));
  assert.deepEqual(restored, migrated);
  assert.equal(evaluateReview(restored.progress[0], answer(time(1, 13))), restored.progress[0]);
  assert.deepEqual(
    evaluateReview(restored.progress[1], answer(time(3, 13), 'again', 'free', 'sentence')),
    evaluateReview(undefined, answer(time(3, 13), 'again', 'free', 'sentence')),
  );
  restored.progress[1].evaluation.before = { ease: 0, repetitions: 1, interval: 1 };
  assert.throws(() => validateBackup(restored));
});

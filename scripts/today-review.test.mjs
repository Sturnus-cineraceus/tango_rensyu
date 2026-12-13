import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateReview, summarizeAchievements } from '../src/achievements.js';
import { validateBackup } from '../src/storage.js';
import { legacyNextProgress } from '../src/legacy-progress.js';
import { availableCards, dailyStudy, getDailyUsage, localDay, shuffledCards } from '../src/study.js';

const now = new Date(2026, 0, 2, 23, 59).getTime();
const tomorrow = new Date(2026, 0, 3, 0).getTime();
const cards = ['new', 'due', 'free-only', 'yesterday', 'sentence-only', 'today-only'].map(id => ({ id }));

function answer(cardId, { type = 'word', mode = 'scheduled', reviewedAt = now, kind = 'new', rating = 'good' } = {}) {
  return { type, cardId, reviewedAt, day: localDay(reviewedAt), rating, mode,
    ...(mode === 'scheduled' ? { kind } : {}) };
}

function dailyButton(logs, progress, settings, time = now) {
  const today = localDay(time);
  const available = availableCards(cards, progress, logs, settings, today, time);
  return dailyStudy({ cards, logs, today, available }, 'word');
}

test('通常学習の完了、設定の変更、午前0時に応じて開始ボタンを切り替える', () => {
  const settings = { newLimit: 1, reviewLimit: 0 };
  const scheduled = { mode: 'scheduled', enabled: true };
  const disabled = { mode: 'today', enabled: false, reviewCards: [] };
  const log = answer('new', { rating: 'again' });
  const progress = [evaluateReview(undefined, log)];
  assert.deepEqual(dailyButton([], [], settings), scheduled);
  assert.deepEqual(dailyButton([log], progress, settings), {
    mode: 'today', enabled: true, reviewCards: [cards[0]],
  });
  assert.deepEqual(dailyButton([log], progress, { ...settings, newLimit: 2 }), scheduled);
  assert.deepEqual(dailyButton([log], progress, settings, tomorrow), scheduled);
  assert.deepEqual(dailyButton([log], progress, { newLimit: 0, reviewLimit: 1 }, tomorrow), scheduled);
  assert.deepEqual(dailyButton([log], progress, { newLimit: 0, reviewLimit: 0 }, tomorrow), disabled);
  assert.deepEqual(dailyButton([answer('free-only', { mode: 'free' })], [], { newLimit: 0, reviewLimit: 0 }), disabled);
});

test('当日の通常学習で回答した現行教材を、種別ごとに重複なく抽出する', () => {
  const today = localDay(now);
  const logs = [
    answer('new'),
    answer('due', { kind: 'review' }),
    answer('due', { kind: 'review' }),
    answer('free-only', { mode: 'free' }),
    answer('today-only', { mode: 'today' }),
    answer('yesterday', { reviewedAt: new Date(2026, 0, 1, 23, 59).getTime() }),
    answer('sentence-only', { type: 'sentence' }),
    answer('retired'),
  ];
  const records = { cards, logs, today, available: { newCount: 0, reviewCount: 0 } };
  assert.deepEqual(dailyStudy(records, 'word').reviewCards, cards.slice(0, 2));
  assert.deepEqual(dailyStudy(records, 'sentence').reviewCards, [cards[4]]);
});

test('周回ごとにシャッフルし、復習の解答履歴が増えても出題対象と上限の消費は変わらない', context => {
  const scheduled = [answer('new'), answer('due', { kind: 'review' })];
  const free = answer('free-only', { mode: 'free' });
  const logs = [...scheduled, free];
  const settings = { newLimit: 1, reviewLimit: 1 };
  const progress = logs.map(log => evaluateReview(undefined, log));
  const random = context.mock.method(Math, 'random', () => 0.99);
  for (let round = 0; round < 4; round++) {
    random.mock.mockImplementation(() => round % 2 === 0 ? 0.99 : 0);
    const { mode, enabled, reviewCards } = dailyButton(logs, progress, settings);
    assert.equal(mode, 'today');
    assert.equal(enabled, true);
    const queue = shuffledCards(reviewCards);
    assert.deepEqual(queue.map(card => card.id), round % 2 === 0 ? ['new', 'due'] : ['due', 'new']);
    logs.push(...queue.map(card => answer(card.id, { mode: 'today', rating: 'easy' })));
  }
  assert.equal(random.mock.callCount(), 4);
  assert.deepEqual(getDailyUsage(logs), { new: 1, review: 1 });
  const totals = summarizeAchievements({ progress, review_logs: logs }, now);
  assert.equal(totals.answers, 11);
  assert.equal(totals.word.answers, 11);
  assert.equal(totals.word.studied, 3);
  assert.equal(totals.word.today, 0);
});

test('過去の履歴を含む全モードの延べ解答数を単語と英文で独立して数える', () => {
  const old = new Date(2025, 11, 31, 12).getTime();
  const logs = [
    answer('same-id', { reviewedAt: old, rating: 'again' }),
    answer('same-id', { kind: 'review' }),
    answer('same-id', { mode: 'free', rating: 'hard' }),
    answer('same-id', { mode: 'today', rating: 'easy' }),
    answer('same-id', { mode: 'today', rating: 'again' }),
    answer('same-id', { type: 'sentence' }),
    answer('same-id', { type: 'sentence', mode: 'today' }),
    answer('retired', { type: 'sentence', mode: 'free', reviewedAt: old }),
  ];
  const materials = { wordMap: new Map(), sentence: [{ id: 'same-id' }] };
  const totals = summarizeAchievements({ progress: [], review_logs: logs }, now, materials);
  assert.equal(totals.word.answers, 5);
  assert.equal(totals.sentence.answers, 3);
  assert.equal(totals.answers, 8);
  assert.equal(totals.word.studied, 0);
  assert.equal(totals.sentence.studied, 1);
});

test('当日の繰り返し正解は進行せず、不正解は通常学習の同日評価を置き換える', () => {
  const log = answer('new');
  const progress = evaluateReview(undefined, log);
  const correct = answer('new', { mode: 'today', rating: 'easy' });
  assert.equal(evaluateReview(progress, correct), progress);
  assert.equal(evaluateReview(evaluateReview(progress, correct), correct), progress);
  const failure = answer('new', { mode: 'today', rating: 'again' });
  const failed = evaluateReview(progress, failure);
  assert.deepEqual(failed, evaluateReview(undefined, { ...failure, mode: 'free' }));
  assert.equal(evaluateReview(failed, failure), failed);
  assert.equal(evaluateReview(failed, correct), failed);
});

test('新旧のバックアップを復元でき、今日の復習には出題枠の分類を指定できない', () => {
  const scheduled = answer('new');
  const free = answer('free-only', { mode: 'free' });
  const today = answer('new', { mode: 'today' });
  const legacy = {
    version: 3,
    settings: [],
    progress: [scheduled, free].map(log => ({
      ...legacyNextProgress(log.type, log.cardId, undefined, log.rating, log.reviewedAt),
      evaluation: { day: log.day, outcome: 'advance', before: null },
    })),
    review_logs: [{ id: 1, ...scheduled }, { id: 2, ...free }],
  };
  const upgraded = validateBackup(legacy);
  assert.equal(upgraded.version, 5);
  assert.deepEqual(upgraded.review_logs, legacy.review_logs);
  assert.deepEqual(upgraded.progress.map(row => row.dueAt), legacy.progress.map(row => row.dueAt));
  const backup = { ...upgraded, review_logs: [...upgraded.review_logs, { id: 3, ...today }] };
  assert.deepEqual(validateBackup(JSON.parse(JSON.stringify(backup))), backup);
  assert.throws(() => validateBackup({ ...backup, version: 3 }));
  assert.throws(() => validateBackup({ ...backup, review_logs: [{ id: 3, ...today, kind: 'review' }] }));
});

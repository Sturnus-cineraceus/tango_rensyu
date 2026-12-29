import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { cumulativeRange, weeklyMastery } from '../src/achievement-chart.js';
import { summarizeAchievements } from '../src/achievements.js';

test('各期間の累計は初回習得日に基づき、期間の開始日に再集計しない', async () => {
  const backup = JSON.parse(await readFile(new URL('../samples/learning-backup.json', import.meta.url)));
  const totals = summarizeAchievements(backup, Date.parse('2026-12-05T12:00:00Z'));
  const dated = backup.progress.filter(row => row.firstMastered);
  for (const months of [1, 3, 6, 0]) {
    const rows = cumulativeRange(totals, months);
    assert.equal(rows.at(-1).day, totals.day);
    for (const row of rows) {
      for (const type of ['word', 'sentence']) {
        assert.equal(row[type], dated.filter(card => card.type === type && card.firstMastered.day <= row.day).length);
      }
    }
  }
  const weeks = weeklyMastery(totals);
  assert.equal(weeks.length, 8);
  assert.equal(weeks.at(-1).end, totals.day);
  for (const week of weeks) {
    assert.equal(new Date(week.day).getUTCDay(), 1);
    for (const type of ['word', 'sentence']) {
      assert.equal(week[type], dated.filter(card =>
        card.type === type && card.firstMastered.day >= week.day && card.firstMastered.day <= week.end).length);
    }
  }
});

test('月末の期間境界、日付不明、未来日、習得記録のない週を扱う', () => {
  const totals = summarizeAchievements({
    review_logs: [],
    progress: [
      { type: 'word', cardId: 'first', firstMastered: { day: '2024-01-15' } },
      { type: 'sentence', cardId: 'boundary', firstMastered: { day: '2024-02-29' } },
      { type: 'word', cardId: 'undated', mastered: true, firstMastered: null },
      { type: 'sentence', cardId: 'future', firstMastered: { day: '2024-04-01' } },
    ],
  }, new Date(2024, 2, 31, 12).getTime());
  assert.deepEqual(cumulativeRange(totals, 1), [
    { day: '2024-02-29', word: 1, sentence: 1, grammar: 0 },
    { day: '2024-03-31', word: 1, sentence: 1, grammar: 0 },
  ]);
  assert.deepEqual(cumulativeRange(totals, 0).at(-1), { day: '2024-03-31', word: 1, sentence: 1, grammar: 0 });
  const weeks = weeklyMastery(totals);
  assert.equal(weeks.reduce((sum, row) => sum + row.word, 0), 0);
  assert.equal(weeks.find(row => row.day === '2024-02-26').sentence, 1);
  assert.equal(weeks.reduce((sum, row) => sum + row.sentence, 0), 1);
  const empty = { ...totals, series: [] };
  assert.deepEqual(cumulativeRange(empty, 0), []);
  assert.ok(weeklyMastery(empty).every(row => row.word === 0 && row.sentence === 0));
});

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { validateBackup } from '../src/storage.js';
import { applyMastery, evaluateReview, summarizeAchievements } from '../src/achievements.js';
import { validateMaterials } from '../src/materials.js';
import { localDay, nextProgress, availableCards, defaultLimits } from '../src/study.js';

test('sample backup matches its learning history and existing materials', async () => {
  // The fixed fixture was recorded in Japan; local midnight controls review dates.
  process.env.TZ = 'Asia/Tokyo';
  const read = async path => JSON.parse(await readFile(new URL(path, import.meta.url)));
  const data = await read('../samples/learning-backup.json');
  const migrated = validateBackup(data);
  assert.equal(migrated.version, 4);
  assert.deepEqual(validateBackup(migrated), migrated);
  assert.deepEqual(migrated.review_logs, data.review_logs);
  assert.deepEqual(migrated.settings, data.settings);
  const cards = { word: await read('../data/words.json'), sentence: await read('../data/sentences.json') };
  const materials = validateMaterials(cards.word, cards.sentence);
  const states = new Map();
  for (const log of data.review_logs) {
    assert.ok(cards[log.type].some(card => card.id === log.cardId));
    assert.equal(localDay(log.reviewedAt), log.day);
    if (log.mode === 'free') continue;
    const key = `${log.type}:${log.cardId}`;
    const previous = states.get(key);
    assert.equal(log.kind, previous ? 'review' : 'new');
    assert.ok(!previous || previous.dueAt <= log.reviewedAt);
    states.set(key, applyMastery(nextProgress(log.type, log.cardId, previous, log.rating, log.reviewedAt), previous, log));
  }
  assert.deepEqual(data.progress, [...states.values()]);
  for (const { evaluation, ...row } of migrated.progress) {
    const key = `${row.type}:${row.cardId}`;
    if (states.has(key)) {
      assert.deepEqual(row, states.get(key));
      continue;
    }
    const first = data.review_logs.find(log => log.type === row.type && log.cardId === row.cardId);
    assert.equal(first.mode, 'free');
    assert.deepEqual({ ...row, evaluation }, evaluateReview(undefined, first));
  }
  const now = Date.parse('2026-12-05T18:00:00+09:00');
  const summary = summarizeAchievements(migrated, now);
  assert.deepEqual(summary, summarizeAchievements(data, now));
  assert.equal(summary.answers, data.review_logs.length);
  assert.equal(summary.days, new Set(data.review_logs.map(log => log.day)).size);
  for (const type of ['word', 'sentence']) {
    assert.ok(summary[type].total > 0);
    assert.equal(summary[type].studied, new Set(data.review_logs.filter(log => log.type === type).map(log => log.cardId)).size);
    const progress = migrated.progress.filter(row => row.type === type);
    const available = availableCards(materials[type], progress, data.review_logs.filter(log => log.type === type), defaultLimits[type], localDay(now), now);
    assert.ok(available.fresh.length && available.due.length);
    assert.ok(progress.some(row => row.dueAt > now));
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateReview, summarizeAchievements } from '../src/achievements.js';
import { estimateLegacyMemory, legacyMastered, legacyNextProgress } from '../src/legacy-progress.js';
import {
  dayMilliseconds, evaluateMastery, isMemory, memoryPolicies,
  recallAt, reviewInterval, updateMemory,
} from '../src/memory.js';
import { validateBackup } from '../src/storage.js';
import { availableCards, defaultLimits, localDay, nextProgress } from '../src/study.js';

process.env.TZ = 'Asia/Tokyo';
const policy = memoryPolicies.word;
const time = (day, hour = 12) => new Date(2026, 0, day, hour).getTime();
const answer = (reviewedAt, rating, mode = 'free', kind, id) => ({
  type: 'word', cardId: 'test-card', rating, mode, reviewedAt, day: localDay(reviewedAt),
  ...(kind === undefined ? {} : { kind }),
  ...(id === undefined ? {} : { id }),
});
const update = (before, log) => updateMemory(before?.memory, log.rating,
  before ? (log.reviewedAt - before.reviewedAt) / dayMilliseconds : 0, policy);

test('習得の閾値は境界値を含み、60%以上80%未満では以前の状態を保持する', () => {
  for (const [recall, promote, keep] of [
    [0, false, false], [0.599999, false, false], [0.60, false, true],
    [0.799999, false, true], [0.80, true, true], [1, true, true],
  ]) {
    assert.equal(evaluateMastery(false, recall, policy), promote);
    assert.equal(evaluateMastery(true, recall, policy), keep);
  }
});

test('安定性の日数で想起確率が90%になり、評価には実際の経過時間を使う', () => {
  const first = evaluateReview(undefined, answer(time(1), 'good'));
  const s = first.memory.stability;
  assert.equal(s, policy.weights[2]);
  assert.ok(Math.abs(recallAt(first.memory, s, policy) - 0.90) < 1e-12);
  assert.equal(recallAt(first.memory, 0, policy), 1);
  assert.equal(recallAt(first.memory, -30, policy), 1);
  assert.equal(evaluateReview(first, answer(first.dueAt - 1, 'good')), first);
  const due = evaluateReview(first, answer(first.dueAt, 'good'));
  const overdue = evaluateReview(first, answer(first.dueAt + 15 * dayMilliseconds, 'good'));
  assert.ok(overdue.memory.stability > due.memory.stability);
  const old = legacyNextProgress('word', first.cardId, undefined, 'good', time(1));
  assert.equal(legacyNextProgress('word', first.cardId, old, 'good', old.dueAt).interval,
    legacyNextProgress('word', first.cardId, old, 'good', old.dueAt + 15 * dayMilliseconds).interval);
  assert.ok(updateMemory(first.memory, 'good', 0.01, policy).stability <
    updateMemory(first.memory, 'good', 1, policy).stability);
  assert.equal(evaluateReview(due, answer(due.reviewedAt + 1000, 'good')), due);

  const farAway = time(1) + 365 * dayMilliseconds;
  assert.ok(recallAt(due.memory, 365, policy) < policy.demotion);
  assert.equal(summarizeAchievements({ progress: [due], review_logs: [] }, farAway).word.current, 1);
});

test('不正な入力を拒否し、長期の中断後や時計を戻した場合も保存値は有限になる', () => {
  const first = updateMemory(null, 'good', 0, policy);
  for (const bad of [NaN, Infinity, -Infinity, '2']) {
    assert.throws(() => updateMemory(first, 'good', bad, policy), RangeError);
    assert.throws(() => recallAt(first, bad, policy), RangeError);
  }
  for (const bad of [0, NaN, Infinity, 36501]) {
    const invalid = { ...first, stability: bad };
    assert.throws(() => reviewInterval(invalid, policy), RangeError);
    assert.throws(() => updateMemory(invalid, 'easy', 3, policy), RangeError);
  }
  assert.throws(() => updateMemory(first, 'missing', 0, policy), RangeError);
  assert.throws(() => nextProgress('unknown', 'a', undefined, 'good', time(1)), RangeError);
  assert.throws(() => nextProgress('word', 'a', undefined, 'good', Infinity), RangeError);
  for (const elapsed of [-300, 0, 1e6, Number.MAX_VALUE]) {
    for (const rating of ['again', 'hard', 'good', 'easy']) {
      const memory = updateMemory(first, rating, elapsed, policy);
      assert.ok(isMemory(memory, policy));
      assert.ok(Number.isSafeInteger(reviewInterval(memory, policy)));
    }
  }
});

test('単語と英文は共通の初期値を使い、種別ごとに設定とカードの状態を分けられる', () => {
  assert.notEqual(memoryPolicies.word, memoryPolicies.sentence);
  assert.deepEqual(memoryPolicies.word, memoryPolicies.sentence);
  const word = evaluateReview(undefined, answer(time(1), 'easy'));
  const sentence = evaluateReview(undefined, { ...answer(time(1), 'again'), type: 'sentence' });
  assert.ok(word.memory.stability > sentence.memory.stability);
  const tuned = { ...memoryPolicies.sentence, targetRecall: 0.95, promotion: 0.85,
    weights: memoryPolicies.sentence.weights.map((weight, index) => index === 2 ? weight * 2 : weight) };
  assert.notDeepEqual(updateMemory(null, 'good', 0, tuned), updateMemory(null, 'good', 0, policy));
  assert.ok(reviewInterval(word.memory, tuned) < reviewInterval(word.memory, policy));
  assert.equal(evaluateMastery(false, 0.82, tuned), false);
  assert.equal(evaluateMastery(false, 0.82, policy), true);
});

test('旧ログはID順に再生し、旧予定日と当日の評価制御で有効な回答だけを選ぶ', () => {
  const initial = answer(time(6), 'good', 'scheduled', 'new', 1);
  const scheduled = answer(time(7, 0), 'good', 'scheduled', 'review', 4);
  const failure = answer(time(7, 14), 'again', 'today', undefined, 6);
  const last = answer(time(8, 0), 'hard', 'scheduled', 'review', 9);
  const logs = [
    initial,
    answer(time(6, 16), 'easy', 'free', undefined, 2),
    answer(time(5, 16), 'easy', 'free', undefined, 3),
    scheduled,
    answer(time(7, 13), 'easy', 'today', undefined, 5),
    failure,
    answer(time(7, 15), 'again', 'free', undefined, 7),
    answer(time(7, 16), 'easy', 'free', undefined, 8),
    last,
  ];
  const initialOld = legacyNextProgress('word', initial.cardId, undefined, initial.rating, initial.reviewedAt);
  const failedOld = legacyNextProgress('word', failure.cardId, initialOld, failure.rating, failure.reviewedAt);
  const lastOld = legacyNextProgress('word', last.cardId, failedOld, last.rating, last.reviewedAt);
  const main = { ...lastOld, evaluation: { day: last.day, outcome: 'advance', before: failedOld } };
  const undated = { ...main, cardId: 'undated', repetitions: 4, interval: 40, firstMastered: null };
  const base = { version: 4, progress: [main, undated], settings: [], review_logs: logs.toReversed() };
  const data = validateBackup(base);
  const [replayed, fallback] = data.progress;
  const firstMemory = update(undefined, initial);
  const failedMemory = update({ memory: firstMemory, reviewedAt: initial.reviewedAt }, failure);
  assert.deepEqual(replayed.memory, update({ memory: failedMemory, reviewedAt: failure.reviewedAt }, last));
  assert.deepEqual(replayed.evaluation.before, { memory: failedMemory, mastered: false, reviewedAt: failure.reviewedAt });
  assert.equal(replayed.mastered, false);
  assert.equal(fallback.mastered, true);
  assert.equal(fallback.firstMastered, null);
  assert.deepEqual(fallback.memory, estimateLegacyMemory(undated));
  assert.equal(fallback.evaluation.before.reviewedAt, null);
  assert.deepEqual(data.progress.map(row => row.dueAt), base.progress.map(row => row.dueAt));
  const oldProgress = base.progress.map(row => ({ ...row, mastered: legacyMastered(row) }));
  assert.deepEqual(summarizeAchievements(data, time(8)), summarizeAchievements({ ...base, progress: oldProgress }, time(8)));
  assert.deepEqual(validateBackup(JSON.parse(JSON.stringify(data))), data);
});

test('v3/v4に残るv1/v2の任意学習ログは、旧進捗の照合で評価対象から除外できる', () => {
  const free = answer(time(1), 'easy', 'free', undefined, 1);
  const first = answer(time(2), 'good', 'scheduled', 'new', 2);
  const last = answer(time(3, 0), 'easy', 'scheduled', 'review', 3);
  const baseline = legacyNextProgress(first.type, first.cardId, undefined, first.rating, first.reviewedAt);
  const row = {
    ...legacyNextProgress(last.type, last.cardId, baseline, last.rating, last.reviewedAt),
    evaluation: { day: last.day, outcome: 'advance', before: baseline },
  };
  const restored = validateBackup({ version: 4, progress: [row], review_logs: [free, first, last], settings: [] });
  const state = restored.progress[0];
  assert.deepEqual(state.memory, update({ memory: update(undefined, first), reviewedAt: first.reviewedAt }, last));
  assert.equal(state.evaluation.before.reviewedAt, first.reviewedAt);
});

function simulateAnswer(previous, log, legacy) {
  return legacy ? legacyNextProgress(log.type, log.cardId, previous, log.rating, log.reviewedAt)
    : evaluateReview(previous, log);
}

function simulateCard(rating, legacy) {
  let row;
  let first;
  const trace = [];
  for (let now = time(1); now <= time(91); now = row.dueAt) {
    row = simulateAnswer(row, answer(now, rating, 'scheduled'), legacy);
    const day = Math.floor((now - time(1, 0)) / dayMilliseconds);
    const interval = Math.round((row.dueAt - now) / dayMilliseconds);
    const mastered = legacy ? legacyMastered(row) : row.mastered;
    const point = [day, interval, mastered];
    if (!legacy) point.push(Math.round(1000 * recallAt(row.memory, policy.masteryDays, policy)) / 10);
    trace.push(point);
    if (mastered && !first) first = { day, answers: trace.length };
  }
  return { first, trace };
}

function simulateCohort(type, legacy, mixed) {
  const limits = defaultLimits[type];
  const days = 120;
  const cards = [];
  const rows = new Map();
  let reviews = 0;
  let peakReviews = 0;
  let peakBacklog = 0;
  let backlog = 0;
  let cappedDays = 0;
  for (let day = 1; day <= days; day++) {
    for (let count = 0; count < limits.newLimit; count++) {
      cards.push({ id: String(cards.length), attempts: 0 });
    }
    const now = time(day);
    const available = availableCards(cards, [...rows.values()], [], limits, localDay(now), now);
    assert.equal(available.newCount, limits.newLimit);
    reviews += available.reviewCount;
    peakReviews = Math.max(peakReviews, available.reviewCount);
    backlog = available.due.length - available.reviewCount;
    peakBacklog = Math.max(peakBacklog, backlog);
    if (backlog) cappedDays++;
    for (const card of available.fresh.concat(available.due.slice(0, available.reviewCount))) {
      const draw = (Number(card.id) * 73 + card.attempts * 37 + Math.floor(Number(card.id) / 13) * 19) % 100;
      const rating = !mixed ? 'good' : draw < 8 ? 'again' : draw < 25 ? 'hard' : draw < 85 ? 'good' : 'easy';
      const log = { ...answer(now, rating, 'scheduled'), type, cardId: card.id };
      rows.set(card.id, simulateAnswer(rows.get(card.id), log, legacy));
      card.attempts++;
    }
  }
  return {
    meanReviews: +(reviews / days).toFixed(1), peakReviews, backlog, peakBacklog, cappedDays,
    mastered: [...rows.values()].filter(legacy ? legacyMastered : row => row.mastered).length,
  };
}

test('旧方式と新方式で、初回習得までの日数と継続学習時の復習負荷を比較する', t => {
  for (const rating of ['good', 'easy', 'hard', 'again']) {
    const old = simulateCard(rating, true);
    const current = simulateCard(rating, false);
    if (rating === 'again') {
      assert.equal(current.first, undefined);
      assert.equal(old.first, undefined);
    } else {
      assert.ok(current.first.day < old.first.day);
      assert.ok(current.first.answers <= old.first.answers);
    }
    t.diagnostic(`${rating} ${JSON.stringify({
      old: old.first ?? null, current: current.first ?? null,
      oldTrace: old.trace.slice(0, 6), currentTrace: current.trace.slice(0, 6),
    })}`);
  }
  for (const type of ['word', 'sentence']) {
    for (const mixed of [false, true]) {
      const old = simulateCohort(type, true, mixed);
      const current = simulateCohort(type, false, mixed);
      assert.ok(current.peakReviews <= defaultLimits[type].reviewLimit);
      assert.ok(current.mastered > old.mastered);
      t.diagnostic(`${type} ${mixed ? 'mixed' : 'good'} ${JSON.stringify({ old, current })}`);
    }
  }
});

test('長い中断後の不正解による解除と再習得を旧方式と比較する', t => {
  for (const legacy of [true, false]) {
    const mastered = legacy ? legacyMastered : row => row.mastered;
    let row = simulateAnswer(undefined, answer(time(1), 'easy', 'scheduled'), legacy);
    for (let i = 0; i < 5 && !mastered(row); i++) {
      row = simulateAnswer(row, answer(row.dueAt, 'easy', 'scheduled'), legacy);
    }
    assert.equal(mastered(row), true);
    const first = row.firstMastered;
    const resumedAt = row.reviewedAt + 180 * dayMilliseconds;
    const recall = legacy ? undefined : recallAt(row.memory, 180, policy);
    if (!legacy) {
      assert.equal(summarizeAchievements({ progress: [row], review_logs: [] }, resumedAt).word.current, 1);
    }
    let failures = 0;
    while (failures < 10 && mastered(row)) {
      row = simulateAnswer(row, answer(failures === 0 ? resumedAt : row.dueAt, 'again', 'scheduled'), legacy);
      failures++;
    }
    assert.equal(mastered(row), false);
    if (legacy) assert.equal(failures, 1);
    else assert.ok(failures > 1);
    const demotedAt = row.reviewedAt;
    let successes = 0;
    while (successes < 10 && !mastered(row)) {
      row = simulateAnswer(row, answer(row.dueAt, 'easy', 'scheduled'), legacy);
      successes++;
    }
    assert.equal(mastered(row), true);
    if (!legacy) assert.deepEqual(row.firstMastered, first);
    t.diagnostic(`${legacy ? 'old' : 'current'} ${JSON.stringify({
      recall, failures, successes, recoveryDays: Math.round((row.reviewedAt - demotedAt) / dayMilliseconds),
    })}`);
  }
});

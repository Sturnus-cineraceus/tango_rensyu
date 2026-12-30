import assert from 'node:assert/strict';
import test from 'node:test';
import { availableCards, localDay, shuffledCards, studyQueue } from '../src/study.js';

const now = new Date(2026, 0, 2, 12).getTime();
const today = localDay(now);
const ids = cards => cards.map(card => card.id);

test('任意学習は全件をセッションごとにシャッフルし、元配列を保つ', ({ mock }) => {
  const cards = Object.freeze(['first', 'middle', 'last'].map(id => ({ id })));
  const draws = [0, 0, 0.9, 0];
  const random = mock.method(Math, 'random', () => draws.shift());
  const first = shuffledCards(cards);
  const second = shuffledCards(cards);
  assert.deepEqual(ids(first), ['middle', 'last', 'first']);
  assert.deepEqual(ids(second), ['middle', 'first', 'last']);
  for (const queue of [first, second]) {
    assert.equal(new Set(queue).size, cards.length);
    assert.ok(cards.every(card => queue.includes(card)));
  }
  assert.deepEqual(ids(cards), ['first', 'middle', 'last']);
  assert.deepEqual(shuffledCards([]), []);
  assert.deepEqual(shuffledCards(cards.slice(0, 1)), [cards[0]]);
  assert.equal(random.mock.callCount(), 4);
});

test('新規単語の抽選は残り枠が1件でも未学習の全件を対象とする', ({ mock }) => {
  const cards = Object.freeze([{ id: 'first' }, { id: 'middle' }, { id: 'last' }]);
  const logs = [{ day: today, mode: 'scheduled', kind: 'new' }];
  const available = availableCards(cards, [], logs, { newLimit: 2, reviewLimit: 0 }, today, now);
  Object.freeze(available.fresh);

  const selected = [];
  // Exercise every pair of swap indices for the three candidates.
  for (const first of [0, 0.5, 0.9]) {
    for (const second of [0, 0.9]) {
      const draws = [first, second];
      const random = mock.method(Math, 'random', () => draws.shift());
      const queue = studyQueue(available, 'word');
      random.mock.restore();
      assert.equal(queue.length, 1);
      assert.equal(draws.length, 0);
      selected.push(queue[0].id);
    }
  }
  assert.deepEqual(selected.sort(), ['first', 'first', 'last', 'last', 'middle', 'middle']);
  assert.deepEqual(ids(cards), ['first', 'middle', 'last']);
});

test('新規と復習を混在させ、学習済み単語を除外しつつ復習の期限順を保つ', ({ mock }) => {
  const cards = ['later', 'new-first', 'future', 'oldest', 'new-last', 'older'].map(id => ({ id }));
  const progress = [
    { cardId: 'later', dueAt: now },
    { cardId: 'future', dueAt: now + 1 },
    { cardId: 'oldest', dueAt: now - 2 },
    { cardId: 'older', dueAt: now - 1 },
  ];
  const available = availableCards(cards, progress, [], { newLimit: 3, reviewLimit: 2 }, today, now);
  const draws = [0, 0, 0.9, 0];
  mock.method(Math, 'random', () => draws.shift());

  const queueIds = ids(studyQueue(available, 'word'));
  assert.deepEqual(queueIds, ['new-last', 'oldest', 'new-first', 'older']);
  assert.equal(new Set(queueIds).size, queueIds.length);
  assert.deepEqual(ids(available.fresh), ['new-first', 'new-last']);
  assert.deepEqual(ids(available.due), ['oldest', 'older', 'later']);
});

test('新規候補が0件の場合や当日の新規枠を消費済みの場合は復習だけを選ぶ', ({ mock }) => {
  const learned = { id: 'learned' };
  const progress = [{ cardId: learned.id, dueAt: now }];
  const settings = { newLimit: 1, reviewLimit: 1 };
  const random = mock.method(Math, 'random');

  const noFresh = availableCards([learned], progress, [], settings, today, now);
  assert.deepEqual(studyQueue(noFresh, 'word'), [learned]);

  const logs = [{ day: today, mode: 'scheduled', kind: 'new' }];
  const noSlots = availableCards([learned, { id: 'fresh' }], progress, logs, settings, today, now);
  assert.deepEqual(studyQueue(noSlots, 'word'), [learned]);

  const empty = availableCards([], [], [], settings, today, now);
  assert.deepEqual(studyQueue(empty, 'word'), []);
  assert.equal(random.mock.callCount(), 0);
});

for (const type of ['word', 'sentence', 'grammar']) {
  test(`${type} の通常学習は新規全件から上限まで抽選し、復習の期限順を保つ`, ({ mock }) => {
    const cards = ['later', 'first', 'middle', 'oldest', 'last'].map(id => ({ id }));
    const progress = [
      { cardId: 'later', dueAt: now },
      { cardId: 'oldest', dueAt: now - 1 },
    ];
    const available = availableCards(cards, progress, [], { newLimit: 2, reviewLimit: 2 }, today, now);
    const draws = [0, 0, 0, 0.9, 0];
    mock.method(Math, 'random', () => draws.shift());

    const queueIds = ids(studyQueue(available, type));
    assert.deepEqual(queueIds, ['middle', 'oldest', 'last', 'later']);
    assert.equal(new Set(queueIds).size, queueIds.length);
  });
}

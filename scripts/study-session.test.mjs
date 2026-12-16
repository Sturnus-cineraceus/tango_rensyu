import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudySession, selectStudy } from '../src/study-session.js';

const day = '2026-12-01';
const first = { id: 'first' };
const second = { id: 'second' };
const sentence = { id: 'example' };
const queue = [first, second];
const start = (session, options = {}) => session.start({ id: 'session', type: 'word',
  mode: 'scheduled', day, queue, ...options });

test('残り出題枠と通常学習の履歴に応じて各モードのキューを確定する', () => {
  const available = { fresh: queue, due: [], newCount: 1, reviewCount: 0 };
  const records = { cards: queue, today: day, logs: [], available };
  assert.equal(selectStudy(records, 'word').mode, 'scheduled');
  assert.equal(selectStudy(records, 'word').queue.length, 1);
  assert.deepEqual(selectStudy(records, 'word', 'today').queue, []);
  assert.deepEqual(new Set(selectStudy(records, 'word', 'free').queue), new Set(queue));

  const done = { ...records, available: { ...available, newCount: 0 },
    logs: [{ day, type: 'word', cardId: second.id, mode: 'scheduled' }] };
  assert.deepEqual(selectStudy(done, 'word'), { type: 'word', mode: 'today', day, queue: [second] });
});

test('例文を問題に固定し、履歴の往復で現在の回答状態を保つ', async () => {
  let draws = 0;
  const session = createStudySession({
    save: async () => {},
    examplesFor: id => id === first.id ? [{ id: 'other' }, sentence] : [],
    random: () => { draws++; return 0.9; },
  });
  const route = { studyId: 'session' };
  const exampleRoute = { ...route, exampleId: 0 };
  assert.equal(start(session).phase, 'question');
  assert.equal(session.openExample().phase, 'question-example');
  assert.equal(session.current().example, sentence);
  assert.equal(session.reveal(), undefined);
  assert.equal(await session.rate('good'), undefined);
  assert.equal(session.openExample(), undefined);
  assert.equal(session.restore(route).phase, 'question');
  assert.equal(session.restore(exampleRoute).phase, 'question-example');
  session.restore(route);
  assert.equal(session.reveal().phase, 'answer');
  assert.equal(session.openExample().phase, 'answer-example');
  assert.equal(session.current().example, sentence);
  assert.equal(draws, 1);
  assert.equal(session.restore(route).phase, 'answer');
  assert.equal(session.restore(exampleRoute).phase, 'answer-example');
  session.restore(route);
  const next = await session.rate('good');
  assert.equal(next.phase, 'question');
  assert.equal(next.card, second);
  assert.equal(next.example, undefined);
  assert.equal(session.restore(exampleRoute).phase, 'question');
  assert.equal(session.openExample(), undefined);
  assert.equal(session.restore({ studyId: 'old-session' }), undefined);
});

test('自己評価は保存完了まで1回だけ受理し、最終問題の習得を確定する', async () => {
  let complete;
  const awaitingSave = new Promise(resolve => { complete = resolve; });
  const reviews = [];
  const session = createStudySession({
    save: review => { reviews.push(review); return awaitingSave; },
    examplesFor: () => [],
  });
  assert.equal(start(session, { queue: [] }), undefined);
  assert.equal(session.current(), undefined);
  start(session, { queue: [first] });
  assert.equal(start(session), undefined);
  assert.equal(await session.rate('good'), undefined);
  session.reveal();
  assert.equal(await session.rate('invalid'), undefined);
  const result = session.rate('good');
  assert.equal(session.current().phase, 'saving');
  assert.equal(await session.rate('easy'), undefined);
  assert.equal(session.restore({ studyId: 'session' }), undefined);
  assert.deepEqual(reviews, [{ type: 'word', cardId: first.id, rating: 'good', mode: 'scheduled', day }]);
  const firstMastered = { reviewedAt: 100, day };
  complete(firstMastered);
  assert.equal((await result).phase, 'finished');
  assert.equal(session.confirmedMasteries([{ type: 'word', cardId: first.id, firstMastered }]), 1);
  assert.equal(session.confirmedMasteries([{ type: 'word', cardId: first.id }]), 0);
  assert.equal(session.reveal(), undefined);
  assert.equal(session.openExample(), undefined);
  assert.equal(session.restore({ studyId: 'session' }), undefined);
  assert.equal(await session.rate('good'), undefined);
  assert.equal(start(session, { id: 'again' }).phase, 'question');
});

test('保存が失敗した問題は再評価でき、中断したセッションの保存結果で新しい学習を更新しない', async () => {
  let complete;
  let reject = true;
  const session = createStudySession({
    save: () => reject ? Promise.reject(new Error('save failed')) : new Promise(resolve => { complete = resolve; }),
    examplesFor: () => [sentence],
  });
  start(session);
  session.reveal();
  await assert.rejects(session.rate('good'), /save failed/);
  assert.equal(session.current().phase, 'answer');
  assert.equal(session.current().card, first);
  reject = false;
  const saving = session.rate('good');
  session.clear();
  assert.equal(session.current(), undefined);
  assert.equal(session.restore({ studyId: 'session', exampleId: 0 }), undefined);
  start(session, { id: 'new-session' });
  complete();
  assert.equal(await saving, undefined);
  assert.equal(session.current().phase, 'question');
  assert.equal(session.current().position, 0);
});

test('日付変更で拒否された問題は再評価せず、復帰しても案内状態を保つ', async () => {
  const { StudyDayChangedError } = await import('../src/storage.js');
  let calls = 0;
  const session = createStudySession({ save: async () => { calls++; throw new StudyDayChangedError(); }, examplesFor: () => [] });
  start(session);
  session.reveal();
  await assert.rejects(session.rate('good'), StudyDayChangedError);
  assert.equal(session.current().phase, 'day-changed');
  assert.equal(session.current().position, 0);
  assert.equal(await session.rate('good'), undefined);
  assert.equal(session.restore({ studyId: 'session' }).phase, 'day-changed');
  assert.equal(calls, 1);
});

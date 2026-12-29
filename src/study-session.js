import { createAttempt } from './grammar.js';
import { StudyDayChangedError } from './storage.js';
import { dailyStudy, ratings, shuffledCards, studyQueue } from './study.js';

export function selectStudy(records, type, requestedMode) {
  const { cards, today: day, available } = records;
  if (requestedMode === 'free') return { type, mode: 'free', day, queue: shuffledCards(cards) };
  const daily = dailyStudy(records, type);
  const mode = requestedMode ?? daily.mode;
  let queue = [];
  if (daily.enabled && mode === daily.mode) {
    queue = mode === 'scheduled' ? studyQueue(available, type) : shuffledCards(daily.reviewCards);
  }
  return { type, mode, day, queue };
}

export function createStudySession({ save, examplesFor, random = () => Math.random() }) {
  let session;

  function current() {
    if (!session) return;
    const { id, type, mode, queue, position, phase, examples, example } = session;
    return { id, type, mode, total: queue.length, position, phase, card: queue[position],
      ...(session.attempt && { attempt: session.attempt }),
      hasExamples: !!examples.length, example };
  }

  function prepareQuestion(active) {
    active.phase = 'question';
    active.attempt = active.type === 'grammar' ? createAttempt(active.queue[active.position]) : undefined;
    active.example = undefined;
    active.examples = active.type === 'word' ? examplesFor(active.queue[active.position].id) ?? [] : [];
  }

  function start({ id, type, mode, day, queue }) {
    if (!queue.length || (session && session.phase !== 'finished')) return;
    session = { id, type, mode, day, queue, position: 0, newlyMastered: new Map() };
    prepareQuestion(session);
    return current();
  }

  function reveal() {
    if (session?.phase !== 'question') return;
    if (session.attempt && !session.attempt.submit()) return;
    session.phase = 'answer';
    return current();
  }

  function openExample() {
    if (!['question', 'answer'].includes(session?.phase) || !session.examples.length) return;
    session.example ??= session.examples[Math.floor(random() * session.examples.length)];
    session.phase += '-example';
    return current();
  }

  function restore({ studyId, exampleId }) {
    if (!session || session.id !== studyId || ['saving', 'finished'].includes(session.phase)) return;
    if (session.phase === 'day-changed') return current();
    const answered = session.phase === 'answer' || session.phase === 'answer-example';
    const phase = answered ? 'answer' : 'question';
    session.phase = session.example && exampleId === session.position ? phase + '-example' : phase;
    return current();
  }

  async function rate(rating) {
    const active = session;
    if (active?.phase !== 'answer' || !ratings.includes(rating)) return;
    if (active.attempt && !active.attempt.allowedRatings.includes(rating)) return;
    active.phase = 'saving';
    const { type, mode, day, queue, position } = active;
    const cardId = queue[position].id;
    let firstMastered;
    try {
      firstMastered = await save({ type, cardId, rating, mode, day });
    } catch (error) {
      active.phase = error instanceof StudyDayChangedError ? 'day-changed' : 'answer';
      throw error;
    }
    if (session !== active) return;
    if (firstMastered) active.newlyMastered.set(cardId, firstMastered);
    active.position++;
    if (active.position < queue.length) {
      prepareQuestion(active);
    } else {
      active.phase = 'finished';
      active.attempt = undefined;
      active.example = undefined;
      active.examples = [];
    }
    return current();
  }

  function confirmedMasteries(progress) {
    if (session?.phase !== 'finished') return 0;
    const { type, newlyMastered } = session;
    return progress.filter(row => {
      const first = newlyMastered.get(row.cardId);
      return row.type === type && first && row.firstMastered?.reviewedAt === first.reviewedAt &&
        row.firstMastered.day === first.day;
    }).length;
  }

  return { current, start, reveal, openExample, restore, rate, confirmedMasteries,
    clear: () => { session = undefined; } };
}

import { dayMilliseconds, memoryPolicies, reviewInterval, updateMemory } from './memory.js';

export const types = ['word', 'sentence', 'grammar'];
export const ratings = ['again', 'hard', 'good', 'easy'];
export const limits = ['newLimit', 'reviewLimit'];
export const latestTimestamp = 8.64e15;
export const defaultLimits = {
  word: { newLimit: 20, reviewLimit: 100 },
  sentence: { newLimit: 5, reviewLimit: 20 },
  grammar: { newLimit: 5, reviewLimit: 20 },
};

export function localDay(time) {
  const date = new Date(time);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function nextProgress(type, cardId, previous, rating, now) {
  if (!types.includes(type) || !Number.isSafeInteger(now) || now <= 0 || now >= latestTimestamp) {
    throw new RangeError('学習評価の種別または日時が不正です。');
  }
  const policy = memoryPolicies[type];
  const elapsed = previous?.reviewedAt == null ? 0 : (now - previous.reviewedAt) / dayMilliseconds;
  const memory = updateMemory(previous?.memory, rating, elapsed, policy);
  const interval = reviewInterval(memory, policy);

  return { type, cardId, memory, dueAt: reviewDueAt(now, interval), reviewedAt: now };
}

export function reviewDueAt(now, interval) {
  const due = new Date(now);
  due.setDate(due.getDate() + interval);
  due.setHours(0, 0, 0, 0);
  const dueAt = due.getTime();
  return Number.isFinite(dueAt) ? dueAt : latestTimestamp;
}

export function acceptsEvaluation(previous, log, early) {
  const sameDay = previous?.evaluation?.day === log.day;
  if (sameDay && previous.evaluation.outcome === 'again') return false;
  if (log.rating === 'again') return true;
  return log.mode !== 'today' && !sameDay && !early;
}

export function getDailyUsage(logs) {
  const usage = { new: 0, review: 0 };
  for (const log of logs) {
    if (log.mode === 'scheduled') usage[log.kind]++;
  }
  return usage;
}

export function availableCards(cards, progress, logs, settings, today, now) {
  const byId = new Map(progress.map(record => [record.cardId, record]));
  const usage = getDailyUsage(logs.filter(log => log.day === today));
  const fresh = [];
  const due = [];
  for (const card of cards) {
    const record = byId.get(card.id);
    if (!record) fresh.push(card);
    else if (record.dueAt <= now) due.push(card);
  }
  due.sort((a, b) => byId.get(a.id).dueAt - byId.get(b.id).dueAt);
  return {
    fresh,
    due,
    newCount: Math.min(fresh.length, Math.max(0, settings.newLimit - usage.new)),
    reviewCount: Math.min(due.length, Math.max(0, settings.reviewLimit - usage.review)),
  };
}

export function shuffledCards(cards) {
  const shuffled = cards.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

export function isScheduledAnswer(log, type, day) {
  return log.mode === 'scheduled' && log.type === type && log.day === day;
}

export function dailyStudy({ cards, logs, today, available }, type) {
  if (available.newCount + available.reviewCount > 0) {
    return { mode: 'scheduled', enabled: true };
  }
  const ids = new Set(logs.filter(log => isScheduledAnswer(log, type, today)).map(log => log.cardId));
  const reviewCards = cards.filter(card => ids.has(card.id));
  return { mode: 'today', enabled: reviewCards.length > 0, reviewCards };
}

export function studyQueue({ fresh, due, newCount, reviewCount }, type) {
  const newCandidates = type === 'word' && newCount > 0 ? shuffledCards(fresh) : fresh;
  const newCards = newCandidates.slice(0, newCount).reverse();
  const reviews = due.slice(0, reviewCount).reverse();
  const queue = [];
  while (newCards.length && reviews.length) {
    // Interleave the two ordered lists without imposing a fixed composition.
    const remaining = newCards.length + reviews.length;
    queue.push(Math.random() * remaining < newCards.length ? newCards.pop() : reviews.pop());
  }
  return queue.concat(newCards.reverse(), reviews.reverse());
}

export function settingsFor(data, type) {
  return data.settings.find(row => row.type === type) ?? defaultLimits[type];
}

export function recordsFor(materials, data, type, now) {
  const progress = data.progress.filter(row => row.type === type);
  const logs = data.review_logs.filter(row => row.type === type);
  const cards = materials[type];
  const today = localDay(now);
  return { cards, logs, today, available: availableCards(cards, progress, logs, settingsFor(data, type), today, now) };
}

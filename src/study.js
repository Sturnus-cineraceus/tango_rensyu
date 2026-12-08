export const types = ['word', 'sentence'];
export const ratings = ['again', 'hard', 'good', 'easy'];
export const limits = ['newLimit', 'reviewLimit'];
export const defaultLimits = {
  word: { newLimit: 20, reviewLimit: 100 },
  sentence: { newLimit: 5, reviewLimit: 20 },
};

export function localDay(time) {
  const date = new Date(time);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function nextProgress(type, cardId, previous, rating, now) {
  // SM-2 quality scores for the four self-assessment buttons.
  const quality = { again: 1, hard: 3, good: 4, easy: 5 }[rating];
  const previousEase = previous?.ease ?? 2.5;
  const repetitions = quality < 3 ? 0 : (previous?.repetitions ?? 0) + 1;
  const ease = Math.max(1.3, previousEase + 0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02));
  let interval = 1;
  if (repetitions === 2) interval = 6;
  if (repetitions > 2) interval = Math.min(36500, Math.ceil(previous.interval * ease));

  const due = new Date(now);
  due.setDate(due.getDate() + interval);
  due.setHours(0, 0, 0, 0);
  return { type, cardId, repetitions, ease, interval, dueAt: due.getTime(), reviewedAt: now };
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

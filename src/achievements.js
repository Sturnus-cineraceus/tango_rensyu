import { localDay, nextProgress } from './study.js';

export const masteryInterval = 30;
export const isMastered = progress => progress?.interval >= masteryInterval;

function cardKey({ type, cardId }) {
  return JSON.stringify([type, cardId]);
}

export function applyMastery(next, previous, log) {
  if (previous?.firstMastered !== undefined) next.firstMastered = previous.firstMastered;
  else if (isMastered(next)) next.firstMastered = { reviewedAt: log.reviewedAt, day: log.day };
  return next;
}

function positiveEvaluation(day, previous) {
  if (!previous) return { day, outcome: 'advance', before: null };
  const { ease, interval, repetitions } = previous;
  return { day, outcome: 'advance', before: { ease, interval, repetitions } };
}

export function evaluateReview(previous, log) {
  const { type, cardId, rating, reviewedAt, day } = log;
  const evaluation = previous?.evaluation;
  const sameDay = evaluation?.day === day;
  if (sameDay && evaluation.outcome === 'again') return previous;
  if (rating !== 'again' && previous && (sameDay || previous.dueAt > reviewedAt)) return previous;

  let baseline = previous;
  if (rating === 'again' && sameDay && evaluation.before !== undefined) {
    baseline = evaluation.before && { ...evaluation.before };
    const first = previous.firstMastered;
    // A first mastery from the superseded evaluation is provisional.
    if (baseline && (first?.day !== day || first.reviewedAt !== previous.reviewedAt)) {
      baseline.firstMastered = first;
    }
  }
  const next = applyMastery(nextProgress(type, cardId, baseline, rating, reviewedAt), baseline, log);
  next.evaluation = rating === 'again' ? { day, outcome: 'again' } : positiveEvaluation(day, previous);
  return next;
}

export function migrateProgress(progress, logs, oldVersion) {
  const histories = new Map();
  const firstFree = new Map();
  const lastScheduled = new Map();
  // The auto-incremented IDs record commit order even if the device clock changes.
  for (const log of logs.slice().sort((a, b) => a.id - b.id)) {
    const key = cardKey(log);
    if (log.mode === 'free') {
      if (!firstFree.has(key)) firstFree.set(key, log);
      continue;
    }
    lastScheduled.set(key, log);
    const previous = histories.get(key);
    if ((previous === undefined ? 'new' : 'review') !== log.kind || previous === null) {
      histories.set(key, null);
      continue;
    }
    const next = applyMastery(nextProgress(log.type, log.cardId, previous, log.rating, log.reviewedAt), previous, log);
    next.evaluation = log.rating === 'again' ? { day: log.day, outcome: 'again' } : positiveEvaluation(log.day, previous);
    histories.set(key, next);
  }
  const migrated = progress.map(row => {
    const key = cardKey(row);
    firstFree.delete(key);
    const replay = histories.get(key);
    const matches = replay && ['interval', 'repetitions', 'ease', 'reviewedAt']
      .every(field => replay[field] === row[field]);
    const last = lastScheduled.get(key);
    const day = last?.reviewedAt === row.reviewedAt ? last.day : localDay(row.reviewedAt);
    const evaluation = matches ? replay.evaluation : { day, outcome: row.repetitions === 0 ? 'again' : 'advance' };
    const updated = { ...row, evaluation };
    if (oldVersion === 1) {
      if (matches && replay.firstMastered) updated.firstMastered = replay.firstMastered;
      else if (isMastered(row)) updated.firstMastered = null;
    }
    return updated;
  });
  for (const log of firstFree.values()) migrated.push(evaluateReview(undefined, log));
  return migrated;
}

export function dayOffset(day, offset) {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export function weekStart(day) {
  const weekday = new Date(day).getUTCDay();
  return dayOffset(day, -((weekday + 6) % 7));
}

export function summarizeAchievements({ progress, review_logs: logs }, now = Date.now(), materials) {
  const day = localDay(now);
  const days = new Set();
  const counts = () => ({ current: 0, total: 0, studied: 0, today: 0, undated: 0, answers: 0 });
  const word = counts();
  const sentence = counts();
  const byType = { word, sentence };
  const studied = { word: new Set(), sentence: new Set() };
  const currentIds = materials && {
    word: materials.wordMap,
    sentence: new Set(materials.sentence.map(card => card.id)),
  };
  const isCurrent = row => !currentIds || currentIds[row.type].has(row.cardId);
  const byDay = new Map();
  for (const log of logs) {
    days.add(log.day);
    byType[log.type].answers++;
    if (log.mode !== 'today' && isCurrent(log)) studied[log.type].add(log.cardId);
  }
  let streak = 0;
  // Before the first answer today, yesterday's streak is still active.
  for (let date = days.has(day) ? day : dayOffset(day, -1); days.has(date); date = dayOffset(date, -1)) {
    streak++;
  }
  for (const row of progress) {
    const count = byType[row.type];
    if (isCurrent(row)) {
      studied[row.type].add(row.cardId);
      if (isMastered(row)) count.current++;
    }
    if (row.firstMastered === undefined) continue;
    count.total++;
    if (row.firstMastered === null) {
      count.undated++;
      continue;
    }
    const firstDay = row.firstMastered.day;
    if (firstDay === day) count.today++;
    if (!byDay.has(firstDay)) byDay.set(firstDay, { word: 0, sentence: 0 });
    byDay.get(firstDay)[row.type]++;
  }
  word.studied = studied.word.size;
  sentence.studied = studied.sentence.size;

  const series = [];
  if (byDay.size) {
    byDay.set(day, byDay.get(day) ?? { word: 0, sentence: 0 });
    const dates = [...byDay.keys()].sort();
    series.push({ day: dayOffset(dates[0], -1), word: 0, sentence: 0 });
    let words = 0;
    let sentences = 0;
    for (const date of dates) {
      words += byDay.get(date).word;
      sentences += byDay.get(date).sentence;
      series.push({ day: date, word: words, sentence: sentences });
    }
  }
  return { day, word, sentence, answers: logs.length, days: days.size, streak, series };
}

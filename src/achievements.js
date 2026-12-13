import { acceptsEvaluation, localDay, nextProgress } from './study.js';
import { evaluateMastery, memoryPolicies, recallAt } from './memory.js';

export const isMastered = progress => progress?.mastered === true;

export function evaluateReview(previous, log) {
  const { type, cardId, rating, reviewedAt, day } = log;
  if (!acceptsEvaluation(previous, log, previous?.dueAt > reviewedAt)) return previous;

  const evaluation = previous?.evaluation;
  const replaces = rating === 'again' && evaluation?.day === day && evaluation.before !== undefined;
  const baseline = replaces ? evaluation.before : previous;
  const next = nextProgress(type, cardId, baseline, rating, reviewedAt);
  const policy = memoryPolicies[type];
  next.mastered = evaluateMastery(isMastered(baseline), recallAt(next.memory, policy.masteryDays, policy), policy);

  // A first mastery from the superseded evaluation is provisional.
  const first = previous?.firstMastered;
  if (first !== undefined && !(replaces && first?.day === day && first.reviewedAt === previous.reviewedAt)) {
    next.firstMastered = first;
  } else if (next.mastered) {
    next.firstMastered = { reviewedAt, day };
  }
  if (rating === 'again') {
    next.evaluation = { day, outcome: 'again' };
  } else {
    const before = previous ? {
      memory: previous.memory, mastered: previous.mastered, reviewedAt: previous.reviewedAt,
    } : null;
    next.evaluation = { day, outcome: 'advance', before };
  }
  return next;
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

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

export function recoverMastery(progress, logs) {
  const histories = new Map();
  // The auto-incremented IDs record commit order even if the device clock changes.
  for (const log of logs.filter(row => row.mode === 'scheduled').sort((a, b) => a.id - b.id)) {
    const key = cardKey(log);
    const previous = histories.get(key);
    if ((previous === undefined ? 'new' : 'review') !== log.kind || previous === null) {
      histories.set(key, null);
      continue;
    }
    const next = nextProgress(log.type, log.cardId, previous, log.rating, log.reviewedAt);
    histories.set(key, applyMastery(next, previous, log));
  }
  return progress.map(row => {
    const replay = histories.get(cardKey(row));
    const matches = replay && ['interval', 'repetitions', 'ease', 'reviewedAt']
      .every(field => replay[field] === row[field]);
    if (matches && replay.firstMastered) return { ...row, firstMastered: replay.firstMastered };
    if (isMastered(row)) return { ...row, firstMastered: null };
    return row;
  });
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

export function summarizeAchievements({ progress, review_logs: logs }, now = Date.now()) {
  const day = localDay(now);
  const days = new Set(logs.map(log => log.day));
  let streak = 0;
  // Before the first answer today, yesterday's streak is still active.
  for (let date = days.has(day) ? day : dayOffset(day, -1); days.has(date); date = dayOffset(date, -1)) {
    streak++;
  }
  const counts = () => ({ current: 0, total: 0, studied: 0, today: 0, undated: 0 });
  const word = counts();
  const sentence = counts();
  const byType = { word, sentence };
  const studied = { word: new Set(), sentence: new Set() };
  const byDay = new Map();
  for (const log of logs) studied[log.type].add(log.cardId);
  for (const row of progress) {
    studied[row.type].add(row.cardId);
    const count = byType[row.type];
    if (isMastered(row)) count.current++;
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

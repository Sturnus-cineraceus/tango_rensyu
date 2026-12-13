import { dayMilliseconds, memoryPolicies, updateMemory } from './memory.js';
import { acceptsEvaluation, localDay, reviewDueAt } from './study.js';

export const legacyMastered = row => row?.interval >= 30;

export function legacyNextProgress(type, cardId, previous, rating, now) {
  const quality = { again: 1, hard: 3, good: 4, easy: 5 }[rating];
  const repetitions = quality < 3 ? 0 : (previous?.repetitions ?? 0) + 1;
  const previousEase = previous?.ease ?? 2.5;
  const ease = Math.max(1.3, previousEase + 0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02));
  let interval = 1;
  if (repetitions === 2) interval = 6;
  if (repetitions > 2) interval = Math.min(36500, Math.ceil(previous.interval * ease));
  return { type, cardId, repetitions, ease, interval, dueAt: reviewDueAt(now, interval), reviewedAt: now };
}

export function legacyRecordMastery(next, previous, log) {
  if (previous?.firstMastered !== undefined) next.firstMastered = previous.firstMastered;
  else if (legacyMastered(next)) next.firstMastered = { reviewedAt: log.reviewedAt, day: log.day };
  return next;
}

export function estimateLegacyMemory(row) {
  const policy = memoryPolicies[row.type];
  const rating = row.repetitions === 0 ? 'again' : row.ease < 2.5 ? 'hard' : 'good';
  const initial = updateMemory(null, rating, 0, policy);
  // The previous SM-2 interval is evidence of spacing only after two successes.
  if (row.repetitions < 3) return initial;
  const stability = Math.min(policy.maxStability, Math.max(initial.stability, row.interval / row.ease));
  return { ...initial, stability };
}

const legacySchedule = ({ repetitions, ease, interval }) => ({ repetitions, ease, interval });
const sameSchedule = (a, b) => a === b || !!a && !!b &&
  a.interval === b.interval && a.repetitions === b.repetitions && a.ease === b.ease;
const cardKey = ({ type, cardId }) => JSON.stringify([type, cardId]);

function replayAnswer(previous, log, scheduledOnly) {
  const { type, cardId, rating, reviewedAt, day } = log;
  if (previous === null || (log.mode === 'scheduled' && log.kind !== (previous ? 'review' : 'new'))) {
    return null;
  }
  // A saved scheduled review passed the due check at write time. For free
  // practice use the recorded local day rather than the importing time zone.
  const early = previous && log.mode === 'free' &&
    Date.parse(day) < Date.parse(previous.evaluation.day) + previous.interval * dayMilliseconds;
  if (!scheduledOnly && !acceptsEvaluation(previous, log, early)) return previous;

  const replaces = !scheduledOnly && rating === 'again' && previous?.evaluation.day === day;
  const baseline = replaces ? previous.before : previous;
  const next = legacyRecordMastery(legacyNextProgress(type, cardId, baseline, rating, reviewedAt), baseline, log);
  const elapsed = baseline ? (reviewedAt - baseline.reviewedAt) / dayMilliseconds : 0;
  next.memory = updateMemory(baseline?.memory, rating, elapsed, memoryPolicies[type]);
  if (rating === 'again') {
    next.evaluation = { day, outcome: 'again' };
  } else {
    next.evaluation = { day, outcome: 'advance', before: baseline ? legacySchedule(baseline) : null };
    // Keep one rollback snapshot without retaining a chain of history.
    if (baseline) {
      const { before, ...snapshot } = baseline;
      next.before = snapshot;
    } else {
      next.before = null;
    }
  }
  return next;
}

export function migrateLegacyProgress(progress, logs, oldVersion) {
  const histories = new Map();
  const firstFree = new Map();
  const lastScheduled = new Map();
  const scheduledOnly = oldVersion < 3;
  // Auto-incremented IDs preserve commit order across device clock changes.
  const ordered = logs.slice().sort((a, b) => a.id - b.id);
  for (const log of ordered) {
    const key = cardKey(log);
    if (scheduledOnly && log.mode === 'free') {
      if (!firstFree.has(key)) firstFree.set(key, log);
      continue;
    }
    if (scheduledOnly) lastScheduled.set(key, log);
    histories.set(key, replayAnswer(histories.get(key), log, scheduledOnly));
  }
  const earlier = new Map();
  if (!scheduledOnly) {
    // v3/v4 progress can include answers accumulated under the v1/v2 rules.
    // Retry that interpretation only for cards whose newer replay did not match.
    const retry = new Set(progress.filter(row => !matchesReview(histories.get(cardKey(row)), row)).map(cardKey));
    if (retry.size) {
      for (const log of ordered) {
        const key = cardKey(log);
        if (!retry.has(key)) continue;
        if (log.mode === 'scheduled') {
          earlier.set(key, replayAnswer(earlier.get(key), log, true));
        } else if (log.mode === 'free' && !firstFree.has(key)) {
          firstFree.set(key, log);
        }
      }
    }
  }
  const rows = progress.map(row => {
    const key = cardKey(row);
    const first = firstFree.get(key);
    firstFree.delete(key);
    let replay = histories.get(key);
    if (!matchesReview(replay, row, scheduledOnly)) {
      const prior = earlier.has(key) ? earlier.get(key) : first && replayAnswer(undefined, first, true);
      replay = !scheduledOnly && matchesReview(prior, row) ? prior : null;
    }
    const last = lastScheduled.get(key);
    const evaluation = row.evaluation ?? replay?.evaluation ?? {
      day: last?.reviewedAt === row.reviewedAt ? last.day : localDay(row.reviewedAt),
      outcome: row.repetitions === 0 ? 'again' : 'advance',
    };
    const firstMastered = oldVersion === 1
      ? replay?.firstMastered ?? (legacyMastered(row) ? null : undefined)
      : row.firstMastered;
    return migrateRow(row, evaluation, replay, firstMastered);
  });
  if (scheduledOnly) {
    for (const log of firstFree.values()) {
      const replay = replayAnswer(undefined, log, true);
      rows.push(migrateRow(replay, replay.evaluation, replay));
    }
  }
  return rows;
}

function matchesReview(replay, row, scheduledOnly = false) {
  return sameSchedule(replay, row) && replay.reviewedAt === row.reviewedAt &&
    (scheduledOnly || (replay.evaluation.day === row.evaluation.day &&
      replay.evaluation.outcome === row.evaluation.outcome &&
      sameSchedule(replay.evaluation.before, row.evaluation.before)));
}

function migrateRow(row, evaluation, replay, firstMastered) {
  const { type, cardId, dueAt, reviewedAt } = row;
  const next = {
    type, cardId, dueAt, reviewedAt,
    memory: replay?.memory ?? estimateLegacyMemory(row), mastered: legacyMastered(row),
  };
  if (firstMastered !== undefined) next.firstMastered = firstMastered;
  const { day, outcome, before } = evaluation;
  next.evaluation = { day, outcome };
  if (before !== undefined) {
    next.evaluation.before = before && {
      memory: replay?.before?.memory ?? estimateLegacyMemory({ ...before, type }),
      mastered: legacyMastered(before),
      reviewedAt: replay?.before?.reviewedAt ?? null,
    };
  }
  return next;
}

import { defaultLimits, getDailyUsage, isScheduledAnswer, latestTimestamp, limits, localDay, ratings, types } from './study.js';
import { evaluateReview } from './achievements.js';
import { migrateLegacyProgress } from './legacy-progress.js';
import { isMemory, memoryPolicies } from './memory.js';

const stores = ['progress', 'review_logs', 'settings'];
const backupMetadata = 'backup_metadata';
const databaseVersion = 5;
const backupVersion = 5;
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const nonnegativeInteger = value => value === 0 || positiveInteger(value);
const timestamp = value => positiveInteger(value) && Number.isFinite(new Date(value).getTime());
const validCardId = value => typeof value === 'string' && value.trim().length > 0;
function calendarDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

export function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('tango-rensyu', databaseVersion);
    request.onupgradeneeded = ({ oldVersion }) => {
      if (oldVersion < 1) {
        const db = request.result;
        db.createObjectStore('progress', { keyPath: ['type', 'cardId'] })
          .createIndex('dueAt', ['type', 'dueAt']);
        db.createObjectStore('review_logs', { keyPath: 'id', autoIncrement: true })
          .createIndex('day', ['type', 'day']);
        db.createObjectStore('settings', { keyPath: 'type' });
      }
      if (oldVersion < 4) request.result.createObjectStore(backupMetadata);
      if (oldVersion > 0 && oldVersion < 5) {
        const tx = request.transaction;
        const progress = tx.objectStore('progress');
        const rows = progress.getAll();
        const logs = tx.objectStore('review_logs').getAll();
        logs.onsuccess = () => {
          const migrated = migrateLegacyProgress(rows.result, logs.result, oldVersion);
          for (const row of migrated) progress.put(row);
          if (migrated.length) markDataChanged(tx);
        };
      }
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('別のタブを閉じてから再読み込みしてください。'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      initializeBackupMetadata(db).then(() => resolve(db), error => {
        db.close();
        reject(error);
      });
    };
  });
}

function transaction(db, names, mode, run) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, mode);
    let result;
    let failure;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('学習データの処理が中断されました。'));
    try {
      run(tx, value => { result = value; }, error => {
        failure = error;
        tx.abort();
      });
    } catch (error) {
      failure = error;
      tx.abort();
    }
  });
}

function initializeBackupMetadata(db) {
  return transaction(db, [...stores, backupMetadata], 'readwrite', tx => {
    const metadata = tx.objectStore(backupMetadata);
    const state = metadata.get('state');
    state.onsuccess = () => {
      if (state.result) return;
      const keys = stores.map(name => tx.objectStore(name).openKeyCursor());
      keys.at(-1).onsuccess = () => {
        if (keys.some(request => request.result)) {
          metadata.put({ revision: 1, backupRevision: 0 }, 'state');
        }
      };
    };
  });
}

function readRows(tx) {
  const data = { version: backupVersion };
  for (const name of stores) {
    const request = tx.objectStore(name).getAll();
    request.onsuccess = () => { data[name] = request.result; };
  }
  return data;
}

export function readData(db) {
  return transaction(db, stores, 'readonly', (tx, done) => done(readRows(tx)));
}

export function readBackupSnapshot(db) {
  return transaction(db, [...stores, backupMetadata], 'readonly', (tx, done) => {
    const data = readRows(tx);
    const request = tx.objectStore(backupMetadata).get('state');
    request.onsuccess = () => done({ data, revision: request.result?.revision ?? 0 });
  });
}

function updateBackupMetadata(tx, update) {
  const store = tx.objectStore(backupMetadata);
  const request = store.get('state');
  request.onsuccess = () => {
    const next = update(request.result ?? { revision: 0, backupRevision: 0 });
    if (next) store.put(next, 'state');
  };
}

function changedBackupMetadata(state) {
  return {
    ...state,
    revision: state.revision + 1,
  };
}

function markDataChanged(tx) {
  updateBackupMetadata(tx, changedBackupMetadata);
}

export function recordBackupOperation(db, revision, now = Date.now()) {
  return transaction(db, [backupMetadata], 'readwrite', tx => {
    updateBackupMetadata(tx, state => ({
      ...state,
      backupRevision: Math.max(state.backupRevision, revision),
      backupOperatedAt: now,
    }));
  });
}

export function claimBackupReminder(db, display) {
  return transaction(db, [backupMetadata], 'readwrite', tx => {
    // Keep display and the daily check under the same write lock across tabs.
    updateBackupMetadata(tx, state => {
      const today = localDay(Date.now());
      if (state.revision <= state.backupRevision || state.remindedOn === today || !display()) return;
      return { ...state, remindedOn: today };
    });
  });
}

export function saveSettings(db, settings) {
  return transaction(db, ['settings', backupMetadata], 'readwrite', tx => {
    const store = tx.objectStore('settings');
    let changed = false;
    for (const row of settings) {
      const request = store.get(row.type);
      request.onsuccess = () => {
        const previous = request.result ?? defaultLimits[row.type];
        if (limits.every(limit => previous[limit] === row[limit])) return;
        store.put(row);
        if (!changed) markDataChanged(tx);
        changed = true;
      };
    }
  });
}

export class StudyDayChangedError extends Error {
  constructor() {
    super('日付が変わったため、この回答は保存されませんでした。ホームに戻り、学習を開始し直してください。');
    this.name = 'StudyDayChangedError';
  }
}

export function saveReview(db, { type, cardId, rating, mode, day }, now = Date.now()) {
  const names = mode === 'scheduled' ? stores : ['progress', 'review_logs'];
  return transaction(db, [...names, backupMetadata], 'readwrite', (tx, done, abort) => {
    const reviewDay = localDay(now);
    if (!types.includes(type) || !validCardId(cardId) || !ratings.includes(rating) ||
        !['scheduled', 'free', 'today'].includes(mode) || !timestamp(now) || now >= latestTimestamp ||
        !calendarDay(reviewDay)) {
      abort(new Error('学習評価の入力が不正です。'));
      return;
    }
    const logs = tx.objectStore('review_logs');
    const log = { type, cardId, rating, mode, reviewedAt: now, day: reviewDay };
    const progress = tx.objectStore('progress');
    // Read and update the shared state under the same write lock across tabs.
    const current = progress.get([type, cardId]);
    function save(previous) {
      const next = evaluateReview(previous, log);
      if (next !== previous) progress.put(next);
      logs.add(log);
      markDataChanged(tx);
      if (previous?.firstMastered === undefined) done(next?.firstMastered);
    }
    if (mode === 'free') {
      current.onsuccess = () => save(current.result);
      return;
    }

    const changed = () => abort(new Error('出題状況が変わりました。ホームに戻り、学習を開始し直してください。'));
    if (day !== log.day) {
      abort(new StudyDayChangedError());
      return;
    }
    const settings = mode === 'scheduled' ? tx.objectStore('settings').get(type) : undefined;
    const dailyLogs = logs.index('day').getAll([type, log.day]);
    dailyLogs.onsuccess = () => {
      const previous = current.result;
      if (mode === 'today') {
        if (dailyLogs.result.some(row => isScheduledAnswer(row, type, log.day) && row.cardId === cardId)) {
          save(previous);
        } else {
          changed();
        }
        return;
      }
      const kind = previous ? 'review' : 'new';
      const effectiveLimits = settings.result ?? defaultLimits[type];
      const limit = effectiveLimits[kind === 'new' ? 'newLimit' : 'reviewLimit'];
      if (previous?.dueAt > now || getDailyUsage(dailyLogs.result)[kind] >= limit) {
        changed();
        return;
      }
      log.kind = kind;
      save(previous);
    };
  });
}

export function validateBackup(data) {
  const valid = (name, check, key) => {
    if (!Array.isArray(data[name])) return false;
    const seen = new Set();
    for (const row of data[name]) {
      if (!row || !check(row)) return false;
      const id = key(row);
      if (seen.has(id)) return false;
      seen.add(id);
    }
    return true;
  };
  const hasCard = row => types.includes(row.type) && validCardId(row.cardId) && timestamp(row.reviewedAt);
  const validMastery = value => value === undefined || value === null ||
    (timestamp(value.reviewedAt) && calendarDay(value.day));
  const validSchedule = row => row && nonnegativeInteger(row.repetitions) &&
    Number.isFinite(row.ease) && row.ease >= 1.3 && positiveInteger(row.interval);
  const validState = (row, policy) => row && typeof row.mastered === 'boolean' && isMemory(row.memory, policy);
  const validEvaluation = (value, validBefore) => value && calendarDay(value.day) &&
    (value.outcome === 'again' && value.before === undefined ||
      value.outcome === 'advance' && (value.before === undefined || value.before === null || validBefore(value.before)));
  if (![1, 2, 3, 4, backupVersion].includes(data?.version) ||
      !valid('settings', row => types.includes(row.type) &&
        limits.every(limit => nonnegativeInteger(row[limit])), row => row.type) ||
      !valid('progress', row => hasCard(row) && timestamp(row.dueAt) &&
        row.dueAt > row.reviewedAt &&
        (data.version === 1 || validMastery(row.firstMastered)) &&
        (data.version < 5
          ? validSchedule(row) && (data.version < 3 || validEvaluation(row.evaluation, validSchedule))
          : validState(row, memoryPolicies[row.type]) && validEvaluation(row.evaluation, before =>
            validState(before, memoryPolicies[row.type]) && (before.reviewedAt === null || timestamp(before.reviewedAt)))),
        row => JSON.stringify([row.type, row.cardId])) ||
      !valid('review_logs', row => hasCard(row) && positiveInteger(row.id) &&
        ratings.includes(row.rating) && calendarDay(row.day) &&
        (row.mode === 'scheduled' ? ['new', 'review'].includes(row.kind) :
          row.kind === undefined && (row.mode === 'free' || data.version >= 4 && row.mode === 'today')), row => row.id)) {
    throw new Error('対応していない形式か、学習データに不整合があります。');
  }
  // Keep only fields defined by this version of the backup format.
  const memoryState = ({ memory, mastered, reviewedAt }) => ({
    memory: { version: memory.version, stability: memory.stability, difficulty: memory.difficulty },
    mastered, reviewedAt,
  });
  const progress = data.progress.map(source => {
    const { type, cardId, dueAt, reviewedAt, repetitions, ease, interval, firstMastered, evaluation } = source;
    const row = { type, cardId, dueAt, reviewedAt };
    if (data.version < 5) Object.assign(row, { repetitions, ease, interval });
    else Object.assign(row, memoryState(source));
    if (data.version >= 2 && firstMastered !== undefined) {
      row.firstMastered = firstMastered && { reviewedAt: firstMastered.reviewedAt, day: firstMastered.day };
    }
    if (data.version >= 3) {
      const { day, outcome, before } = evaluation;
      row.evaluation = { day, outcome };
      if (before !== undefined) {
        row.evaluation.before = before && (data.version < 5
          ? { repetitions: before.repetitions, ease: before.ease, interval: before.interval }
          : memoryState(before));
      }
    }
    return row;
  });
  return {
    version: backupVersion,
    settings: data.settings.map(({ type, newLimit, reviewLimit }) => ({ type, newLimit, reviewLimit })),
    progress: data.version < 5 ? migrateLegacyProgress(progress, data.review_logs, data.version) : progress,
    review_logs: data.review_logs.map(({ id, type, cardId, reviewedAt, day, rating, mode, kind }) =>
      ({ id, type, cardId, reviewedAt, day, rating, mode, ...(mode === 'scheduled' ? { kind } : {}) })),
  };
}

export function restoreData(db, data) {
  const backup = validateBackup(data);
  return transaction(db, [...stores, backupMetadata], 'readwrite', tx => {
    const current = readRows(tx);
    // Compare once on explicit restore so importing identical data is a no-op.
    updateBackupMetadata(tx, state => {
      if (sameBackup(current, backup)) return;
      for (const name of stores) {
        const store = tx.objectStore(name);
        store.clear();
        for (const row of backup[name]) store.add(row);
      }
      return changedBackupMetadata(state);
    });
  });
}

function sameBackup(current, backup) {
  let normalized;
  try {
    normalized = validateBackup(current);
  } catch {
    return false;
  }
  return stores.every(name => {
    if (normalized[name].length !== backup[name].length) return false;
    const rows = new Set(normalized[name].map(row => JSON.stringify(row)));
    return backup[name].every(row => rows.has(JSON.stringify(row)));
  });
}

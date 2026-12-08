import { defaultLimits, getDailyUsage, isScheduledAnswer, limits, localDay, ratings, types } from './study.js';
import { evaluateReview, migrateProgress } from './achievements.js';

const stores = ['progress', 'review_logs', 'settings'];
const databaseVersion = 3;
const backupVersion = 4;
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const nonnegativeInteger = value => value === 0 || positiveInteger(value);
const timestamp = value => positiveInteger(value) && Number.isFinite(new Date(value).getTime());
const cardId = value => typeof value === 'string' && value.trim().length > 0;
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
      if (oldVersion === 1 || oldVersion === 2) {
        const progress = request.transaction.objectStore('progress');
        const rows = progress.getAll();
        const logs = request.transaction.objectStore('review_logs').getAll();
        logs.onsuccess = () => {
          for (const row of migrateProgress(rows.result, logs.result, oldVersion)) progress.put(row);
        };
      }
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('別のタブを閉じてから再読み込みしてください。'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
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

export function readData(db) {
  return transaction(db, stores, 'readonly', (tx, done) => {
    const data = { version: backupVersion };
    for (const name of stores) {
      const request = tx.objectStore(name).getAll();
      request.onsuccess = () => { data[name] = request.result; };
    }
    done(data);
  });
}

export function saveSettings(db, settings) {
  return transaction(db, ['settings'], 'readwrite', tx => {
    for (const row of settings) tx.objectStore('settings').put(row);
  });
}

export function saveReview(db, { type, cardId, rating, mode, day }, now = Date.now()) {
  const names = mode === 'scheduled' ? stores : ['progress', 'review_logs'];
  return transaction(db, names, 'readwrite', (tx, done, abort) => {
    const logs = tx.objectStore('review_logs');
    const log = { type, cardId, rating, mode, reviewedAt: now, day: localDay(now) };
    const progress = tx.objectStore('progress');
    // Read and update the shared state under the same write lock across tabs.
    const current = progress.get([type, cardId]);
    function save(previous) {
      // Today's review already has a scheduled answer for this card and day.
      const next = mode === 'today' && rating !== 'again' ? previous : evaluateReview(previous, log);
      if (next !== previous) progress.put(next);
      logs.add(log);
      if (previous?.firstMastered === undefined) done(next?.firstMastered);
    }
    if (mode === 'free') {
      current.onsuccess = () => save(current.result);
      return;
    }

    const changed = () => abort(new Error('出題状況が変わりました。ホームに戻り、学習を開始し直してください。'));
    if (day !== log.day) {
      changed();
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
  const hasCard = row => types.includes(row.type) && cardId(row.cardId) && timestamp(row.reviewedAt);
  const validMastery = value => value === undefined || value === null ||
    (timestamp(value.reviewedAt) && calendarDay(value.day));
  const validSchedule = row => row && nonnegativeInteger(row.repetitions) &&
    Number.isFinite(row.ease) && row.ease >= 1.3 && positiveInteger(row.interval);
  const validEvaluation = value => value && calendarDay(value.day) &&
    (value.outcome === 'again' && value.before === undefined ||
      value.outcome === 'advance' && (value.before === undefined || value.before === null || validSchedule(value.before)));
  if (![1, 2, 3, backupVersion].includes(data?.version) ||
      !valid('settings', row => types.includes(row.type) &&
        limits.every(limit => nonnegativeInteger(row[limit])), row => row.type) ||
      !valid('progress', row => hasCard(row) && timestamp(row.dueAt) &&
        row.dueAt > row.reviewedAt && validSchedule(row) &&
        (data.version === 1 || validMastery(row.firstMastered)) &&
        (data.version < 3 || validEvaluation(row.evaluation)),
        row => JSON.stringify([row.type, row.cardId])) ||
      !valid('review_logs', row => hasCard(row) && positiveInteger(row.id) &&
        ratings.includes(row.rating) && calendarDay(row.day) &&
        (row.mode === 'scheduled' ? ['new', 'review'].includes(row.kind) :
          row.kind === undefined && (row.mode === 'free' || data.version >= 4 && row.mode === 'today')), row => row.id)) {
    throw new Error('対応していない形式か、学習データに不整合があります。');
  }
  // Keep only fields defined by this version of the backup format.
  let progress = data.progress.map(({ type, cardId, dueAt, reviewedAt, repetitions, ease, interval, firstMastered, evaluation }) => {
    const row = { type, cardId, dueAt, reviewedAt, repetitions, ease, interval };
    if (data.version >= 2 && firstMastered !== undefined) {
      row.firstMastered = firstMastered && { reviewedAt: firstMastered.reviewedAt, day: firstMastered.day };
    }
    if (data.version >= 3) {
      const { day, outcome, before } = evaluation;
      row.evaluation = { day, outcome };
      if (before !== undefined) {
        row.evaluation.before = before && { repetitions: before.repetitions, ease: before.ease, interval: before.interval };
      }
    }
    return row;
  });
  if (data.version < 3) progress = migrateProgress(progress, data.review_logs, data.version);
  return {
    version: backupVersion,
    settings: data.settings.map(({ type, newLimit, reviewLimit }) => ({ type, newLimit, reviewLimit })),
    progress,
    review_logs: data.review_logs.map(({ id, type, cardId, reviewedAt, day, rating, mode, kind }) =>
      ({ id, type, cardId, reviewedAt, day, rating, mode, ...(mode === 'scheduled' ? { kind } : {}) })),
  };
}

export function restoreData(db, data) {
  const backup = validateBackup(data);
  return transaction(db, stores, 'readwrite', tx => {
    for (const name of stores) {
      const store = tx.objectStore(name);
      store.clear();
      for (const row of backup[name]) store.add(row);
    }
  });
}

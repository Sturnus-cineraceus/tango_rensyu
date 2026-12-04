import { defaultLimits, getDailyUsage, limits, localDay, nextProgress, ratings, types } from './study.js';

const stores = ['progress', 'review_logs', 'settings'];
const version = 1;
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
    const request = indexedDB.open('tango-rensyu', version);
    request.onupgradeneeded = ({ oldVersion }) => {
      if (oldVersion < 1) {
        const db = request.result;
        db.createObjectStore('progress', { keyPath: ['type', 'cardId'] })
          .createIndex('dueAt', ['type', 'dueAt']);
        db.createObjectStore('review_logs', { keyPath: 'id', autoIncrement: true })
          .createIndex('day', ['type', 'day']);
        db.createObjectStore('settings', { keyPath: 'type' });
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
    const data = { version };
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
  return transaction(db, stores, 'readwrite', (tx, done, abort) => {
    const logs = tx.objectStore('review_logs');
    const log = { type, cardId, rating, mode, reviewedAt: now, day: localDay(now) };
    if (mode === 'free') {
      logs.add(log);
      return;
    }

    const progress = tx.objectStore('progress');
    const current = progress.get([type, cardId]);
    const settings = tx.objectStore('settings').get(type);
    const dailyLogs = logs.index('day').getAll([type, log.day]);
    dailyLogs.onsuccess = () => {
      const previous = current.result;
      const kind = previous ? 'review' : 'new';
      const effectiveLimits = settings.result ?? defaultLimits[type];
      const limit = effectiveLimits[kind === 'new' ? 'newLimit' : 'reviewLimit'];
      if (day !== log.day || previous?.dueAt > now || getDailyUsage(dailyLogs.result)[kind] >= limit) {
        abort(new Error('出題状況が変わりました。ホームに戻り、学習を開始し直してください。'));
        return;
      }
      progress.put(nextProgress(type, cardId, previous, rating, now));
      logs.add({ ...log, kind });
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
  if (data?.version !== version ||
      !valid('settings', row => types.includes(row.type) &&
        limits.every(limit => nonnegativeInteger(row[limit])), row => row.type) ||
      !valid('progress', row => hasCard(row) && timestamp(row.dueAt) &&
        row.dueAt > row.reviewedAt && nonnegativeInteger(row.repetitions) &&
        Number.isFinite(row.ease) && row.ease >= 1.3 && positiveInteger(row.interval),
        row => JSON.stringify([row.type, row.cardId])) ||
      !valid('review_logs', row => hasCard(row) && positiveInteger(row.id) &&
        ratings.includes(row.rating) && calendarDay(row.day) &&
        (row.mode === 'free' && row.kind === undefined ||
          row.mode === 'scheduled' && ['new', 'review'].includes(row.kind)), row => row.id)) {
    throw new Error('対応していない形式か、学習データに不整合があります。');
  }
  // Keep only fields defined by this version of the backup format.
  return {
    version,
    settings: data.settings.map(({ type, newLimit, reviewLimit }) => ({ type, newLimit, reviewLimit })),
    progress: data.progress.map(({ type, cardId, dueAt, reviewedAt, repetitions, ease, interval }) =>
      ({ type, cardId, dueAt, reviewedAt, repetitions, ease, interval })),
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

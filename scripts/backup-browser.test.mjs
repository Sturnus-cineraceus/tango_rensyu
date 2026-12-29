import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const chrome = [process.env.CHROME_BIN, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
  '/usr/bin/google-chrome'].find(path => path && existsSync(path));

async function until(check) {
  for (let i = 0; i < 300; i++) {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 35));
  }
  assert.fail('Timed out waiting for ' + check.toString());
}

function initializeBrowser() {
  window.loadToken = Math.random();
  window.clock = new Date(2026, 11, 11, 0, 1).getTime();
  Date.now = () => window.clock;
  Object.defineProperties(navigator, {
    canShare: { value: ({ files }) => files.length === 1 && files[0].type === 'image/png' },
    share: { value: async ({ text, files }) => {
      window.sharedAchievement = { text, name: files?.[0]?.name, type: files?.[0]?.type };
    } },
  });
  const schedule = window.setTimeout;
  window.setTimeout = (callback, delay, ...args) => {
    if (delay === 12000) window.toastTimeout = callback;
    return schedule(callback, delay, ...args);
  };
}

async function connectBrowser(profile) {
  const process = spawn(chrome, ['--headless', '--disable-gpu', '--no-sandbox', '--disable-background-networking',
    '--user-data-dir=' + profile, '--remote-debugging-port=0', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  try {
    const port = await until(async () => {
      try { return (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; }
      catch { return false; }
    });
    const [target] = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    let id = 0;
    const pending = new Map();
    socket.onmessage = event => {
      const message = JSON.parse(event.data);
      if (message.method === 'Page.javascriptDialogOpening') {
        void send('Page.handleJavaScriptDialog', { accept: true });
      }
      const complete = pending.get(message.id);
      if (complete) {
        pending.delete(message.id);
        complete(message);
      }
    };
    async function send(method, params = {}) {
      const requestId = ++id;
      const origin = new Error(method);
      const message = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(requestId);
          reject(new Error('Chromium did not respond to ' + method, { cause: origin }));
        }, 5000);
        pending.set(requestId, response => {
          clearTimeout(timer);
          resolve(response);
        });
        socket.send(JSON.stringify({ id: requestId, method, params }));
      });
      assert.equal(message.error, undefined, JSON.stringify(message.error));
      return message.result;
    }
    async function evaluate(fn, ...args) {
      const response = await send('Runtime.evaluate', {
        expression: '(' + fn + ')(...' + JSON.stringify(args) + ')',
        returnByValue: true,
        awaitPromise: true,
        userGesture: true,
      });
      assert.equal(response.exceptionDetails, undefined, response.exceptionDetails?.exception?.description);
      return response.result.value;
    }
    await send('Page.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + initializeBrowser + ')()' });
    await send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Tokyo' });
    async function close() {
      socket.close();
      await stop(process);
    }
    return { send, evaluate, close };
  } catch (error) {
    await stop(process);
    throw error;
  }
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, 'exit');
  child.kill();
  await exit;
}

function pageState() {
  return {
    loadToken: window.loadToken,
    page: document.querySelector('.page:not([hidden])')?.id,
    toast: document.getElementById('backup-reminder')?.hidden === false,
  };
}

async function metadata() {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('tango-rensyu');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('backup_metadata').objectStore('backup_metadata').get('state');
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

// 制限付きの Windows 環境では、Page.navigate の応答待ちやホーム画面の表示待ちで
// タイムアウトすることがある。同時に別のブラウザテストを実行すると再現する場合もある。
// 通常の環境で再実行するか、TMP/TEMP を書き込み可能な場所に設定してこのファイルを単独で実行する。
async function withBrowser(run) {
    const profile = await mkdtemp(join(tmpdir(), 'tango-backup-'));
    const server = spawn(process.execPath, ['scripts/serve.mjs', '0'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let browser;
    try {
      const [address] = await Promise.race([
        once(server.stdout, 'data'),
        once(server, 'exit').then(([code]) => assert.fail('Local test server exited with code ' + code)),
      ]);
      const url = address.toString().trim();
      browser = await connectBrowser(profile);
      await run(browser, url, profile);
    } finally {
      if (browser) await browser.close();
      await stop(server);
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
}

test('ブラウザでバックアップ通知、JSONのダウンロードと復元、学習実績の共有を確認する',
  { skip: !chrome, timeout: 60000 }, () => withBrowser(async (browser, url, profile) => {
      const state = () => browser.evaluate(pageState);
      const meta = () => browser.evaluate(metadata);
      const click = selector => browser.evaluate(selector => document.querySelector(selector).click(), selector);
      const go = async name => {
        await click('nav [data-page="' + name + '"]');
        await until(async () => (await state()).page === name);
      };
      const open = async () => {
        await browser.send('Page.navigate', { url });
        await until(async () => (await state())?.page === 'home');
      };
      const reload = async name => {
        const previous = (await state()).loadToken;
        await browser.send('Page.reload');
        await until(async () => {
          const current = await state();
          return current?.page === name && current.loadToken !== previous;
        });
      };
      const setLimits = async value => {
        await browser.evaluate(value => {
          const form = document.getElementById('limit-form');
          form.elements['word-newLimit'].value = value;
          form.requestSubmit();
        }, value);
        await until(() => browser.evaluate(() => document.getElementById('notice').textContent === '出題数を保存しました。'));
      };
      const setDay = day => browser.evaluate(day => { window.clock = new Date(2026, 11, day, 0, 1).getTime(); }, day);
      await open();
      assert.equal(await meta(), null);
      assert.equal((await state()).toast, false);
      await go('settings');
      await setLimits(20);
      assert.equal(await meta(), null, 'saving default values is not a data change');

      const sample = resolve('samples/learning-backup.json');
      const expected = await browser.evaluate(async data => {
        const { validateBackup } = await import('/src/storage.js');
        return validateBackup(data);
      }, JSON.parse(await readFile(sample, 'utf8')));
      expected.progress.sort((a, b) => (a.type + a.cardId).localeCompare(b.type + b.cardId));
      const restoreFile = async path => {
        const fileInput = await browser.send('Runtime.evaluate', { expression: 'document.getElementById("restore-file")' });
        await browser.send('DOM.setFileInputFiles', { files: [path], objectId: fileInput.result.objectId });
        await click('#restore-form button');
        await until(() => browser.evaluate(() => document.getElementById('notice').textContent === 'バックアップを復元しました。'));
      };
      // Simulate an existing database whose learning data predates reminder tracking.
      await browser.evaluate(async data => {
        const { openDatabase } = await import('/src/storage.js');
        const db = await openDatabase();
        try {
          await new Promise((resolve, reject) => {
            const stores = ['progress', 'review_logs', 'settings'];
            const tx = db.transaction(stores, 'readwrite');
            tx.oncomplete = resolve;
            tx.onabort = () => reject(tx.error);
            for (const name of stores) {
              for (const row of data[name]) tx.objectStore(name).add(row);
            }
          });
        } finally {
          db.close();
        }
      }, expected);
      assert.equal(await meta(), null);
      await reload('settings');
      assert.equal((await meta()).revision, 1);
      await browser.evaluate(() => {
        const get = IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get = function (...args) {
          if (this.name === 'backup_metadata' && this.transaction.mode === 'readwrite') {
            IDBObjectStore.prototype.get = get;
            Object.defineProperty(document, 'hidden', { configurable: true, value: true });
          }
          return get.apply(this, args);
        };
      });
      await go('home');
      assert.equal((await meta()).remindedOn, undefined, 'a tab hidden during the check leaves the reminder pending');
      assert.equal((await state()).toast, false);
      await browser.evaluate(() => {
        delete document.hidden;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await until(async () => (await state()).toast);
      assert.equal((await meta()).remindedOn, '2026-12-11', 'earlier learning data triggers the reminder');

      const viewports = [{ width: 320, height: 740, mobile: true }, { width: 1366, height: 768, mobile: false }];
      const resize = viewport => browser.send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1 });
      for (const viewport of viewports) {
        await resize(viewport);
        const fits = await browser.evaluate(() => {
          const toast = document.getElementById('backup-reminder');
          const rect = toast.getBoundingClientRect();
          const study = document.querySelector('[data-daily-study]').getBoundingClientRect();
          return rect.left >= 0 && rect.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth &&
            rect.bottom <= study.top && [...toast.querySelectorAll('button')].every(button => {
              const bounds = button.getBoundingClientRect();
              return bounds.left >= rect.left && bounds.right <= rect.right && bounds.height >= 44;
            });
        });
        assert.ok(fits, 'Toast and study controls fit at ' + viewport.width + 'px');
      }
      await click('#backup-reminder-go');
      await until(() => browser.evaluate(() => document.activeElement?.id === 'backup-heading'));
      for (const viewport of viewports) {
        await resize(viewport);
        assert.ok(await browser.evaluate(() => {
          const panel = document.getElementById('backup-heading').parentElement.getBoundingClientRect();
          return document.documentElement.scrollWidth <= innerWidth &&
            ['export', 'restore-file'].every(id => {
              const rect = document.getElementById(id).getBoundingClientRect();
              return rect.left >= panel.left && rect.right <= panel.right && rect.height >= 44;
            });
        }), 'Backup controls fit at ' + viewport.width + 'px');
      }
      await go('home');
      assert.equal((await meta()).remindedOn, '2026-12-11');
      assert.equal((await state()).toast, false);

      await reload('home');
      assert.equal((await meta()).remindedOn, '2026-12-11');
      assert.equal((await state()).toast, false, 'same day after reload');

      await setDay(12);
      await go('settings');
      await go('home');
      await until(async () => (await state()).toast);
      assert.equal((await meta()).remindedOn, '2026-12-12');
      assert.equal((await meta()).revision, 1, 'the next day repeats while the same data is unbacked');
      await browser.evaluate(() => { window.previousToastTimeout = window.toastTimeout; });
      await click('#backup-reminder-close');
      assert.equal((await state()).toast, false);

      await go('settings');
      await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: profile });
      await click('#export');
      await until(async () => (await meta()).backupRevision === 1);
      const downloadPath = join(profile, 'tango-backup-2026-12-12.json');
      const downloaded = await until(async () => {
        try { return JSON.parse(await readFile(downloadPath, 'utf8')); }
        catch { return false; }
      });
      assert.deepEqual(downloaded, expected, 'existing records survive reminder initialization and export');
      assert.ok((await meta()).backupOperatedAt);

      await setDay(13);
      await go('home');
      assert.equal((await meta()).remindedOn, '2026-12-12');
      assert.equal((await state()).toast, false, 'a backup covers unchanged data across days');

      await go('settings');
      await setLimits(24);
      await go('home');
      await until(async () => (await state()).toast);
      assert.equal(await browser.evaluate(() => typeof window.toastTimeout), 'function');
      await browser.evaluate(() => window.previousToastTimeout());
      assert.equal((await state()).toast, true, 'a callback from an older reminder does not dismiss the current toast');
      await browser.evaluate(() => window.toastTimeout());
      assert.equal((await state()).toast, false, 'scheduled callback dismisses toast');
      assert.equal((await meta()).remindedOn, '2026-12-13', 'settings changed after the backup');

      await go('settings');
      await click('#export');
      await until(async () => (await meta()).backupRevision === 2);
      await restoreFile(downloadPath);
      assert.equal((await meta()).revision, 3, 'the downloaded JSON restores the earlier settings');
      assert.equal(await browser.evaluate(() => document.getElementById('limit-form').elements['word-newLimit'].valueAsNumber), 20);
      await restoreFile(sample);
      assert.equal((await meta()).revision, 3, 'restoring identical data from the old format leaves the revision alone');
      await go('home');
      assert.equal((await meta()).remindedOn, '2026-12-13');
      assert.equal((await state()).toast, false, 'a new revision does not trigger a second reminder that day');

      await setDay(14);
      await go('settings');
      await go('home');
      await until(async () => (await state()).toast);
      assert.equal((await meta()).remindedOn, '2026-12-14');

      await go('achievements');
      const post = await until(() => browser.evaluate(() => {
        const panel = document.getElementById('achievement-share');
        const download = panel.querySelector('[download]');
        if (download.hidden) return;
        return { text: panel.querySelector('textarea').value, filename: download.download,
          xPost: new URL(panel.querySelector('[data-x-share]').href).searchParams.get('text') };
      }));
      assert.match(post.text, /習得単語数/);
      assert.equal(post.xPost, post.text);
      assert.equal(post.filename, 'tango-achievements-2026-12-14.png');
      await click('#achievement-share [data-share]');
      assert.deepEqual(await browser.evaluate(() => window.sharedAchievement),
        { text: post.text, name: post.filename, type: 'image/png' });
  }));

test('IndexedDB 1〜4の直接更新、バックアップの往復と再復元を検証する',
  { skip: !chrome, timeout: 60000 }, () => withBrowser(async (browser, url) => {
    await browser.send('Page.navigate', { url: new URL('app.html', url).href });
    await until(() => browser.evaluate(() => location.pathname === '/app.html'));
    const fixture = JSON.parse(await readFile('samples/learning-backup.json', 'utf8'));
    for (const version of [1, 2, 3, 4]) {
      const result = await browser.evaluate(async (fixture, version) => {
        const { openDatabase, readBackupSnapshot, restoreData, validateBackup } = await import('/src/storage.js');
        const { localDay } = await import('/src/study.js');
        const name = 'tango-rensyu';
        const finish = request => new Promise((resolve, reject) => {
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const old = { ...fixture, version };
        if (version === 1) {
          old.progress = fixture.progress.map(({ firstMastered, ...row }) => row);
        } else if (version >= 3) {
          // A partial log history from a device already updated to v3/v4.
          old.progress = fixture.progress.map(row => ({
            ...row, evaluation: {
              day: localDay(row.reviewedAt), outcome: row.repetitions === 0 ? 'again' : 'advance',
            },
          }));
        }
        await finish(indexedDB.deleteDatabase(name));
        const seed = indexedDB.open(name, version);
        seed.onupgradeneeded = () => {
          const db = seed.result;
          const stores = {
            progress: db.createObjectStore('progress', { keyPath: ['type', 'cardId'] }),
            review_logs: db.createObjectStore('review_logs', { keyPath: 'id', autoIncrement: true }),
            settings: db.createObjectStore('settings', { keyPath: 'type' }),
          };
          stores.progress.createIndex('dueAt', ['type', 'dueAt']);
          stores.review_logs.createIndex('day', ['type', 'day']);
          for (const [key, store] of Object.entries(stores)) {
            for (const row of old[key]) store.put(row);
          }
          if (version >= 4) {
            db.createObjectStore('backup_metadata')
              .put({ revision: 7, backupRevision: 7, remindedOn: '2026-12-10' }, 'state');
          }
        };
        (await finish(seed)).close();
        let rolledBack = null;
        if (version === 4) {
          const put = IDBObjectStore.prototype.put;
          let progressWrites = 0;
          IDBObjectStore.prototype.put = function (value, ...args) {
            if (this.name === 'progress' && ++progressWrites === 2) return this.add(value);
            return put.call(this, value, ...args);
          };
          let error;
          try { (await openDatabase()).close(); }
          catch (failure) { error = failure.name; }
          finally { IDBObjectStore.prototype.put = put; }
          const unchanged = await finish(indexedDB.open(name));
          const snapshot = await readBackupSnapshot(unchanged);
          rolledBack = {
            error, version: unchanged.version, revision: snapshot.revision,
            oldRows: snapshot.data.progress.filter(row => row.memory === undefined).length,
          };
          unchanged.close();
        }
        const db = await openDatabase();
        const first = await readBackupSnapshot(db);
        const expected = validateBackup(old);
        expected.progress.sort((a, b) => a.type.localeCompare(b.type) || a.cardId.localeCompare(b.cardId));
        expected.settings.sort((a, b) => a.type.localeCompare(b.type));
        expected.review_logs.sort((a, b) => a.id - b.id);
        await restoreData(db, old);
        await restoreData(db, JSON.parse(JSON.stringify(first.data)));
        let rejected = 0;
        for (const invalid of [
          { ...first.data, version: 6 },
          { ...first.data, progress: first.data.progress.map(row => ({
            ...row, memory: { ...row.memory, stability: Infinity },
          })) },
        ]) {
          try { await restoreData(db, invalid); }
          catch { rejected++; }
        }
        // New-format restore into an empty database preserves all progress fields.
        db.close();
        const reopened = await openDatabase();
        const same = await readBackupSnapshot(reopened);
        reopened.close();
        await finish(indexedDB.deleteDatabase(name));
        const fresh = await openDatabase();
        await restoreData(fresh, first.data);
        const roundTrip = await readBackupSnapshot(fresh);
        fresh.close();
        return { first, expected, same, roundTrip, rejected, rolledBack };
      }, fixture, version);
      assert.deepEqual(result.first.data, result.expected, `DB v${version} and backup migration agree`);
      assert.equal(result.first.revision, version === 4 ? 8 : 1);
      assert.deepEqual(result.same, result.first);
      assert.deepEqual(result.roundTrip.data, result.first.data);
      assert.equal(result.rejected, 2);
      if (version === 4) {
        assert.deepEqual(result.rolledBack, { error: 'AbortError', version: 4, revision: 7, oldRows: fixture.progress.length });
      }
    }
  }));

test('別タブの回答を直列化し、出題上限と同日の不正解による置き換えを維持する',
  { skip: !chrome, timeout: 60000 }, () => withBrowser(async (browser, url) => {
    await browser.send('Page.navigate', { url: new URL('app.html', url).href });
    await until(() => browser.evaluate(() => location.pathname === '/app.html'));
    const result = await browser.evaluate(async () => {
      const other = window.open('about:blank', '_blank');
      const storage = await import('/src/storage.js');
      const otherStorage = await other.eval('import(new URL("/src/storage.js", opener.location.href).href)');
      const [db, otherDb] = await Promise.all([storage.openDatabase(), otherStorage.openDatabase()]);
      try {
        await storage.saveSettings(db, [{ type: 'word', newLimit: 1, reviewLimit: 100 }]);
        const review = { type: 'word', cardId: 'card-a', day: '2026-12-11', rating: 'easy', mode: 'scheduled' };
        const time = Date.parse('2026-12-11T12:00:00+09:00');
        const results = await Promise.allSettled([
          storage.saveReview(db, review, time),
          otherStorage.saveReview(otherDb, { ...review, cardId: 'card-b' }, time),
        ]);
        const initial = await storage.readBackupSnapshot(db);
        const today = { ...review, cardId: initial.data.progress[0].cardId, mode: 'today' };
        await Promise.all([
          storage.saveReview(db, today, time + 1),
          otherStorage.saveReview(otherDb, { ...today, rating: 'again' }, time + 2),
        ]);
        const final = await storage.readBackupSnapshot(db);
        const { evaluateReview } = await import('/src/achievements.js');
        const expected = evaluateReview(undefined, { ...today, rating: 'again', reviewedAt: time + 2 });
        return { statuses: results.map(result => result.status).sort(), final, expected };
      } finally {
        db.close();
        otherDb.close();
        other.close();
      }
    });
    assert.deepEqual(result.statuses, ['fulfilled', 'rejected']);
    assert.deepEqual(result.final.data.progress, [result.expected]);
    assert.equal(result.final.data.review_logs.length, 3);
    assert.equal(result.final.revision, 4);
  }));

test('日付をまたいだ評価は保存せず、ホームから新しい日の学習を開始できる',
  { skip: !chrome, timeout: 60000 }, async () => {
    for (const mode of ['scheduled', 'today']) await withBrowser(async (browser, url) => {
      const ev = (fn, ...args) => browser.evaluate(fn, ...args);
      const click = selector => ev(selector => document.querySelector(selector).click(), selector);
      const page = () => ev(() => document.querySelector('.page:not([hidden])')?.id);
      const data = () => ev(async () => {
        const { openDatabase, readData } = await import('/src/storage.js');
        const db = await openDatabase();
        try { return await readData(db); } finally { db.close(); }
      });
      await browser.send('Page.navigate', { url });
      await until(async () => await page() === 'home');
      await ev(() => { window.clock = new Date(2026, 11, 11, 23, 59).getTime(); });
      if (mode === 'today') {
        await ev(async () => {
          const { openDatabase, saveSettings } = await import('/src/storage.js');
          const db = await openDatabase();
          try { await saveSettings(db, [{ type: 'word', newLimit: 1, reviewLimit: 0 }]); } finally { db.close(); }
        });
      }
      await click('.mode[data-type="word"] [data-daily-study]');
      await until(async () => await page() === 'study');
      await click('#reveal');
      await click('#ratings button:nth-child(3)');
      if (mode === 'today') {
        await until(async () => await page() === 'finished');
        await click('#finished-today-review');
        await until(async () => await page() === 'study');
      } else {
        await until(() => ev(() => document.querySelector('#counter').textContent.startsWith('問題 2')));
      }
      await click('#reveal');
      const saved = await data();
      assert.equal(saved.review_logs.length, 1);
      await ev(() => { window.clock = new Date(2026, 11, 12, 0, 0).getTime(); });
      await click('#ratings button:nth-child(3)');
      await until(() => ev(() => !document.querySelector('#study-day-changed').hidden));
      assert.equal(await ev(() => document.querySelector('#study-question').hidden), true);
      await click('#ratings button:nth-child(3)');
      assert.deepEqual(await data(), saved);
      await click('#study-day-changed [data-page="home"]');
      await until(async () => await page() === 'home');
      await click('.mode[data-type="word"] [data-daily-study]');
      await until(async () => await page() === 'study');
      await click('#reveal');
      await click('#ratings button:nth-child(3)');
      await until(async () => (await data()).review_logs.length === 2);
      assert.deepEqual((await data()).review_logs.map(row => row.day), ['2026-12-11', '2026-12-12']);
    });
  });

test('日付変更以外の拒否と任意学習の日付またぎを区別する',
  { skip: !chrome, timeout: 60000 }, () => withBrowser(async (browser, url) => {
    await browser.send('Page.navigate', { url });
    await until(() => browser.evaluate(() => document.querySelector('.page:not([hidden])')?.id === 'home'));
    const result = await browser.evaluate(async () => {
      const { openDatabase, readData, saveReview, saveSettings, StudyDayChangedError } = await import('/src/storage.js');
      const db = await openDatabase();
      const old = new Date(2026, 11, 11, 23, 59).getTime();
      const now = new Date(2026, 11, 12, 0, 0).getTime();
      try {
        await saveReview(db, { type: 'word', cardId: 'fictional-free', rating: 'good', mode: 'free', day: '2026-12-11' }, now);
        await saveSettings(db, [{ type: 'word', newLimit: 0, reviewLimit: 0 }]);
        const before = await readData(db);
        let other;
        try {
          await saveReview(db, { type: 'word', cardId: 'fictional-new', rating: 'good', mode: 'scheduled', day: '2026-12-12' }, now);
        } catch (error) { other = { dayChanged: error instanceof StudyDayChangedError, message: error.message }; }
        return { before, after: await readData(db), other, old };
      } finally { db.close(); }
    });
    assert.equal(result.before.review_logs[0].day, '2026-12-12');
    assert.equal(result.before.review_logs[0].mode, 'free');
    assert.deepEqual(result.after, result.before);
    assert.deepEqual(result.other, { dayChanged: false, message: '出題状況が変わりました。ホームに戻り、学習を開始し直してください。' });
  }));

test('文法練習でマウスとタッチの配置・採点、今日の復習、再読み込みと復元を確認する',
  { skip: !chrome, timeout: 60000 }, () => withBrowser(async ({ send, evaluate }, url) => {
    const page = name => until(() => evaluate(name => document.querySelector('.page:not([hidden])')?.id === name, name));
    const click = selector => evaluate(s => document.querySelector(s).click(), selector);
    const point = selector => evaluate(s => {
      const { x, y, width, height } = document.querySelector(s).getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    }, selector);
    const slot = index => '[data-slot="' + index + '"]';
    const option = word => evaluate(word => {
      const list = [...document.querySelectorAll('#grammar-options button')];
      return '#grammar-options button:nth-child(' + (list.findIndex(b => b.textContent === word) + 1) + ')';
    }, word);
    const touch = (type, p) => send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] });
    const drag = async (source, target, mobile) => {
      const from = await point(source);
      const to = await point(target);
      if (mobile) {
        await touch('touchStart', from);
        await touch('touchMove', to);
        await touch('touchEnd');
      } else {
        const mouse = (type, p) => send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
        await mouse('mousePressed', from);
        await mouse('mouseMoved', to);
        await mouse('mouseReleased', to);
      }
    };
    await send('Page.navigate', { url });
    await page('home');
    await evaluate(async () => {
      const storage = await import('/src/storage.js');
      const db = await storage.openDatabase();
      try {
        await storage.saveSettings(db, [{ type: 'grammar', newLimit: 1, reviewLimit: 1 }]);
        // 新規問題が教材の先頭に追加されても同じ並べ替え問題から始める。
        const { loadMaterials } = await import('/src/materials.js');
        const { grammar } = await loadMaterials();
        for (const card of grammar) {
          if (card.id === 's000002') break;
          await storage.saveReview(db, { type: 'grammar', cardId: card.id, rating: 'easy', mode: 'free' });
        }
        await storage.saveReview(db, { type: 'sentence', cardId: 's000002', rating: 'easy', mode: 'free' });
      } finally { db.close(); }
    });
    await click('.mode[data-type="grammar"] [data-daily-study]');
    await page('study');
    assert.ok(await evaluate(() => document.querySelector('#reveal').disabled && document.querySelector('#read-question').hidden));
    await drag(await option('ice'), slot(0), false);
    await drag(slot(0), slot(1), false);
    assert.equal(await evaluate(() => document.querySelector('[data-slot="1"]').textContent), 'ice');
    await click(slot(1));
    await click(await option('melted'));
    await click(slot(0));
    await click(await option('ice'));
    await click(slot(1));
    await click(await option('the'));
    await click(slot(2));
    assert.equal(await evaluate(() => document.querySelectorAll('[data-correct]').length), 0);
    await click('#reveal');
    assert.deepEqual(await evaluate(() => [...document.querySelectorAll('[data-correct]')].map(b => b.dataset.correct)),
      ['false', 'true', 'false']);
    assert.equal(await evaluate(() => document.querySelector('#ratings button:not([hidden])').textContent), '不正解');
    await click('#ratings button:not([hidden])');
    await page('finished');
    await until(() => evaluate(() => !document.querySelector('#finished-today-review').hidden));
    await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await click('#finished-today-review');
    await page('study');
    assert.ok(await evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await drag(await option('the'), slot(0), true);
    for (const selector of [await option('ice'), slot(1), await option('melted'), slot(2)]) {
      await touch('touchStart', await point(selector));
      await touch('touchEnd');
    }
    assert.ok(await evaluate(() => !document.querySelector('#reveal').disabled));
    await click('#reveal');
    assert.equal(await evaluate(() => document.querySelector('#answer-title').textContent), '正解');
    await click('#ratings button:nth-child(3)');
    await page('finished');
    const token = (await evaluate(pageState)).loadToken;
    await send('Page.reload');
    await until(async () => (await evaluate(pageState))?.loadToken !== token);
    await page('home');
    const [snapshot, restored] = await evaluate(async () => {
      const storage = await import('/src/storage.js');
      const db = await storage.openDatabase();
      try {
        const { data } = await storage.readBackupSnapshot(db);
        await storage.restoreData(db, { version: 5, progress: [], settings: [], review_logs: [] });
        await storage.restoreData(db, JSON.parse(JSON.stringify(data)));
        return [data, await storage.readData(db)];
      } finally { db.close(); }
    });
    assert.deepEqual(restored, snapshot);
    const matching = row => row.cardId === 's000002';
    assert.deepEqual(snapshot.review_logs.filter(matching).map(r => [r.type, r.mode, r.rating]),
      [['sentence', 'free', 'easy'], ['grammar', 'scheduled', 'again'], ['grammar', 'today', 'good']]);
    const progress = snapshot.progress.filter(matching);
    assert.equal(progress.length, 2);
    assert.equal(progress.find(r => r.type === 'grammar').evaluation.outcome, 'again');
    assert.equal(progress.find(r => r.type === 'sentence').evaluation.outcome, 'advance');
    const count = snapshot.review_logs.filter(r => r.type === 'grammar').length;
    assert.equal(await evaluate(() => document.querySelector('#home-answer-totals [data-type="grammar"] strong').textContent),
      count.toLocaleString('ja-JP'));
  }));

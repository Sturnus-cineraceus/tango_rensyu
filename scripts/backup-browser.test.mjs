import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { validateBackup } from '../src/storage.js';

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
test('ブラウザでバックアップ通知、JSONのダウンロードと復元、学習実績の共有を確認する',
  { skip: !chrome, timeout: 60000 }, async () => {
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
      const expected = validateBackup(JSON.parse(await readFile(sample, 'utf8')));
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
    } finally {
      if (browser) await browser.close();
      await stop(server);
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

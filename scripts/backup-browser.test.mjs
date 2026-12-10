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
  window.clock = new Date(2026, 11, 10, 23, 50).getTime();
  Date.now = () => window.clock;
  window.shareMode = 'unsupported';
  window.shareCalls = [];
  Object.defineProperties(navigator, {
    canShare: { value: ({ files }) => window.shareMode !== 'unsupported' &&
      files.length === 1 && files[0] instanceof File &&
      files[0].name.endsWith('.json') && files[0].type === 'application/json' },
    share: { value: async ({ files }) => {
      if (!navigator.userActivation.isActive) throw new DOMException('', 'NotAllowedError');
      window.shareCalls.push({ name: files[0].name, data: JSON.parse(await files[0].text()) });
      if (window.shareMode === 'cancel') throw new DOMException('', 'AbortError');
      if (window.shareMode === 'delay') await new Promise(resolve => { window.finishShare = resolve; });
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
    share: document.getElementById('share-backup')?.hidden === false,
    error: document.querySelector('#notice.error')?.textContent,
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

test('ブラウザでバックアップの共有・ダウンロード・旧形式の復元と通知を確認する',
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
      const loadHome = async () => {
        // Home is painted before the notification claim finishes.
        await until(async () => (await state()).page === 'home');
        await browser.evaluate(async () => {
          const { openDatabase } = await import('/src/storage.js');
          const db = await openDatabase();
          // Queue behind the claim, then let its completion handler render.
          await new Promise(resolve => {
            db.transaction('backup_metadata', 'readwrite').oncomplete = resolve;
          });
          db.close();
        });
      };

      await open();
      await loadHome();
      assert.equal(await browser.evaluate(() => window.shareMode), 'unsupported');
      assert.equal((await state()).toast, false);
      await go('settings');
      assert.equal((await state()).share, false, 'canShare rejected files even with share present');
      await setLimits(20);
      assert.equal(await meta(), null, 'saving default values is not a data change');

      const sample = resolve('samples/learning-backup.json');
      const expected = validateBackup(JSON.parse(await readFile(sample, 'utf8')));
      expected.progress.sort((a, b) => (a.type + a.cardId).localeCompare(b.type + b.cardId));
      const restoreSample = async () => {
        const fileInput = await browser.send('Runtime.evaluate', { expression: 'document.getElementById("restore-file")' });
        await browser.send('DOM.setFileInputFiles', { files: [sample], objectId: fileInput.result.objectId });
        await click('#restore-form button');
        await until(() => browser.evaluate(() => document.getElementById('notice').textContent === 'バックアップを復元しました。'));
      };
      await restoreSample();
      await restoreSample();
      assert.equal((await meta()).revision, 1, 'restoring identical data leaves the revision alone');

      // Reload once with file sharing enabled before entering the app.
      await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: "window.shareMode = 'cancel'" });
      await reload('settings');
      assert.equal((await state()).share, true);
      await click('#share-backup');
      await until(() => browser.evaluate(() => window.shareCalls?.length === 1));
      assert.equal((await state()).error, undefined);
      await go('home');
      await until(async () => (await state()).toast);
      assert.deepEqual(await browser.evaluate(() => window.shareCalls), [
        { name: 'tango-backup-2026-12-10.json', data: expected },
      ]);
      assert.equal((await meta()).backupRevision, 0, 'cancel does not record a backup operation');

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
            ['export', 'share-backup', 'restore-file'].every(id => {
              const rect = document.getElementById(id).getBoundingClientRect();
              return rect.left >= panel.left && rect.right <= panel.right && rect.height >= 44;
            });
        }), 'Backup controls fit at ' + viewport.width + 'px');
      }
      await go('home');
      await loadHome();
      assert.equal((await state()).toast, false);

      await reload('home');
      await loadHome();
      assert.equal((await state()).toast, false, 'same day after reload');

      await browser.close();
      browser = undefined;
      await rm(join(profile, 'DevToolsActivePort'), { force: true });
      browser = await connectBrowser(profile);
      await open();
      await loadHome();
      assert.equal((await state()).toast, false, 'same day after browser restart');
      assert.equal((await meta()).remindedOn, '2026-12-10');

      await setDay(11);
      await go('settings');
      await go('home');
      await loadHome();
      assert.equal((await state()).toast, false, 'yesterday’s changes on their own do not trigger a toast');
      await go('settings');
      await setLimits(22);
      await go('home');
      await until(async () => (await state()).toast);
      assert.equal((await meta()).remindedOn, '2026-12-11');
      assert.equal((await meta()).revision, 2, 'a reminder does not update the data revision');
      await click('#backup-reminder-close');
      assert.equal((await state()).toast, false);

      await setDay(12);
      await go('settings');
      await setLimits(23);
      await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: profile });
      await click('#export');
      await until(async () => (await meta()).backupRevision === 3);
      const downloaded = await until(async () => {
        try { return JSON.parse(await readFile(join(profile, 'tango-backup-2026-12-12.json'), 'utf8')); }
        catch { return false; }
      });
      assert.deepEqual(downloaded, { ...expected, settings: [{ type: 'word', newLimit: 23, reviewLimit: 100 }] });
      await go('home');
      await loadHome();
      assert.equal((await state()).toast, false, 'download dispatch covers that revision without creating a change');
      assert.equal((await meta()).remindedOn, '2026-12-11');
      assert.ok((await meta()).backupOperatedAt);

      await setDay(13);
      await go('settings');
      await setLimits(24);
      await go('home');
      await until(async () => (await state()).toast);
      assert.equal(await browser.evaluate(() => typeof window.toastTimeout), 'function');
      await browser.evaluate(() => window.toastTimeout());
      assert.equal((await state()).toast, false, 'scheduled callback dismisses toast');
      assert.equal((await meta()).revision, 4);

      await go('settings');
      await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: "window.shareMode = 'delay'" });
      await reload('settings');
      assert.equal((await state()).share, true);
      await setDay(14);
      await setLimits(25);
      await click('#share-backup');
      await until(() => browser.evaluate(() => typeof window.finishShare === 'function'));
      await browser.evaluate(async () => {
        const { openDatabase, saveReview } = await import('/src/storage.js');
        const db = await openDatabase();
        try {
          await saveReview(db, { type: 'word', cardId: 'w000011', rating: 'good', mode: 'free' });
        } finally {
          db.close();
        }
        window.finishShare();
      });
      await until(async () => (await meta()).backupRevision === 5);
      assert.equal((await meta()).revision, 6, 'an answer saved during sharing has its own revision');
      await go('home');
      await until(async () => (await state()).toast);
    } finally {
      if (browser) await browser.close();
      await stop(server);
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

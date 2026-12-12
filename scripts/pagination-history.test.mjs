import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import test from 'node:test';

const browser = [process.env.CHROME_BIN, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
  '/usr/bin/google-chrome'].find(path => path && existsSync(path));

const harness = `<!doctype html><iframe src="/index.html"></iframe><pre id="result">running</pre><script>
(async () => {
  const frame = document.querySelector('iframe');
  const wait = async condition => {
    for (let i = 0; i < 500; i++) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw Error('Timed out: ' + condition.toString() + ' notice: ' + frame.contentDocument?.getElementById('notice')?.textContent);
  };
  const check = (condition, message) => { if (!condition) throw Error(message); };
  try {
    await wait(() => frame.contentDocument?.getElementById('home')?.hidden === false);
    const win = frame.contentWindow;
    const doc = frame.contentDocument;
    const click = selector => doc.querySelector(selector).click();
    const visible = id => !doc.getElementById(id).hidden;
    const go = async id => {
      click('[data-page="' + id + '"]');
      try { await wait(() => visible(id)); } catch (error) { throw Error(id + ': ' + error.message); }
    };
    await go('settings');
    for (const id of ['word-index', 'sentence-index']) {
      await go(id);
      const section = doc.getElementById(id);
      const status = () => section.querySelector('[data-page-status]').textContent;
      const content = () => section.querySelector('[data-material-entries]').textContent;
      const step = name => section.querySelector('[data-step="' + name + '"]').click();
      const initialLength = win.history.length;
      const pages = [{ status: status(), content: content() }];
      for (const name of ['next', 'last', 'previous', 'first']) {
        const previous = status();
        step(name);
        check(status() !== previous, id + ': ' + name + ' did not move');
        pages.push({ status: status(), content: content() });
      }
      check(win.history.length === initialLength + 4, id + ': navigation was not recorded');
      for (let i = 3; i >= 0; i--) {
        win.history.back();
        await wait(() => status() === pages[i].status);
        check(content() === pages[i].content, id + ': back content mismatch');
        check(win.history.length === initialLength + 4, id + ': restoration added history');
      }
      win.history.back();
      await wait(() => visible('settings'));
      for (let i = 0; i < pages.length; i++) {
        win.history.forward();
        await wait(() => visible(id) && status() === pages[i].status);
        check(content() === pages[i].content, id + ': forward content mismatch');
        check(win.history.length === initialLength + 4, id + ': restoration added history');
      }
      await go('settings');
    }
    await go('home');
    win.history.back();
    await wait(() => visible('settings'));
    win.history.forward();
    await wait(() => visible('home'));
    document.getElementById('result').textContent = 'PASS';
  } catch (error) { document.getElementById('result').textContent = 'FAIL: ' + error.message; }
})();
</script>`;

// 制限付きの Windows 環境では、一時プロファイル内の IndexedDB を開けず、
// 「Internal error opening backing store for indexedDB.open.」でホーム画面の表示待ちが失敗することがある。
// 通常の環境で再実行するか、TMP/TEMP を書き込み可能な場所に設定して再確認する。
test('一覧のページ送りとSPA画面遷移はブラウザ履歴で復元される', { skip: !browser, timeout: 60000 }, async () => {
  const root = resolve('.');
  const server = createServer(async (request, response) => {
    if (request.url === '/test') return response.end(harness);
    const path = resolve(root, '.' + decodeURIComponent(new URL(request.url, 'http://localhost').pathname));
    if (!path.startsWith(root + sep)) { response.writeHead(403).end(); return; }
    try {
      const type = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css' }[extname(path)];
      const data = await readFile(path);
      response.writeHead(200, { 'Content-Type': type ?? 'application/octet-stream' }).end(data);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const profile = await mkdtemp(join(tmpdir(), 'tango-history-'));
  let child;
  try {
    child = spawn(browser, ['--headless', '--disable-gpu', '--no-sandbox', '--disable-background-networking',
      '--user-data-dir=' + profile, '--remote-debugging-port=0', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
    let port;
    for (let i = 0; i < 200 && !port; i++) {
      try { port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; }
      catch { await new Promise(resolve => setTimeout(resolve, 50)); }
    }
    assert.ok(port, 'Browser debugging port was not available');
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?http://127.0.0.1:${server.address().port}/test`, { method: 'PUT' })).json();
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    let id = 0;
    const evaluate = expression => new Promise(resolve => {
      const requestId = ++id;
      const listener = event => {
        const message = JSON.parse(event.data);
        if (message.id === requestId) { socket.removeEventListener('message', listener); resolve(message.result?.result?.value); }
      };
      socket.addEventListener('message', listener);
      socket.send(JSON.stringify({ id: requestId, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    });
    let result;
    for (let i = 0; i < 400; i++) {
      result = await evaluate("document.getElementById('result')?.textContent");
      if (result && result !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    socket.close();
    assert.equal(result, 'PASS');
  } finally {
    if (child && child.exitCode === null) {
      child.kill();
      await new Promise(resolve => child.once('exit', resolve));
    }
    server.closeAllConnections();
    server.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

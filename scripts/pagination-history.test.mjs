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

const exampleWords = [
  ['noun', 'record', 'NOUN', '記録'],
  ['verb', 'record', 'VERB', '記録する'],
  ['adjective', 'quiet', 'ADJ', '静かな'],
].map(([id, word, pos, meaning]) => ({ id, word, pos, meaning, priority: true, duplicate: word === 'record', score: 1 }));

const exampleSentences = [
  ['noun', 'The record was accurate.', 'その記録は正確だった。'],
  ['noun', 'We kept a record of the changes.', '変更の記録を残した。'],
  ['verb', 'Please record the sound in a quiet room.', '静かな部屋で音を録音してください。'],
].map(([wordId, sentence, translation], index) => ({
  id: 'example-' + index, level: 'university_entrance', word_ids: [wordId], sentence, translation,
  structure: [{ role: ['S', 'O', 'V'][index], label: wordId === 'noun' ? '名詞' : '動詞',
    start: sentence.indexOf('record'), end: sentence.indexOf('record') + 6 }],
  grammar: [{ point: 'record', description: '文中での使い方を確認する。' }],
  grammar_tags: ['verb_pattern'],
  explanation: 'record の用法を確認する。',
}));

async function verifyWordExamples(sentences) {
  const result = document.getElementById('result');
  const frame = document.querySelector('iframe');
  const wait = async condition => {
    for (let i = 0; i < 250; i++) {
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
    const $ = id => doc.getElementById(id);
    const click = selector => doc.querySelector(selector).click();
    const visible = id => $(id).getClientRects().length > 0;
    const { openDatabase, readBackupSnapshot } = await import('/src/storage.js');
    const db = await openDatabase();
    const snapshot = () => readBackupSnapshot(db);
    const open = () => click('#open-example');
    const close = async () => {
      click('#close-example');
      await wait(() => visible('study-question'));
      check(doc.activeElement === $('open-example'), 'focus returns to the example button');
    };
    const rate = async next => {
      click('#ratings button:nth-child(3)');
      await wait(() => next ? $('counter').textContent === next : visible('finished'));
    };
    const state = () => JSON.stringify([
      $('study-title').textContent, $('counter').textContent, $('progress').value, $('progress').max,
      $('question').textContent, visible('answer'), visible('reveal'),
    ]);
    const unchanged = async before =>
      check(JSON.stringify(await snapshot()) === JSON.stringify(before), 'example viewing changed persistent learning data');
    const read = text => {
      click('#read-question');
      check(spoken?.text === text && spoken.lang === 'en-US' && spoken.rate === 1, 'question pronunciation');
      check($('read-question').hasAttribute('data-reading'), 'reading state');
    };
    const readExample = () => {
      click('#read-example');
      check(spoken?.text === $('example-sentence').textContent && spoken.lang === 'en-US' && spoken.rate === 1, 'example pronunciation');
      check($('read-example').hasAttribute('data-reading') && $('read-example').getAttribute('aria-label') === '例文の読み上げを停止する', 'example reading state');
      return spoken;
    };
    let spoken;
    let cancelled = 0;
    win.speechSynthesis.speak = utterance => { spoken = utterance; };
    win.speechSynthesis.cancel = () => { cancelled++; };

    try {
      const initial = await snapshot();
      win.Math.random = () => 0.99;
      click('.mode[data-type="word"] [data-daily-study]');
      await wait(() => visible('study-question'));
      check($('study-title').textContent.includes('通常学習'), 'scheduled mode');
      check($('question').textContent === 'record' && visible('open-example'), 'noun has examples');
      const question = state();
      let selections = 0;
      win.Math.random = () => selections++ === 0 ? 0.99 : 0;
      read('record');
      open();
      check(cancelled === 1 && !$('read-question').hasAttribute('data-reading'), 'leaving the question stops reading');
      check($('example-sentence').textContent === sentences[1].sentence, 'choose among noun examples by word ID');
      check(visible('example-sentence') && !visible('example-details') && !visible('study-question') &&
        !visible('ratings') && $('example-analysis').childElementCount === 0 && !$('example-translation').textContent,
      'before revealing, only the English sentence is shown');
      check(doc.documentElement.scrollWidth <= win.innerWidth &&
        $('close-example').getBoundingClientRect().height >= 44, 'example fits a 320px viewport');
      check(visible('read-example') && $('read-example').getBoundingClientRect().width >= 44 &&
        $('example-sentence').getBoundingClientRect().right <= $('read-example').getBoundingClientRect().left, 'example button fits beside sentence');
      const first = readExample();
      click('#read-example');
      check(!$('read-example').hasAttribute('data-reading'), 'toggle stops example');
      const second = readExample();
      first.onend();
      check($('read-example').hasAttribute('data-reading'), 'stale end does not reset current reading');
      second.onerror();
      check(!$('read-example').hasAttribute('data-reading') && $('read-example').getAttribute('aria-label') === '例文を読み上げる', 'error resets button');
      readExample().onend();
      check(!$('read-example').hasAttribute('data-reading'), 'end resets button');
      readExample();
      const beforeClose = cancelled;
      await close();
      check(cancelled === beforeClose + 1 && !$('read-example').hasAttribute('data-reading'), 'close stops example');
      check(state() === question, 'return to unanswered question');
      win.history.forward();
      await wait(() => visible('study-example'));
      check($('example-sentence').textContent === sentences[1].sentence && !visible('example-details'), 'forward restores the example');
      readExample();
      const beforeBack = cancelled;
      win.history.back();
      await wait(() => visible('study-question'));
      check(cancelled === beforeBack + 1 && !$('read-example').hasAttribute('data-reading'), 'history back stops example');
      read('record');
      const beforeForward = cancelled;
      win.history.forward();
      await wait(() => visible('study-example'));
      check(cancelled === beforeForward + 1 && !$('read-question').hasAttribute('data-reading'), 'history forward stops question');
      win.history.back();
      await wait(() => visible('study-question'));
      check(state() === question, 'browser back returns to unanswered question');

      click('#reveal');
      const answer = state();
      for (let i = 0; i < 2; i++) {
        open();
        check($('example-sentence').textContent === sentences[1].sentence && selections === 1, 'one selection per question');
        readExample().onend();
        check(visible('example-details') && $('example-translation').textContent === sentences[1].translation, 'model translation');
        check($('example-analysis').querySelector('.structure-node') &&
          $('example-analysis').querySelector('[data-explanation]').textContent === sentences[1].explanation &&
          $('example-analysis').querySelector('[data-grammar] dd').textContent === sentences[1].grammar[0].description &&
          $('example-analysis').querySelector('[data-grammar-tags] li').textContent === '動詞の語法', 'sentence analysis, grammar and tags');
        check(!visible('target-words') && !visible('word-answer') && !visible('ratings'), 'translation practice controls are absent');
        check(doc.documentElement.scrollWidth <= win.innerWidth, 'the analysis fits a 320px viewport');
        click('#ratings button:nth-child(3)');
        await unchanged(initial);
        if (i === 0) {
          win.history.back();
          await wait(() => visible('study-question'));
        } else {
          await close();
        }
        check(state() === answer, 'return to the revealed answer');
      }
      await unchanged(initial);
      await rate('問題 2 / 3');
      let current = await snapshot();
      check(current.revision === initial.revision + 1 && current.data.review_logs.length === 1 &&
        current.data.review_logs[0].cardId === 'noun', 'one rating records one answer');
      win.history.forward();
      await wait(() => win.history.state?.exampleId !== undefined);
      check(!visible('study-example') && visible('study-question'), 'old history cannot reopen the previous example');
      win.history.back();
      await wait(() => win.history.state?.exampleId === undefined);

      check($('question').textContent === 'record' && visible('open-example'), 'verb has one example');
      open();
      check($('example-sentence').textContent === sentences[2].sentence && !visible('example-details') &&
        !$('example-translation').textContent && $('example-analysis').childElementCount === 0, 'verb uses its own example');
      await close();
      await unchanged(current);
      click('#reveal');
      await rate('問題 3 / 3');
      check($('question').textContent === 'quiet' && !visible('open-example'), 'an incidental word match is not an example');
      click('#reveal');
      check(!visible('open-example'), 'no example button after reveal without an ID match');
      await rate();
      await wait(() => visible('finished-today-review'));
      check((await snapshot()).data.review_logs.length === 3, 'scheduled completion');

      for (const [selector, mode, label] of [
        ['#finished-today-review', 'today', '今日の復習'],
        ['.mode[data-type="word"] [data-mode="free"]', 'free', '任意学習'],
      ]) {
        if (mode === 'free') {
          click('nav [data-page="home"]');
          await wait(() => visible('home'));
        }
        win.Math.random = () => 0.99;
        click(selector);
        await wait(() => visible('study-question'));
        check($('study-title').textContent.includes(label) && $('counter').textContent === '問題 1 / 3', label + ' starts');
        current = await snapshot();
        win.Math.random = () => 0;
        click('#reveal');
        open();
        check($('example-sentence').textContent === sentences[0].sentence && visible('example-details'), label + ' selects a new example');
        readExample().onend();
        await close();
        await unchanged(current);
        await rate('問題 2 / 3');
        const logs = (await snapshot()).data.review_logs;
        check(logs.length === current.data.review_logs.length + 1 && logs.at(-1).mode === mode, label + ' records one answer');
        click('#reveal');
        await rate('問題 3 / 3');
        click('#reveal');
        await rate();
        check((await snapshot()).data.review_logs.length === current.data.review_logs.length + 3, label + ' completes');
      }
      click('nav [data-page="home"]');
      await wait(() => visible('home'));
      win.Math.random = () => 0.99;
      click('.mode[data-type="sentence"] [data-mode="free"]');
      await wait(() => visible('study-question'));
      check(!visible('open-example') && !visible('study-example'), 'sentence practice has no example view');
      read(sentences[0].sentence);
      const beforeNext = cancelled;
      click('#reveal');
      check(visible('translation') && $('translation').textContent === sentences[0].translation &&
        visible('sentence-analysis') && visible('target-words') && visible('ratings'), 'sentence practice retains its original answer');
      await rate('問題 2 / 3');
      check(cancelled === beforeNext + 1, 'moving to the next sentence stops reading');
      check((await snapshot()).data.review_logs.at(-1).type === 'sentence', 'sentence practice still records answers');
    } finally {
      db.close();
    }
    result.textContent = 'PASS';
  } catch (error) {
    result.textContent = 'FAIL: ' + error.message;
  }
}

async function verifyHistoryDuringReview() {
  const result = document.getElementById('result');
  const frame = document.querySelector('iframe');
  const win = frame.contentWindow;
  const $ = id => frame.contentDocument.getElementById(id);
  const visible = id => $(id)?.getClientRects().length > 0;
  const wait = async (condition, message) => {
    for (let i = 0; i < 250; i++) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw Error(message);
  };
  const check = (condition, message) => { if (!condition) throw Error(message); };
  const click = selector => frame.contentDocument.querySelector(selector).click();
  const traverse = direction => new Promise(resolve => {
    win.addEventListener('popstate', resolve, { once: true });
    win.history[direction]();
  });
  let db;
  let release;
  try {
    await wait(() => visible('home'), 'home did not load');
    const { openDatabase, readBackupSnapshot, saveSettings } = await import('/src/storage.js');
    db = await openDatabase();
    const newLimit = limit => saveSettings(db, [{ type: 'word', newLimit: limit, reviewLimit: 0 }]);
    await newLimit(1);
    click('nav [data-page="settings"]');
    await wait(() => visible('settings'), 'settings did not load');
    click('nav [data-page="home"]');
    await wait(() => visible('home'), 'home did not load');
    click('.mode[data-type="word"] [data-daily-study]');
    await wait(() => visible('study-question'), 'study did not start');
    check($('counter').textContent === '問題 1 / 1', 'the rating must finish the session');
    click('#reveal');
    const rating = $('ratings').querySelector('button');

    await newLimit(0);
    rating.click();
    await wait(() => $('notice').textContent.includes('出題状況が変わりました'), 'the stale scheduled review should fail');
    check(visible('answer') && !rating.disabled, 'the failed save must leave the answer available for retry');
    check((await readBackupSnapshot(db)).data.review_logs.length === 0, 'the failed save created a review');

    await newLimit(1);
    const lock = db.transaction('progress', 'readwrite');
    const store = lock.objectStore('progress');
    await new Promise(resolve => {
      let holding = true;
      release = () => { holding = false; };
      function keepAlive() {
        if (holding) store.count().onsuccess = keepAlive;
      }
      store.count().onsuccess = () => { keepAlive(); resolve(); };
    });

    const length = win.history.length;
    rating.click();
    rating.click();
    check(rating.disabled, 'the retry is in flight');
    await traverse('back');
    check(win.history.state.tangoPage === 'home', 'first back entry');
    await traverse('back');
    check(win.history.state.tangoPage === 'settings' && visible('answer'), 'second back while the write is pending');
    release();
    await wait(() => visible('settings'), 'the newest history entry was not shown');
    check(win.history.length === length && !visible('finished'), 'completion must not add another history entry');
    check((await readBackupSnapshot(db)).data.review_logs.length === 1, 'the successful retry must be recorded once');

    await traverse('forward');
    await wait(() => visible('home'), 'forward did not show home');
    await traverse('forward');
    await wait(() => win.history.state.tangoPage === 'home', 'the old study entry was not replaced');
    check(visible('home') && !visible('study') && !visible('finished'), 'the old session must be discarded');
    result.textContent = 'PASS';
  } catch (error) {
    result.textContent = 'FAIL: ' + error.message;
  } finally {
    release?.();
    db?.close();
  }
}

// 制限付きの Windows 環境では、一時プロファイル内の IndexedDB を開けず、
// 「Internal error opening backing store for indexedDB.open.」でホーム画面の表示待ちが失敗することがある。
// 通常の環境で再実行するか、TMP/TEMP を書き込み可能な場所に設定して再確認する。
const browserOptions = { skip: !browser, timeout: 60000 };
test('一覧のページ送りとSPA画面遷移はブラウザ履歴で復元される', browserOptions, () => runBrowserTest(harness));

test('保存の再試行中に連打とブラウザ履歴の移動があっても1件だけ保存し、最後の画面へ復帰する',
  browserOptions, () => runBrowserTest(
    `<!doctype html><iframe src="/index.html"></iframe><pre id="result">running</pre>
    <script>(${verifyHistoryDuringReview})();</script>`,
    new Map([['/data/words.json', exampleWords], ['/data/sentences.json', exampleSentences]]),
  ));

test('一覧の読み上げは対象と状態を保ち、ページ移動や画面移動で停止する', browserOptions, () => runBrowserTest(
  `<!doctype html><iframe src="/index.html" width="320" height="740"></iframe><pre id="result">running</pre><script>
  (async () => {
    const result = document.getElementById('result'), frame = document.querySelector('iframe');
    const wait = async condition => { for (let i = 0; i < 500; i++) { if (condition()) return; await new Promise(r => setTimeout(r, 20)); } throw Error('timeout'); };
    const check = (value, message) => { if (!value) throw Error(message); };
    try {
      await wait(() => frame.contentDocument?.getElementById('home')?.hidden === false);
      const doc = frame.contentDocument, win = frame.contentWindow;
      const { openDatabase, readBackupSnapshot } = await import('/src/storage.js');
      const db = await openDatabase(), before = JSON.stringify(await readBackupSnapshot(db));
      let spoken, cancelled = 0;
      win.speechSynthesis.speak = value => { spoken = value; };
      win.speechSynthesis.cancel = () => { cancelled++; };
      const go = async id => {
        doc.querySelector('[data-page="' + id + '"]').click();
        await wait(() => !doc.getElementById(id).hidden);
        await new Promise(resolve => setTimeout(resolve, 0));
      };
      await go('settings');
      for (const id of ['word-index', 'sentence-index']) {
        await go(id);
        const section = doc.getElementById(id), entries = section.querySelector('[data-material-entries]');
        let buttons = entries.querySelectorAll('.read-button');
        check(buttons.length > 1, id + ' buttons');
        const expected = id === 'word-index' ? entries.querySelector('th span').textContent : entries.querySelector('h2').textContent;
        buttons[0].click();
        check(spoken.text === expected && spoken.lang === 'en-US' && spoken.rate === 1, id + ' text and settings');
        check(buttons[0].hasAttribute('data-reading'), id + ' active');
        const old = spoken;
        const beforeSwitch = cancelled;
        buttons[1].click();
        check(!buttons[0].hasAttribute('data-reading') && buttons[1].hasAttribute('data-reading'), id + ' switching');
        check(cancelled === beforeSwitch + 1, id + ' switching cancels the previous utterance');
        old.onend();
        check(buttons[1].hasAttribute('data-reading'), id + ' stale end');
        spoken.onerror();
        check(!buttons[1].hasAttribute('data-reading'), id + ' error');
        buttons[0].click(); buttons[0].click();
        check(!buttons[0].hasAttribute('data-reading'), id + ' toggle');
        if (id === 'sentence-index') {
          entries.querySelector('summary').click(); buttons[0].click();
          check(spoken.text === expected, 'expanded sentence'); spoken.onend();
        }
        buttons[0].click();
        const count = cancelled;
        section.querySelector('[data-step="next"]').click();
        check(cancelled === count + 1 && !buttons[0].hasAttribute('data-reading'), id + ' pagination stops');
        buttons = entries.querySelectorAll('.read-button'); buttons[0].click();
        check(spoken.text === (id === 'word-index' ? entries.querySelector('th span').textContent : entries.querySelector('h2').textContent), id + ' new page');
        check(doc.documentElement.scrollWidth <= win.innerWidth && buttons[0].getBoundingClientRect().width >= 44, id + ' mobile layout');
        const beforeBack = cancelled;
        const secondPageButton = buttons[0];
        win.history.back();
        await wait(() => !secondPageButton.isConnected);
        check(cancelled === beforeBack + 1 && !secondPageButton.hasAttribute('data-reading'), id + ' history back stops');
        const restoredButton = entries.querySelector('.read-button');
        restoredButton.click();
        check(spoken.text === expected, id + ' restored page');
        const beforeForward = cancelled;
        win.history.forward();
        await wait(() => !restoredButton.isConnected);
        check(cancelled === beforeForward + 1 && !restoredButton.hasAttribute('data-reading'), id + ' history forward stops');
        entries.querySelector('.read-button').click();
        check(entries.querySelector('[data-reading]'), id + ' can read after history forward');
        const previous = cancelled;
        await go('settings');
        check(cancelled === previous + 1, id + ' navigation stops');
      }
      check(JSON.stringify(await readBackupSnapshot(db)) === before, 'learning data changed');
      db.close(); result.textContent = 'PASS';
    } catch (error) { result.textContent = 'FAIL: ' + error.message; }
  })();</script>`,
));

test('単語の例文を同じ問題の解答前後に閲覧でき、復帰後の評価だけが記録される', browserOptions, () => runBrowserTest(
  `<!doctype html><iframe src="/index.html" width="320" height="740"></iframe><pre id="result">running</pre>
  <script>(${verifyWordExamples})(${JSON.stringify(exampleSentences)});</script>`,
  new Map([['/data/words.json', exampleWords], ['/data/sentences.json', exampleSentences]]),
));

test('音声 API 非対応時は練習画面と一覧に読み上げボタンを表示しない', browserOptions, () => runBrowserTest(
  `<!doctype html><iframe src="/index.html"></iframe><pre id="result">running</pre><script>
  (async () => {
    const result = document.getElementById('result');
    const frame = document.querySelector('iframe');
    const wait = async condition => {
      for (let i = 0; i < 250; i++) {
        if (condition()) return;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw Error('Timed out');
    };
    try {
      await wait(() => frame.contentDocument?.getElementById('home')?.hidden === false);
      const doc = frame.contentDocument;
      const go = async id => {
        doc.querySelector('[data-page="' + id + '"]').click();
        await wait(() => !doc.getElementById(id).hidden);
        await new Promise(resolve => setTimeout(resolve, 0));
      };
      await go('settings');
      for (const id of ['word-index', 'sentence-index']) {
        await go(id);
        if (doc.getElementById(id).querySelector('[data-material-entries] .read-button')) throw Error(id + ' button visible');
        await go('settings');
      }
      await go('home');
      frame.contentWindow.Math.random = () => 0.99;
      doc.querySelector('.mode[data-type="word"] [data-daily-study]').click();
      await wait(() => !doc.getElementById('study-question').hidden);
      if (!doc.getElementById('read-question').hidden) throw Error('question button visible');
      await new Promise(resolve => setTimeout(resolve, 50));
      doc.getElementById('open-example').click();
      if (doc.getElementById('study-example').hidden || !doc.getElementById('read-example').hidden)
        throw Error('example button visible or example unavailable');
      result.textContent = 'PASS';
    } catch (error) { result.textContent = 'FAIL: ' + error.message; }
  })();</script>`,
  new Map([['/data/words.json', exampleWords], ['/data/sentences.json', exampleSentences]]), true,
));

async function runBrowserTest(testPage, fixtures = new Map(), noSpeech = false) {
  const root = resolve('.');
  const server = createServer(async (request, response) => {
    if (request.url === '/test') {
      return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(testPage);
    }
    if (fixtures.has(request.url)) {
      return response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(fixtures.get(request.url)));
    }
    const path = resolve(root, '.' + decodeURIComponent(new URL(request.url, 'http://localhost').pathname));
    if (!path.startsWith(root + sep)) { response.writeHead(403).end(); return; }
    try {
      const type = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css' }[extname(path)];
      let data = await readFile(path);
      if (noSpeech && new URL(request.url, 'http://localhost').pathname === '/src/app.js') {
        data = Buffer.concat([Buffer.from('Object.defineProperty(window, "speechSynthesis", { value: undefined });\n'), data]);
      }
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
}

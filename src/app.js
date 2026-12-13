import { loadMaterials } from './materials.js';
import { claimBackupReminder, openDatabase, readBackupSnapshot, readData, recordBackupOperation, restoreData, saveReview, saveSettings, validateBackup } from './storage.js';
import { createBackupFile, downloadBackup } from './backup.js';
import { availableCards, dailyStudy, defaultLimits, limits, localDay, ratings, shuffledCards, studyQueue, types } from './study.js';
import { dayOffset, weekStart, summarizeAchievements } from './achievements.js';
import { bindAchievementCharts } from './achievement-chart.js';
import { bindShare, formatNumber } from './share.js';
import { appVersion, loadDataVersions } from './version.js';
import { wordAnswer } from './word-answer.js';
import { definition, element } from './dom.js';
import { renderSentenceAnalysis } from './sentence-analysis.js';
import { bindMaterialIndexes } from './material-index.js';

const $ = id => document.getElementById(id);
const titles = { word: '単語練習', sentence: '英文和訳練習' };
const ratingLabels = { again: '不正解', hard: '一部正解', good: '正解', easy: '簡単だった' };
const modeLabels = { scheduled: '通常学習', free: '任意学習', today: '今日の復習' };
const typeLabels = { word: '単語', sentence: '英文' };
const units = { word: '語', sentence: '文' };
const dateFormat = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'long' });
let materials;
let db;
let data;
let page;
let displayedDay;
let session;
let renderShare;
let renderCharts;
let renderIndexes;
let busy = false;
let persistenceRequested = false;
let pendingHistory;
let backupReminderTimer;
let exampleHistoryId = 0;
const regularPages = ['home', 'dashboard', 'achievements', 'settings', 'word-index', 'sentence-index'];
const speech = window.speechSynthesis;
const canReadQuestion = !!speech && typeof window.SpeechSynthesisUtterance === 'function';
let reading;

function tell(message, error = false) {
  $('notice').textContent = message;
  $('notice').hidden = !message;
  $('notice').classList.toggle('error', error);
}

function requestPersistence() {
  if (persistenceRequested || !navigator.storage?.persist) return;
  persistenceRequested = true;
  navigator.storage.persist().catch(() => {});
}

async function run(action) {
  if (busy) return;
  busy = true;
  tell('');
  try {
    await action();
  } catch (error) {
    tell(error.message || '学習データを処理できませんでした。', true);
  } finally {
    busy = false;
    if (pendingHistory) {
      const state = pendingHistory;
      pendingHistory = undefined;
      void restoreHistory(state.state);
    }
  }
}

function show(name, moveFocus = true, record = true) {
  if (name !== 'study') stopReading();
  if (name !== 'home') closeBackupReminder();
  if (record && name !== page && !pendingHistory) {
    history.pushState({ tangoPage: name }, '');
  }
  page = name;
  document.querySelectorAll('.page').forEach(section => { section.hidden = section.id !== name; });
  const current = name === 'study' || name === 'finished' ? 'home' : name in renderIndexes ? 'settings' : name;
  document.querySelectorAll('nav [data-page]').forEach(button => {
    if (button.dataset.page === current) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  if (moveFocus) $(name).querySelector('h1').focus();
}

function closeBackupReminder() {
  const toast = $('backup-reminder');
  if (toast.contains(document.activeElement)) $('home').querySelector('h1').focus();
  toast.hidden = true;
  $('backup-reminder-status').textContent = '';
  clearTimeout(backupReminderTimer);
}

function displayBackupReminder() {
  if (page !== 'home' || document.hidden) return false;
  const toast = $('backup-reminder');
  toast.hidden = false;
  $('backup-reminder-status').textContent = toast.querySelector('h2').textContent + '。' +
    toast.querySelector('p').textContent;
  clearTimeout(backupReminderTimer);
  backupReminderTimer = setTimeout(closeBackupReminder, 12000);
  return true;
}

function checkBackupReminder() {
  if (page !== 'home' || document.hidden) return;
  void claimBackupReminder(db, displayBackupReminder).catch(error => tell(error.message, true));
}

function settingsFor(type) {
  return data.settings.find(row => row.type === type) ?? defaultLimits[type];
}

function recordsFor(type, now) {
  const progress = data.progress.filter(row => row.type === type);
  const logs = data.review_logs.filter(row => row.type === type);
  const cards = materials[type];
  const today = localDay(now);
  return { cards, logs, today, available: availableCards(cards, progress, logs, settingsFor(type), today, now) };
}

function renderHome() {
  const now = Date.now();
  const totals = summarizeAchievements(data, now);
  displayedDay = totals.day;
  $('study-day').dateTime = displayedDay;
  $('study-day').textContent = dateFormat.format(now);
  renderSummary($('home-achievements'), totals);
  $('home-answer-totals').replaceChildren(...types.map(type =>
    metric(`${typeLabels[type]}の累計解答数`, totals[type].answers, '回', type),
  ));
  renderWeek(displayedDay);
  for (const type of types) {
    const records = recordsFor(type, now);
    const { available, cards } = records;
    const panel = document.querySelector(`.mode[data-type="${type}"]`);
    panel.querySelector('[data-count="new"]').textContent = formatNumber(available.newCount);
    panel.querySelector('[data-count="review"]').textContent = formatNumber(available.reviewCount);
    const button = panel.querySelector('[data-daily-study]');
    const daily = dailyStudy(records, type);
    button.textContent = modeLabels[daily.mode];
    button.disabled = !daily.enabled;
    panel.querySelector('[data-mode="free"]').disabled = cards.length === 0;
  }
}

function renderWeek(today) {
  const start = weekStart(today);
  const studyDays = new Set(data.review_logs.map(log => log.day));
  let count = 0;
  const days = Array.from('月火水木金土日', (weekday, index) => {
    const day = dayOffset(start, index);
    const studied = day <= today && studyDays.has(day);
    if (studied) count++;
    const item = element('li');
    const time = element('time');
    time.dateTime = day;
    if (day === today) time.setAttribute('aria-current', 'date');
    const dot = element('span', studied ? '✓' : '·', 'week-dot');
    dot.dataset.studied = studied;
    dot.setAttribute('aria-hidden', 'true');
    const date = element('span', String(new Date(day).getUTCDate()));
    const status = day > today ? 'これから' : studied ? '学習済み' : '学習の記録なし';
    time.append(element('span', weekday), dot, date, element('span', status, 'sr-only'));
    item.append(time);
    return item;
  });
  $('study-week').replaceChildren(...days);
  $('week-count').textContent = `${count}日 / 7日`;
}

function totalsRows({ word, sentence }) {
  return [
    definition('累計習得単語数', `${formatNumber(word.total)} 語`),
    definition('累計習得英文数', `${formatNumber(sentence.total)} 文`),
  ];
}

function metric(label, value, unit, type) {
  const row = definition(label);
  if (type) row.dataset.type = type;
  row.lastChild.append(element('strong', formatNumber(value)), element('span', unit, 'metric-unit'));
  return row;
}

function renderSummary(list, totals) {
  const rows = types.map(type => {
    const { total, today } = totals[type];
    const row = metric(`累計習得${typeLabels[type]}`, total, units[type], type);
    row.lastChild.append(element('small', `今日 +${formatNumber(today)}${units[type]}`, 'metric-note'));
    return row;
  });
  list.replaceChildren(...rows, metric('連続学習', totals.streak, '日'));
}

async function renderAchievements() {
  const now = Date.now();
  const totals = summarizeAchievements(data, now, materials);
  displayedDay = totals.day;
  $('achievement-day').dateTime = totals.day;
  $('achievement-day').textContent = dateFormat.format(now);
  renderSummary($('achievement-totals'), totals);
  $('achievement-mastery').replaceChildren(...types.map(type => {
    const { current, studied } = totals[type];
    const group = element('div');
    group.dataset.type = type;
    const stats = element('dl', undefined, 'stats');
    stats.append(definition('現在の習得数', `${formatNumber(current)} ${units[type]}`),
      definition('学習済み数', `${formatNumber(studied)} ${units[type]}`));
    group.append(element('h3', typeLabels[type]), stats);
    return group;
  }));
  $('achievement-activity').replaceChildren(
    definition('累計解答数', `${formatNumber(totals.answers)} 回`),
    definition('累計学習日数', `${formatNumber(totals.days)} 日`),
    definition('連続学習日数', `${formatNumber(totals.streak)} 日`),
  );
  renderCharts(totals);
  await renderShare(totals);
}

function renderDashboard() {
  const now = Date.now();
  const totals = summarizeAchievements(data, now, materials);
  displayedDay = totals.day;
  renderSummary($('dashboard-achievements'), totals);
  const panels = types.map(type => {
    const { cards, logs, today, available } = recordsFor(type, now);
    const { studied, answers } = totals[type];
    const todayCount = logs.filter(log => log.day === today).length;
    const panel = element('article', undefined, 'panel');
    panel.dataset.type = type;
    const stats = element('dl', undefined, 'stats');
    stats.append(definition('教材総数', formatNumber(cards.length)), definition('学習済み', formatNumber(studied)),
      definition('未学習', formatNumber(cards.length - studied)), definition('今日の回答', formatNumber(todayCount)),
      definition('今日の通常学習の残り（新規 / 復習）', `${formatNumber(available.newCount)} / ${formatNumber(available.reviewCount)}`),
      definition('累計回答', formatNumber(answers)));
    const distribution = element('dl', undefined, 'distribution');
    const counts = Object.fromEntries(ratings.map(rating => [rating, 0]));
    for (const log of logs) counts[log.rating]++;
    for (const rating of ratings) {
      const row = definition(ratingLabels[rating], formatNumber(counts[rating]));
      const bar = element('span', undefined, 'distribution-track');
      bar.setAttribute('aria-hidden', 'true');
      const fill = element('span');
      fill.style.width = `${100 * counts[rating] / (answers || 1)}%`;
      bar.append(fill);
      row.lastChild.append(bar);
      distribution.append(row);
    }
    panel.append(element('h2', titles[type]), stats, element('h3', '自己評価の分布（累計）'),
      answers ? distribution : element('p', 'まだ回答がありません。', 'muted'));
    return panel;
  });
  $('dashboard-content').replaceChildren(...panels);
}

async function renderVersions() {
  $('app-version').textContent = appVersion;
  try {
    const { vocabulary, sentences } = await loadDataVersions();
    $('vocabulary-version').textContent = vocabulary;
    $('sentences-version').textContent = sentences;
  } catch {
    $('vocabulary-version').textContent = '取得できませんでした';
    $('sentences-version').textContent = '取得できませんでした';
  }
}

function renderSettings() {
  for (const type of types) {
    const settings = settingsFor(type);
    for (const limit of limits) $('limit-form').elements[`${type}-${limit}`].value = settings[limit];
  }
}

async function renderPage(name, indexPage) {
  if (name in renderIndexes) {
    renderIndexes[name](indexPage);
    return;
  }
  data = await readData(db);
  if (name === 'home') renderHome();
  if (name === 'dashboard') renderDashboard();
  if (name === 'achievements') await renderAchievements();
  if (name === 'settings') renderSettings();
}

async function navigate(name, record = true, indexPage, focusTarget) {
  await run(async () => {
    await renderPage(name, indexPage);
    session = undefined;
    show(name, !focusTarget, record);
    if (focusTarget) focusTarget.focus();
    if (name === 'home') checkBackupReminder();
  });
}

function restoreHistory(state) {
  stopReading();
  if (busy) {
    pendingHistory = { state };
    return;
  }
  if (page === 'study' && session?.type === 'word' && state?.tangoPage === 'study') {
    if (session.example && state.exampleId === session.example.historyId) {
      renderExample(session.example.card);
    } else if (!$('study-example').hidden) {
      $('study-example').hidden = true;
      $('study-question').hidden = false;
      $('open-example').focus();
    }
    return;
  }
  const name = regularPages.includes(state?.tangoPage) ? state.tangoPage : 'home';
  if (name !== state?.tangoPage) history.replaceState({ tangoPage: name }, '');
  return navigate(name, false, state?.indexPage);
}

function setReading(value) {
  if (reading) {
    reading.button.removeAttribute('data-reading');
    reading.button.setAttribute('aria-label', reading.label + 'を読み上げる');
  }
  reading = value;
  if (reading) {
    reading.button.setAttribute('data-reading', '');
    reading.button.setAttribute('aria-label', reading.label + 'の読み上げを停止する');
  }
}

function stopReading() {
  if (!reading) return;
  setReading(null);
  speech.cancel();
}

function toggleReading(button, text, panel, label) {
  if (busy || panel.closest('.page')?.id !== page || panel.hidden || button.hidden) return;
  if (reading) {
    const sameButton = reading.button === button;
    stopReading();
    if (sameButton) return;
  }
  const utterance = new window.SpeechSynthesisUtterance(text.textContent);
  utterance.lang = 'en-US';
  utterance.rate = 1;
  utterance.onend = utterance.onerror = () => {
    if (reading?.utterance === utterance) setReading(null);
  };
  setReading({ utterance, button, label });
  try {
    speech.speak(utterance);
  } catch (error) {
    if (reading?.utterance === utterance) setReading(null);
    throw error;
  }
}

function renderQuestion() {
  stopReading();
  const { type, mode, queue, position } = session;
  const card = queue[position];
  session.example = undefined;
  $('study-example').hidden = true;
  $('study-question').hidden = false;
  $('open-example').hidden = type !== 'word' || !materials.sentencesByWordId.has(card.id);
  $('study').dataset.type = type;
  $('study-title').textContent = `${titles[type]} · ${modeLabels[mode]}`;
  $('counter').textContent = `問題 ${position + 1} / ${queue.length}`;
  $('progress').max = queue.length;
  $('progress').value = position;
  $('answer').hidden = true;
  $('study-actions').hidden = false;
  $('reveal').hidden = false;
  $('reveal').setAttribute('aria-expanded', 'false');
  $('instruction').textContent = type === 'word' ?
    '次の英単語の意味を思い出してください。' : '次の英文を日本語に訳してください。';
  $('question').textContent = type === 'word' ? card.word : card.sentence;
  $('read-question').hidden = !canReadQuestion;
  show('study', false);
  $('question').focus();
}

function renderExample(card) {
  stopReading();
  const revealed = !$('answer').hidden;
  $('example-sentence').textContent = card.sentence;
  $('read-example').hidden = !canReadQuestion;
  $('example-details').hidden = !revealed;
  if (revealed) {
    $('example-translation').textContent = card.translation;
    $('example-analysis').replaceChildren(renderSentenceAnalysis(card));
  } else {
    $('example-translation').textContent = '';
    $('example-analysis').replaceChildren();
  }
  $('close-example').disabled = false;
  $('study-question').hidden = true;
  $('study-example').hidden = false;
  $('example-sentence').focus();
}

function openExample() {
  if (busy || page !== 'study' || session?.type !== 'word' || !$('study-example').hidden) return;
  const examples = materials.sentencesByWordId.get(session.queue[session.position].id);
  if (!examples) return;
  session.example ??= {
    card: examples[Math.floor(Math.random() * examples.length)],
    historyId: ++exampleHistoryId,
  };
  history.pushState({ tangoPage: 'study', exampleId: session.example.historyId }, '');
  renderExample(session.example.card);
}

function revealAnswer() {
  if ($('study-question').hidden) return;
  const { type, queue, position } = session;
  const card = queue[position];
  const sentence = type === 'sentence';
  $('answer-title').textContent = sentence ? '模範和訳' : '単語の意味';
  $('translation').hidden = !sentence;
  $('word-answer').hidden = sentence;
  if (sentence) $('translation').textContent = card.translation;
  else $('word-answer').replaceChildren(...wordAnswer(card, materials.word)
    .map(({ pos, meaning }) => definition(pos, meaning)));
  $('sentence-detail').hidden = !sentence;
  if (sentence) {
    $('sentence-analysis').replaceChildren(renderSentenceAnalysis(card));
    const targetWords = $('target-words');
    const words = card.word_ids.map(id => materials.wordMap.get(id)).filter(Boolean);
    targetWords.parentElement.hidden = words.length === 0;
    targetWords.replaceChildren(...words.map(word => {
      const row = definition(word.word, word.meaning);
      row.firstChild.lang = 'en';
      return row;
    }));
  }
  $('answer').hidden = false;
  $('reveal').setAttribute('aria-expanded', 'true');
  $('reveal').hidden = true;
  $('study-actions').hidden = $('open-example').hidden;
  $('answer-title').focus();
}

function renderFinishedReview() {
  const now = Date.now();
  displayedDay = localDay(now);
  const { type, mode } = $('finished').dataset;
  const button = $('finished-today-review');
  button.hidden = true;
  if (mode === 'free') return;
  const daily = dailyStudy(recordsFor(type, now), type);
  button.hidden = daily.mode !== 'today' || !daily.enabled;
}

async function start(type, requestedMode) {
  await run(async () => {
    data = await readData(db);
    const records = recordsFor(type, Date.now());
    const { cards, today, available } = records;
    const daily = requestedMode === 'free' ? undefined : dailyStudy(records, type);
    const mode = requestedMode ?? daily.mode;
    let queue = [];
    if (mode === 'free') queue = shuffledCards(cards);
    else if (daily.enabled && mode === daily.mode) {
      queue = mode === 'scheduled' ? studyQueue(available, type) : shuffledCards(daily.reviewCards);
    }
    if (queue.length === 0) {
      if (page === 'finished') renderFinishedReview();
      else renderHome();
      tell('出題できる問題がありません。');
      return;
    }
    session = { type, mode, queue, day: today, position: 0, newlyMastered: new Map() };
    renderQuestion();
  });
}

async function rate(rating) {
  if (!session || $('study-question').hidden || $('answer').hidden || busy) return;
  const buttons = $('ratings').querySelectorAll('button');
  buttons.forEach(button => { button.disabled = true; });
  await run(async () => {
    const { type, mode, queue, day, position, newlyMastered } = session;
    const cardId = queue[position].id;
    const firstMastered = await saveReview(db, { type, cardId, rating, mode, day });
    if (firstMastered) newlyMastered.set(cardId, firstMastered);
    requestPersistence();
    session.position++;
    if (session.position < queue.length) {
      renderQuestion();
      return;
    }
    $('finished-summary').textContent = `${titles[type]}の${modeLabels[mode]}`;
    $('finished').dataset.type = type;
    $('finished').dataset.mode = mode;
    $('finished-today-review').hidden = true;
    session = undefined;
    show('finished');
    data = await readData(db);
    const confirmedMasteries = data.progress.filter(row => {
      const first = newlyMastered.get(row.cardId);
      return row.type === type && first && row.firstMastered?.reviewedAt === first.reviewedAt &&
        row.firstMastered.day === first.day;
    }).length;
    const stats = $('finished-stats');
    stats.replaceChildren(
      definition('今回の解答数', `${formatNumber(queue.length)} 回`),
      definition('今回新たに習得した単語', `${formatNumber(type === 'word' ? confirmedMasteries : 0)} 語`),
      definition('今回新たに習得した英文', `${formatNumber(type === 'sentence' ? confirmedMasteries : 0)} 文`),
      ...totalsRows(summarizeAchievements(data)),
    );
    renderFinishedReview();
  });
  buttons.forEach(button => { button.disabled = false; });
}

function bind() {
  renderShare = bindShare($('achievement-share'));
  renderCharts = bindAchievementCharts($('achievement-chart'), $('weekly-chart'));
  renderIndexes = bindMaterialIndexes(materials, indexPage => {
    history.pushState({ tangoPage: page, indexPage }, '');
  }, { available: canReadQuestion, toggle: toggleReading, stop: stopReading });
  document.querySelectorAll('[data-page]').forEach(button => {
    button.disabled = false;
    button.addEventListener('click', () => navigate(button.dataset.page));
  });
  document.querySelectorAll('.mode [data-mode]').forEach(button => {
    button.addEventListener('click', () => start(button.closest('.mode').dataset.type, button.dataset.mode));
  });
  document.querySelectorAll('[data-daily-study]').forEach(button => {
    button.addEventListener('click', () => start(button.closest('.mode').dataset.type));
  });
  $('finished-today-review').addEventListener('click', () => start($('finished').dataset.type, 'today'));
  $('reveal').addEventListener('click', revealAnswer);
  $('open-example').addEventListener('click', openExample);
  $('close-example').addEventListener('click', event => {
    event.currentTarget.disabled = true;
    history.back();
  });
  if (canReadQuestion) {
    $('read-question').addEventListener('click', () => toggleReading($('read-question'), $('question'), $('study-question'), '問題'));
    $('read-example').addEventListener('click', () => toggleReading($('read-example'), $('example-sentence'), $('study-example'), '例文'));
    window.addEventListener('pagehide', stopReading);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stopReading();
    });
  }
  $('ratings').replaceChildren(...ratings.map(rating => {
    const button = element('button', ratingLabels[rating]);
    button.type = 'button';
    button.addEventListener('click', () => rate(rating));
    return button;
  }));
  $('limit-form').addEventListener('submit', event => {
    event.preventDefault();
    run(async () => {
      const settings = types.map(type => ({
        type,
        ...Object.fromEntries(limits.map(limit => [limit, event.target.elements[`${type}-${limit}`].valueAsNumber])),
      }));
      if (settings.some(row => limits.some(limit => !Number.isSafeInteger(row[limit]) || row[limit] < 0))) {
        throw new Error('出題数には0以上の整数を入力してください。');
      }
      await saveSettings(db, settings);
      requestPersistence();
      tell('出題数を保存しました。');
    });
  });
  $('export').addEventListener('click', () => run(async () => {
    const { data, revision } = await readBackupSnapshot(db);
    downloadBackup(createBackupFile(data));
    await recordBackupOperation(db, revision);
  }));
  $('backup-reminder-go').addEventListener('click', () => {
    void navigate('settings', true, undefined, $('backup-heading'));
  });
  $('backup-reminder-close').addEventListener('click', closeBackupReminder);
  $('restore-form').addEventListener('submit', event => {
    event.preventDefault();
    run(async () => {
      const file = $('restore-file').files[0];
      if (!file) return;
      let parsed;
      try {
        parsed = JSON.parse(await file.text());
      } catch {
        throw new Error('バックアップをJSONとして読み込めませんでした。');
      }
      const backup = validateBackup(parsed);
      if (!window.confirm('現在の学習記録と設定を、バックアップの内容で上書きしますか？')) return;
      await restoreData(db, backup);
      requestPersistence();
      data = backup;
      renderSettings();
      event.target.reset();
      tell('バックアップを復元しました。');
    });
  });
  function refreshPage() {
    if (!['home', 'dashboard', 'achievements', 'finished'].includes(page)) return;
    run(async () => {
      data = await readData(db);
      if (page === 'home') {
        renderHome();
        checkBackupReminder();
      }
      if (page === 'dashboard') renderDashboard();
      if (page === 'achievements') await renderAchievements();
      if (page === 'finished') renderFinishedReview();
    });
  }
  window.addEventListener('focus', refreshPage);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && page === 'home') checkBackupReminder();
  });
  window.addEventListener('popstate', event => { void restoreHistory(event.state); });
  setInterval(() => {
    if (displayedDay !== localDay(Date.now())) refreshPage();
  }, 15000);
}

run(async () => {
  [materials, db] = await Promise.all([loadMaterials(), openDatabase()]);
  bind();
  const state = history.state;
  const initialPage = regularPages.includes(state?.tangoPage) ? state.tangoPage : 'home';
  if (initialPage !== state?.tangoPage) history.replaceState({ tangoPage: initialPage }, '');
  await renderPage(initialPage, state?.indexPage);
  show(initialPage, false, false);
  if (initialPage === 'home') checkBackupReminder();
  void renderVersions();
});

import { loadMaterials } from './materials.js';
import { openDatabase, readData, restoreData, saveReview, saveSettings, validateBackup } from './storage.js';
import { availableCards, defaultLimits, limits, localDay, ratings, shuffledCards, studyQueue, types } from './study.js';
import { dayOffset, weekStart, masteryInterval, summarizeAchievements } from './achievements.js';
import { bindAchievementCharts } from './achievement-chart.js';
import { bindShare, formatNumber } from './share.js';
import { appVersion, loadDataVersions } from './version.js';
import { wordAnswer } from './word-answer.js';

const $ = id => document.getElementById(id);
const titles = { word: '単語練習', sentence: '英文和訳練習' };
const ratingLabels = { again: '不正解', hard: '一部正解', good: '正解', easy: '簡単だった' };
const modeLabels = { scheduled: '通常学習', free: '任意学習' };
const typeLabels = { word: '単語', sentence: '英文' };
const units = { word: '語', sentence: '文' };
const tagLabels = {
  complement: '補語', concession: '譲歩', condition: '条件', comparison: '比較',
  embedded_question: '間接疑問', free_relative: '先行詞を含む関係詞', infinitive: '不定詞',
  inversion: '倒置', participial_clause: '分詞構文', past_perfect: '過去完了',
  relative_clause: '関係詞節', that_clause: 'that節', verb_pattern: '動詞の語法',
};
const dateFormat = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'long' });
let materials;
let db;
let data;
let page;
let displayedDay;
let session;
let renderShare;
let renderCharts;
let busy = false;
let persistenceRequested = false;
let pendingHistory;
const regularPages = ['home', 'dashboard', 'achievements', 'settings'];

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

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
  if (record && name !== page && !pendingHistory) {
    history.pushState({ tangoPage: name }, '');
  }
  page = name;
  document.querySelectorAll('.page').forEach(section => { section.hidden = section.id !== name; });
  document.querySelectorAll('nav [data-page]').forEach(button => {
    const current = name === 'study' || name === 'finished' ? 'home' : name;
    if (button.dataset.page === current) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  if (moveFocus) $(name).querySelector('h1').focus();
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
  renderWeek(displayedDay);
  for (const type of types) {
    const { available, cards } = recordsFor(type, now);
    const panel = document.querySelector(`.mode[data-type="${type}"]`);
    panel.querySelector('[data-count="new"]').textContent = formatNumber(available.newCount);
    panel.querySelector('[data-count="review"]').textContent = formatNumber(available.reviewCount);
    panel.querySelector('[data-mode="scheduled"]').disabled = available.newCount + available.reviewCount === 0;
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

function definition(label, value) {
  const row = element('div');
  row.append(element('dt', label), element('dd', value));
  return row;
}

function totalsRows({ word, sentence }) {
  return [
    definition('累計習得単語数', `${formatNumber(word.total)} 語`),
    definition('累計習得英文数', `${formatNumber(sentence.total)} 文`),
  ];
}

function renderSummary(list, totals) {
  const rows = types.map(type => {
    const { total, today } = totals[type];
    const row = definition(`累計習得${typeLabels[type]}`);
    row.dataset.type = type;
    row.lastChild.append(element('strong', formatNumber(total)), element('span', units[type], 'metric-unit'));
    row.lastChild.append(element('small', `今日 +${formatNumber(today)}${units[type]}`, 'metric-note'));
    return row;
  });
  const streak = definition('連続学習');
  streak.lastChild.append(element('strong', formatNumber(totals.streak)), element('span', '日', 'metric-unit'));
  list.replaceChildren(...rows, streak);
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
  $('mastery-description').textContent = `通常学習・任意学習で共通の復習間隔が ${masteryInterval} 日以上になると習得済みになります。`;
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
    const { studied } = totals[type];
    const todayCount = logs.filter(log => log.day === today).length;
    const panel = element('article', undefined, 'panel');
    panel.dataset.type = type;
    const stats = element('dl', undefined, 'stats');
    stats.append(definition('教材総数', formatNumber(cards.length)), definition('学習済み', formatNumber(studied)),
      definition('未学習', formatNumber(cards.length - studied)), definition('今日の回答', formatNumber(todayCount)),
      definition('今日の通常学習の残り（新規 / 復習）', `${formatNumber(available.newCount)} / ${formatNumber(available.reviewCount)}`),
      definition('累計回答', formatNumber(logs.length)));
    const distribution = element('dl', undefined, 'distribution');
    const counts = Object.fromEntries(ratings.map(rating => [rating, 0]));
    for (const log of logs) counts[log.rating]++;
    for (const rating of ratings) {
      const row = definition(ratingLabels[rating], formatNumber(counts[rating]));
      const bar = element('span', undefined, 'distribution-track');
      bar.setAttribute('aria-hidden', 'true');
      const fill = element('span');
      fill.style.width = `${100 * counts[rating] / (logs.length || 1)}%`;
      bar.append(fill);
      row.lastChild.append(bar);
      distribution.append(row);
    }
    panel.append(element('h2', titles[type]), stats, element('h3', '自己評価の分布（累計）'),
      logs.length ? distribution : element('p', 'まだ回答がありません。', 'muted'));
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

async function navigate(name, record = true) {
  await run(async () => {
    data = await readData(db);
    if (name === 'home') renderHome();
    if (name === 'dashboard') renderDashboard();
    if (name === 'achievements') await renderAchievements();
    if (name === 'settings') renderSettings();
    session = undefined;
    show(name, true, record);
  });
}

function restoreHistory(state) {
  if (busy) {
    pendingHistory = { state };
    return;
  }
  const name = regularPages.includes(state?.tangoPage) ? state.tangoPage : 'home';
  if (name !== state?.tangoPage) history.replaceState({ tangoPage: name }, '');
  return navigate(name, false);
}

function renderStructure(card) {
  const index = new Map();
  function visit(nodes) {
    for (const node of nodes) {
      if (node.id) index.set(node.id, node);
      if (node.children) visit(node.children);
    }
  }
  function render(nodes) {
    const list = element('ul', undefined, 'structure');
    for (const node of nodes) {
      const item = element('li', undefined, 'structure-node');
      item.dataset.role = node.role;
      const line = element('div', undefined, 'structure-line');
      const phrase = element('span', card.sentence.slice(node.start, node.end), 'phrase');
      phrase.lang = 'en';
      line.append(element('span', node.role, 'role'), element('span', node.label, 'node-label'), phrase);
      item.append(line);
      if (node.translation) item.append(element('p', node.translation, 'phrase-translation'));
      if (node.modifies) {
        const target = index.get(node.modifies);
        const relation = element('p', '修飾先 ', 'muted modifier');
        const targetText = element('span', card.sentence.slice(target.start, target.end));
        targetText.lang = 'en';
        relation.append(targetText);
        item.append(relation);
      }
      if (node.children) item.append(render(node.children));
      list.append(item);
    }
    return list;
  }
  visit(card.structure);
  $('structure').replaceChildren(render(card.structure));
}

function renderQuestion() {
  const { type, mode, queue, position } = session;
  const card = queue[position];
  $('study').dataset.type = type;
  $('study-title').textContent = `${titles[type]} · ${modeLabels[mode]}`;
  $('counter').textContent = `問題 ${position + 1} / ${queue.length}`;
  $('progress').max = queue.length;
  $('progress').value = position;
  $('answer').hidden = true;
  $('reveal').hidden = false;
  $('reveal').setAttribute('aria-expanded', 'false');
  $('instruction').textContent = type === 'word' ?
    '次の英単語の意味を思い出してください。' : '次の英文を日本語に訳してください。';
  $('question').textContent = type === 'word' ? card.word : card.sentence;
  show('study', false);
  $('question').focus();
}

function revealAnswer() {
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
    $('explanation').textContent = card.explanation;
    $('grammar').replaceChildren(...card.grammar.map(({ point, description }) => {
      const row = definition(point, description);
      row.firstChild.lang = 'en';
      return row;
    }));
    $('grammar-tags').replaceChildren(...card.grammar_tags.map(tag => element('li', tagLabels[tag] ?? tag)));
    const targetWords = $('target-words');
    const words = card.word_ids.map(id => materials.wordMap.get(id)).filter(Boolean);
    targetWords.parentElement.hidden = words.length === 0;
    targetWords.replaceChildren(...words.map(word => {
      const row = definition(word.word, word.meaning);
      row.firstChild.lang = 'en';
      return row;
    }));
    renderStructure(card);
  }
  $('answer').hidden = false;
  $('reveal').setAttribute('aria-expanded', 'true');
  $('reveal').hidden = true;
  $('answer-title').focus();
}

async function start(type, mode) {
  await run(async () => {
    data = await readData(db);
    const { cards, today, available } = recordsFor(type, Date.now());
    const queue = mode === 'scheduled' ? studyQueue(available, type) : shuffledCards(cards);
    if (queue.length === 0) {
      renderHome();
      tell('出題できる問題がありません。');
      return;
    }
    session = { type, mode, queue, day: today, position: 0, newlyMastered: new Map() };
    renderQuestion();
  });
}

async function rate(rating) {
  if (!session || $('answer').hidden || busy) return;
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
  });
  buttons.forEach(button => { button.disabled = false; });
}

function bind() {
  renderShare = bindShare($('achievement-share'));
  renderCharts = bindAchievementCharts($('achievement-chart'), $('weekly-chart'));
  document.querySelectorAll('[data-page]').forEach(button => {
    button.disabled = false;
    button.addEventListener('click', () => navigate(button.dataset.page));
  });
  document.querySelectorAll('.mode [data-mode]').forEach(button => {
    button.addEventListener('click', () => start(button.closest('.mode').dataset.type, button.dataset.mode));
  });
  $('reveal').addEventListener('click', revealAnswer);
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
    const backup = await readData(db);
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = element('a');
    link.href = url;
    link.download = `tango-backup-${localDay(Date.now())}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }));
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
    if (!['home', 'dashboard', 'achievements'].includes(page)) return;
    run(async () => {
      data = await readData(db);
      if (page === 'home') renderHome();
      if (page === 'dashboard') renderDashboard();
      if (page === 'achievements') await renderAchievements();
    });
  }
  window.addEventListener('focus', refreshPage);
  window.addEventListener('popstate', event => { void restoreHistory(event.state); });
  setInterval(() => {
    if (displayedDay !== localDay(Date.now())) refreshPage();
  }, 15000);
}

run(async () => {
  [materials, db] = await Promise.all([loadMaterials(), openDatabase()]);
  data = await readData(db);
  bind();
  const initialPage = regularPages.includes(history.state?.tangoPage) ? history.state.tangoPage : 'home';
  history.replaceState({ tangoPage: initialPage }, '');
  if (initialPage === 'home') renderHome();
  if (initialPage === 'dashboard') renderDashboard();
  if (initialPage === 'achievements') await renderAchievements();
  if (initialPage === 'settings') renderSettings();
  show(initialPage, false, false);
  void renderVersions();
});

import { dayOffset, summarizeAchievements, weekStart } from './achievements.js';
import { bindAchievementCharts } from './achievement-chart.js';
import { $, definition, element } from './dom.js';
import { formatNumber } from './format.js';
import { bindShare } from './share.js';
import { dailyStudy, ratings, recordsFor, types } from './study.js';
import { modeLabels, ratingLabels, titles, typeLabels, units } from './study-labels.js';

const dateFormat = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'long' });

function renderWeek(today, logs) {
  const start = weekStart(today);
  const studyDays = new Set(logs.map(log => log.day));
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

export function bindDashboard(materials, isAchievementsVisible) {
  const renderCharts = bindAchievementCharts($('achievement-chart'), $('weekly-chart'));
  const renderShare = bindShare($('achievement-share'), isAchievementsVisible);

  function home(data, now) {
    const totals = summarizeAchievements(data, now);
    $('study-day').dateTime = totals.day;
    $('study-day').textContent = dateFormat.format(now);
    renderSummary($('home-achievements'), totals);
    $('home-answer-totals').replaceChildren(...types.map(type =>
      metric(`${typeLabels[type]}の累計解答数`, totals[type].answers, '回', type),
    ));
    renderWeek(totals.day, data.review_logs);
    for (const type of types) {
      const records = recordsFor(materials, data, type, now);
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

  async function achievements(data, now, isCurrent) {
    const totals = summarizeAchievements(data, now, materials);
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
    await renderShare(totals, isCurrent);
  }

  function dashboard(data, now) {
    const totals = summarizeAchievements(data, now, materials);
    renderSummary($('dashboard-achievements'), totals);
    const panels = types.map(type => {
      const { cards, logs, today, available } = recordsFor(materials, data, type, now);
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

  return { home, dashboard, achievements };
}

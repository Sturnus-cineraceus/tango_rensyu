import { dayOffset, weekStart } from './achievements.js';
import { formatNumber } from './format.js';
import { types } from './study.js';

const dayLength = 86_400_000;
const isoDay = date => date.toISOString().slice(0, 10);

export function cumulativeRange({ series, day }, months) {
  const end = series.findLastIndex(point => point.day <= day);
  if (end < 1) return [];
  const points = series.slice(0, end + 1);
  if (!months) return points;

  const date = new Date(day);
  const monthDay = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - months);
  const lastDayOfMonth = new Date(date);
  lastDayOfMonth.setUTCMonth(date.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(monthDay, lastDayOfMonth.getUTCDate()));
  const start = isoDay(date);
  const first = points.findIndex(point => point.day >= start);
  if (first === 0) return points;
  if (points[first].day === start) return points.slice(first);
  return [{ ...points[first - 1], day: start }, ...points.slice(first)];
}

export function weeklyMastery({ series, day }) {
  const firstWeek = dayOffset(weekStart(day), -49);
  const rows = Array.from({ length: 8 }, (_, index) => {
    const start = dayOffset(firstWeek, index * 7);
    const end = dayOffset(start, 6);
    return { day: start, end: end < day ? end : day, word: 0, sentence: 0, grammar: 0 };
  });
  for (let index = 1; index < series.length; index++) {
    const point = series[index];
    if (point.day < firstWeek) continue;
    if (point.day > day) break;
    const week = Math.floor((Date.parse(point.day) - Date.parse(firstWeek)) / (7 * dayLength));
    for (const type of types) rows[week][type] += point[type] - series[index - 1][type];
  }
  return rows;
}

const shortDay = day => day.slice(5).split('-').map(Number).join('/');
const describe = row => `${row.day}${row.end ? `〜${row.end}` : ''}　単語 ${formatNumber(row.word)}語 / 英文 ${formatNumber(row.sentence)}文 / 文法 ${formatNumber(row.grammar)}問`;

function svgElement(parent, name, attrs, content) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (content !== undefined) node.textContent = content;
  parent.append(node);
  return node;
}

function chartLayout(svg, rows, width) {
  const maximum = rows.reduce((max, row) => Math.max(max, row.word, row.sentence, row.grammar), 1);
  const scale = 10 ** Math.floor(Math.log10(Math.max(1, maximum / 4)));
  const tick = [1, 2, 5, 10].find(value => value * scale >= maximum / 4) * scale;
  const top = Math.ceil(maximum / tick) * tick;
  const height = width < 450 ? 206 : 252;
  const left = Math.max(33, formatNumber(top).length * 7 + 10);
  const right = width - 10;
  const baseline = height - 28;
  const y = value => baseline - (baseline - 14) * value / top;
  svg.replaceChildren();
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const axes = svgElement(svg, 'g', { 'aria-hidden': 'true' });
  for (let value = 0; value <= top; value += tick) {
    svgElement(axes, 'line', { x1: left, x2: right, y1: y(value), y2: y(value), class: 'chart-gridline' });
    svgElement(axes, 'text', { x: left - 7, y: y(value), 'text-anchor': 'end', 'dominant-baseline': 'central' }, formatNumber(value));
  }
  return { axes, left, right, baseline, height, y };
}

function drawChart(svg, rows, width, bars) {
  const { axes, left, right, baseline, height, y } = chartLayout(svg, rows, width);
  const start = Date.parse(rows[0].day);
  const duration = Date.parse(rows.at(-1).day) - start;
  const slot = (right - left) / rows.length;
  const x = (row, index) => bars ? left + slot * (index + 0.5) :
    left + (right - left) * (Date.parse(row.day) - start) / duration;
  const positions = rows.map(x);
  const showYear = !bars && rows[0].day.slice(0, 4) !== rows.at(-1).day.slice(0, 4);
  const labelCount = width < 450 ? (showYear ? 3 : 4) : (showYear ? 5 : 6);
  const label = (date, position, anchor = 'middle') => {
    const text = showYear ? `${date.slice(0, 4)}/${shortDay(date)}` : shortDay(date);
    svgElement(axes, 'text', { x: position, y: height - 7, 'text-anchor': anchor }, text);
  };

  if (bars) {
    rows.forEach((row, index) => {
      if (width >= 450 || index % 2 === 0) label(row.day, positions[index]);
    });
    const barWidth = Math.min(24, slot * 0.24);
    rows.forEach((row, index) => {
      for (const [series, type] of types.entries()) {
        svgElement(axes, 'rect', {
          x: positions[index] + (series - 1) * (barWidth + 2) - barWidth / 2,
          y: y(row[type]), width: barWidth, height: baseline - y(row[type]),
          rx: 2, class: 'chart-bar', 'data-type': type,
        });
      }
    });
  } else {
    for (let index = 0; index < labelCount; index++) {
      const fraction = index / (labelCount - 1);
      const date = isoDay(new Date(start + Math.round(duration / dayLength * fraction) * dayLength));
      const anchor = index === 0 ? 'start' : index === labelCount - 1 ? 'end' : 'middle';
      if (index > 0 && index < labelCount - 1 && duration < (labelCount - 1) * dayLength) continue;
      label(date, left + (right - left) * fraction, anchor);
    }
    for (const type of types) {
      svgElement(axes, 'polyline', {
        points: rows.map((row, index) => `${positions[index]},${y(row[type])}`).join(' '),
        class: 'chart-line', 'data-type': type,
      });
      let previous = -Infinity;
      rows.forEach((row, index) => {
        const position = positions[index];
        if (index && index < rows.length - 1 && (position - previous < 12 || right - position < 12)) return;
        previous = position;
        svgElement(axes, 'circle', { cx: position, cy: y(row[type]), r: type === 'word' ? 3.5 : 2.75, class: 'chart-point', 'data-type': type });
      });
    }
  }
  const cursor = svgElement(svg, 'g', { 'aria-hidden': 'true' });
  return {
    positions, width,
    highlight(index) {
      const center = positions[index];
      cursor.replaceChildren();
      svgElement(cursor, 'line', { x1: center, x2: center, y1: 10, y2: baseline, class: 'chart-cursor' });
      if (!bars) {
        for (const type of types) {
          svgElement(cursor, 'circle', { cx: center, cy: y(rows[index][type]), r: type === 'word' ? 5 : 3.5, class: 'chart-point', 'data-type': type });
        }
      }
    },
  };
}

function bindPlot(panel, bars = false) {
  const plot = panel.querySelector('.chart-plot');
  const svg = plot.querySelector('svg');
  const detail = plot.querySelector('[data-chart-detail]');
  const empty = panel.querySelector('[data-chart-empty]');
  const prompt = bars ? '週を選ぶと、新規習得数を確認できます。' : '点を選ぶと、その日の累計を確認できます。';
  let rows = [];
  let selected = -1;
  let drawing;

  function draw() {
    const width = svg.clientWidth;
    if (!width || plot.hidden) return;
    drawing = drawChart(svg, rows, width, bars);
    if (selected >= 0) drawing.highlight(selected);
  }

  function select(index) {
    if (!drawing || index === selected) return;
    selected = index;
    drawing.highlight(index);
    detail.textContent = describe(rows[index]);
  }

  function selectPointer(event) {
    if (!drawing) return;
    const bounds = svg.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * drawing.width / bounds.width;
    const index = drawing.positions.findIndex((position, i, all) => i === all.length - 1 ||
      x <= (position + all[i + 1]) / 2);
    select(index);
  }

  svg.setAttribute('tabindex', '0');
  svg.addEventListener('pointermove', event => {
    if (event.pointerType === 'mouse') selectPointer(event);
  });
  svg.addEventListener('pointerup', selectPointer);
  svg.addEventListener('focus', () => {
    if (selected < 0 && rows.length) select(rows.length - 1);
  });
  svg.addEventListener('keydown', event => {
    const index = {
      ArrowLeft: Math.max(0, selected - 1),
      ArrowRight: Math.min(rows.length - 1, selected + 1),
      Home: 0,
      End: rows.length - 1,
    }[event.key];
    if (index === undefined) return;
    event.preventDefault();
    select(index);
  });
  new ResizeObserver(draw).observe(svg);

  return (points, visible) => {
    const selectedDay = rows[selected]?.day;
    rows = points;
    plot.hidden = !visible;
    empty.hidden = visible;
    selected = rows.findIndex(row => row.day === selectedDay);
    drawing = undefined;
    detail.textContent = selected >= 0 ? describe(rows[selected]) : prompt;
    draw();
  };
}

export function bindAchievementCharts(cumulativePanel, weeklyPanel) {
  const cumulative = bindPlot(cumulativePanel);
  const weekly = bindPlot(weeklyPanel, true);
  const period = cumulativePanel.querySelector('.period');
  const unknown = cumulativePanel.querySelector('[data-chart-unknown]');
  let totals;
  let months = Number(period.querySelector('[aria-pressed="true"]').dataset.months);

  function renderCumulative() {
    const rows = cumulativeRange(totals, months);
    period.hidden = !rows.length;
    cumulative(rows, rows.length > 0);
  }

  period.addEventListener('click', event => {
    const button = event.target.closest('[data-months]');
    if (!button) return;
    months = Number(button.dataset.months);
    for (const option of period.querySelectorAll('button')) option.setAttribute('aria-pressed', option === button);
    renderCumulative();
  });

  return summary => {
    totals = summary;
    const { word, sentence, grammar } = totals;
    unknown.hidden = word.undated + sentence.undated + grammar.undated === 0;
    unknown.textContent = `初回習得日が不明な単語 ${formatNumber(word.undated)}語、英文 ${formatNumber(sentence.undated)}文、文法 ${formatNumber(grammar.undated)}問はグラフの集計対象外です。`;
    renderCumulative();
    const weeks = weeklyMastery(totals);
    weekly(weeks, weeks.some(row => row.word || row.sentence || row.grammar));
  };
}

import { formatNumber } from './share.js';

export function renderChart(panel, { series, day, word, sentence }) {
  const empty = panel.querySelector('[data-chart-empty]');
  const plot = panel.querySelector('[data-chart-plot]');
  const unknown = panel.querySelector('[data-chart-unknown]');
  empty.hidden = series.length > 0;
  plot.hidden = !empty.hidden;
  unknown.hidden = word.undated + sentence.undated === 0;
  unknown.textContent = `初回習得日が不明な単語 ${formatNumber(word.undated)} 語、英文 ${formatNumber(sentence.undated)} 文はグラフの集計対象外です。`;
  if (!series.length) return;

  const start = series[0].day;
  const end = series.at(-1);
  const maximum = Math.max(end.word, end.sentence);
  const tick = Math.ceil(maximum / 2);
  const top = tick * 2;
  panel.querySelector('[data-chart-start]').textContent = start;
  panel.querySelector('[data-chart-end]').textContent = end.day;
  panel.querySelector('[data-chart-top]').textContent = formatNumber(top);
  panel.querySelector('[data-chart-middle]').textContent = formatNumber(tick);
  const canvas = plot.querySelector('canvas');
  const width = canvas.width - 12;
  const height = canvas.height - 12;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const last = [...series].reverse().find(point => point.day <= day);
  canvas.setAttribute('aria-label', `${start}から${end.day}までの累計習得数。${day}時点で単語${formatNumber(last.word)}語、英文${formatNumber(last.sentence)}文。`);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate(6, 6);
  ctx.strokeStyle = '#cdd9e1';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (const y of [0, height / 2, height]) {
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();
  const from = Date.parse(start);
  const duration = Date.parse(end.day) - from;
  for (const [type, color, dash] of [['word', '#14584f', []], ['sentence', '#285686', [14, 9]]]) {
    ctx.beginPath();
    ctx.lineWidth = 5;
    ctx.strokeStyle = color;
    ctx.setLineDash(dash);
    ctx.moveTo(0, height);
    let previous = height;
    for (const point of series) {
      const x = width * (Date.parse(point.day) - from) / duration;
      const y = height * (1 - point[type] / top);
      ctx.lineTo(x, previous);
      ctx.lineTo(x, y);
      previous = y;
    }
    ctx.stroke();
  }
  ctx.restore();
}

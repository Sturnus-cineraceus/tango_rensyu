import { formatNumber } from './format.js';

const appName = '単語練習';
const heading = '英語学習の積み重ね';

export function shareText({ word, sentence, grammar, answers, streak, day }) {
  return [
    heading, '',
    `習得単語数：${formatNumber(word.total)}語`,
    `習得英文数：${formatNumber(sentence.total)}文`,
    `習得文法問題数：${formatNumber(grammar.total)}問`,
    `累計解答数：${formatNumber(answers)}回`,
    `連続学習：${formatNumber(streak)}日`, '',
    `${appName} ｜ ${day} 集計`,
  ].join('\n');
}

function shareImage({ word, sentence, grammar, answers, streak, day }) {
  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = 630;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  const theme = getComputedStyle(document.documentElement);
  const color = name => theme.getPropertyValue(name).trim();

  function label(text, x, y, size, color, weight = 700, maxWidth = 1080) {
    ctx.fillStyle = color;
    ctx.font = `${weight} ${size}px ${theme.fontFamily}`;
    ctx.fillText(text, x, y, maxWidth);
  }

  ctx.fillStyle = color('--background');
  ctx.fillRect(0, 0, 1200, 630);
  label(heading, 60, 113, 59, color('--ink'));

  for (const [x, title, value, unit, type] of [
    [60, '累計習得単語数', word.total, '語', 'word'],
    [426, '累計習得英文数', sentence.total, '文', 'sentence'],
    [792, '累計習得文法問題数', grammar.total, '問', 'grammar'],
  ]) {
    ctx.fillStyle = color(`--${type}-tint`);
    ctx.beginPath();
    ctx.roundRect(x, 165, 348, 276, 24);
    ctx.fill();
    label(title, x + 36, 236, 29, color('--ink'));
    label(`${formatNumber(value)} ${unit}`, x + 36, 377, 88, color(`--${type}`), 800, 276);
  }
  label(`累計解答 ${formatNumber(answers)}回`, 60, 517, 40, color('--ink'), 700, 510);
  label(`連続学習 ${formatNumber(streak)}日`, 612, 517, 40, color('--ink'), 700, 528);
  label(`${appName} ｜ ${day} 集計`, 60, 583, 33, color('--muted'), 600);
  return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
}

export function bindShare(panel, isVisible) {
  const preview = panel.querySelector('img');
  const download = panel.querySelector('[download]');
  const xLink = panel.querySelector('[data-x-share]');
  const copy = panel.querySelector('[data-copy]');
  const share = panel.querySelector('[data-share]');
  const post = panel.querySelector('textarea');
  const status = panel.querySelector('[role="status"]');
  let imageUrl;
  let file;
  let rendered = 0;

  copy.addEventListener('click', async () => {
    if (!isVisible()) return;
    const generation = rendered;
    try {
      await navigator.clipboard.writeText(post.value);
      if (isVisible() && generation === rendered) status.textContent = '投稿文をコピーしました。';
    } catch {
      if (!isVisible() || generation !== rendered) return;
      post.closest('details').open = true;
      post.focus();
      post.select();
      status.textContent = '選択した投稿文をブラウザのメニューやキーボードでコピーできます。';
    }
  });

  share.addEventListener('click', async () => {
    if (!isVisible()) return;
    const generation = rendered;
    const payload = { text: post.value };
    if (file && navigator.canShare?.({ files: [file] })) payload.files = [file];
    try {
      await navigator.share(payload);
    } catch (error) {
      if (isVisible() && generation === rendered && error.name !== 'AbortError') {
        status.textContent = '共有できませんでした。画像の保存や投稿文のコピーをお試しください。';
      }
    }
  });

  return async (totals, isCurrent) => {
    rendered++;
    post.value = shareText(totals);
    xLink.href = 'https://twitter.com/intent/tweet?' + new URLSearchParams({ text: post.value });
    share.hidden = typeof navigator.share !== 'function';
    file = undefined;
    status.textContent = '';
    download.hidden = preview.hidden = true;
    if (imageUrl) {
      URL.revokeObjectURL(imageUrl);
      imageUrl = undefined;
    }
    try {
      const blob = await shareImage(totals);
      if (!isCurrent()) return;
      if (!blob) throw new Error();
      file = new File([blob], `tango-achievements-${totals.day}.png`, { type: 'image/png' });
      imageUrl = URL.createObjectURL(file);
      preview.src = download.href = imageUrl;
      preview.alt = post.value.replaceAll('\n', ' ').replace(/ +/g, ' ');
      download.download = file.name;
      download.hidden = preview.hidden = false;
    } catch {
      if (isCurrent()) status.textContent = '共有画像を作成できませんでした。投稿文を共有できます。';
    }
  };
}

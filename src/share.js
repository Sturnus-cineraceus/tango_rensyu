const appName = '単語練習';
const heading = '英語学習の積み重ね';
export const formatNumber = value => value.toLocaleString('ja-JP');

export function shareText({ word, sentence, answers, streak, day }) {
  return [
    heading, '',
    `習得単語数：${formatNumber(word.total)}語`,
    `習得英文数：${formatNumber(sentence.total)}文`,
    `累計解答数：${formatNumber(answers)}回`,
    `連続学習：${formatNumber(streak)}日`, '',
    `${appName} ｜ ${day} 集計`,
  ].join('\n');
}

function shareImage({ word, sentence, answers, streak, day }) {
  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = 630;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);

  function label(text, x, y, size, color, weight = 700, maxWidth = 1080) {
    ctx.fillStyle = color;
    ctx.font = `${weight} ${size}px system-ui, "Yu Gothic", Meiryo, sans-serif`;
    ctx.fillText(text, x, y, maxWidth);
  }

  const background = ctx.createLinearGradient(0, 0, 1200, 630);
  background.addColorStop(0, '#172e40');
  background.addColorStop(1, '#14584f');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, 1200, 630);
  label(heading, 60, 113, 59, '#ffffff');

  for (const [x, title, value, unit] of [
    [60, '累計習得単語数', word.total, '語'],
    [612, '累計習得英文数', sentence.total, '文'],
  ]) {
    ctx.fillStyle = x === 60 ? '#e4f4eb' : '#e8f0fc';
    ctx.beginPath();
    ctx.roundRect(x, 165, 528, 276, 24);
    ctx.fill();
    label(title, x + 36, 236, 39, '#182a3a');
    label(`${formatNumber(value)} ${unit}`, x + 36, 377, 112, '#172e40', 800, 456);
  }
  label(`累計解答 ${formatNumber(answers)}回`, 60, 517, 40, '#ffffff', 700, 510);
  label(`連続学習 ${formatNumber(streak)}日`, 612, 517, 40, '#ffffff', 700, 528);
  label(`${appName} ｜ ${day} 集計`, 60, 583, 33, '#d5eeeb', 600);
  return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
}

export function bindShare(panel) {
  const preview = panel.querySelector('img');
  const download = panel.querySelector('[download]');
  const xLink = panel.querySelector('[data-x-share]');
  const copy = panel.querySelector('[data-copy]');
  const share = panel.querySelector('[data-share]');
  const post = panel.querySelector('textarea');
  const status = panel.querySelector('[role="status"]');
  let imageUrl;
  let file;

  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(post.value);
      status.textContent = '投稿文をコピーしました。';
    } catch {
      post.closest('details').open = true;
      post.focus();
      post.select();
      status.textContent = '選択した投稿文をブラウザのメニューやキーボードでコピーできます。';
    }
  });

  share.addEventListener('click', async () => {
    const payload = { text: post.value };
    if (file && navigator.canShare?.({ files: [file] })) payload.files = [file];
    try {
      await navigator.share(payload);
    } catch (error) {
      if (error.name !== 'AbortError') status.textContent = '共有できませんでした。画像の保存や投稿文のコピーをお試しください。';
    }
  });

  return async totals => {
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
      if (!blob) throw new Error();
      file = new File([blob], `tango-achievements-${totals.day}.png`, { type: 'image/png' });
      imageUrl = URL.createObjectURL(file);
      preview.src = download.href = imageUrl;
      preview.alt = post.value.replaceAll('\n', ' ').replace(/ +/g, ' ');
      download.download = file.name;
      download.hidden = preview.hidden = false;
    } catch {
      status.textContent = '共有画像を作成できませんでした。投稿文を共有できます。';
    }
  };
}

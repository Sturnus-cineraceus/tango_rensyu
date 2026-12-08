import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const wordsFile = new URL('../data/words.json', import.meta.url);
const stagingDirectory = new URL('../tmp/', import.meta.url);
const stagingFile = new URL('edit-verbs.pending', stagingDirectory);
const usage = [
  'node scripts/edit_verbs.mjs extract [--offset 開始位置] [--count 件数]',
  'node scripts/edit_verbs.mjs count',
  'node scripts/edit_verbs.mjs update 修正用TSV',
].join('\n');

function readCards(source) {
  const cards = JSON.parse(source);
  if (!Array.isArray(cards) || !cards.every(card =>
    ['word', 'pos', 'meaning'].every(field => typeof card?.[field] === 'string'))) {
    throw new Error('単語教材は word、pos、meaning が文字列のカードのJSON配列で指定してください。');
  }
  return cards;
}

function tsvLine(fields) {
  if (fields.some(field => /[\t\r\n]/.test(field))) {
    throw new Error(`TSVに出力できないタブまたは改行があります (${fields[0]})。`);
  }
  return fields.join('\t');
}

function key(word, pos) {
  return JSON.stringify([word, pos]);
}

function buildUpdates(cards, source) {
  const indices = new Map();
  for (const [index, { word, pos }] of cards.entries()) {
    const cardKey = key(word, pos);
    indices.set(cardKey, indices.has(cardKey) ? -1 : index);
  }

  const content = source.replace(/^\uFEFF/, '').replace(/\r?\n$/, '');
  const updates = new Map();
  const seen = new Set();
  for (const [lineIndex, line] of (content ? content.split(/\r?\n/) : []).entries()) {
    const fields = line.split('\t');
    const [word, pos, meaning] = fields;
    const location = `TSVの${lineIndex + 1}行目`;
    if (fields.length !== 3 || fields.some(field => !field.trim() || field.includes('\r'))) {
      throw new Error(`${location}: 見出し語・品詞・和訳の3列が必要です。`);
    }
    if (pos !== 'VERB') throw new Error(`${location}: 品詞はVERBを指定してください。`);
    const index = indices.get(key(word, pos));
    if (index === undefined) throw new Error(`${location}: ${word} に一致するカードがありません。`);
    if (index === -1) throw new Error(`${location}: ${word} に一致するカードが複数あります。`);
    if (seen.has(index)) throw new Error(`${location}: ${word} が入力内で重複しています。`);
    seen.add(index);
    if (cards[index].meaning !== meaning) updates.set(index, meaning);
  }
  return updates;
}

function replaceMeanings(source, cards, updates) {
  // 和訳の文字列トークンだけを置き換え、空白や改行を保持する。
  let index = 0;
  const result = source.replace(/("meaning"\s*:\s*)("(?:[^"\\]|\\.)*")/g, (match, prefix) => {
    const replacement = updates.get(index++);
    return replacement === undefined ? match : prefix + JSON.stringify(replacement);
  });
  const expected = cards.map((card, index) =>
    updates.has(index) ? { ...card, meaning: updates.get(index) } : card);
  if (index !== cards.length || !isDeepStrictEqual(readCards(result), expected)) {
    throw new Error('和訳だけを置き換えられるJSON形式ではありません。');
  }
  return result;
}

async function update(input) {
  const tsv = await readFile(input, 'utf8');
  await mkdir(stagingDirectory, { recursive: true });
  const staging = await open(stagingFile, 'wx').catch(error => {
    if (error.code === 'EEXIST') {
      throw new Error('別の更新が実行中か、tmp/edit-verbs.pending が残っています。');
    }
    throw error;
  });
  let replaced = false;
  try {
    let count;
    try {
      const source = await readFile(wordsFile, 'utf8');
      const cards = readCards(source);
      const updates = buildUpdates(cards, tsv);
      count = updates.size;
      if (count) await staging.writeFile(replaceMeanings(source, cards, updates), 'utf8');
    } finally {
      await staging.close();
    }
    if (count) {
      await rename(stagingFile, wordsFile);
      replaced = true;
    }
    console.log(`和訳を${count}件更新しました。`);
  } finally {
    if (!replaced) await rm(stagingFile, { force: true });
  }
}

function integerArgument(value, minimum) {
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < minimum) {
    throw new Error(`引数には${minimum}以上の整数を指定してください。`);
  }
  return number;
}

async function main([command, ...args]) {
  if (command === '--help' && !args.length) return console.log(usage);
  if (command === 'update' && args.length === 1) return update(args[0]);
  if (command !== 'extract' && !(command === 'count' && !args.length)) throw new Error(usage);

  const { values } = parseArgs({
    args,
    options: {
      offset: { type: 'string', default: '0' },
      count: { type: 'string', default: '100' },
    },
  });
  const offset = integerArgument(values.offset, 0);
  const count = integerArgument(values.count, 1);
  const verbs = readCards(await readFile(wordsFile, 'utf8')).filter(card => card.pos === 'VERB');
  if (command === 'count') return console.log(verbs.length);
  const lines = verbs.slice(offset, offset + count)
    .map(({ word, pos, meaning }) => tsvLine([word, pos, meaning]));
  if (lines.length) console.log(lines.join('\n'));
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

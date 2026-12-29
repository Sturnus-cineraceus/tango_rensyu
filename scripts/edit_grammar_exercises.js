import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { answers, tokens, validateExercise } from '../src/grammar.js';
import { validateMaterials } from '../src/materials.js';

const file = new URL('../data/sentences.json', import.meta.url);
const read = path => readFile(path, 'utf8');
const json = value => JSON.stringify(value, null, 2) + '\n';

function compile(card, draft) {
  if (!card) throw new Error('英文IDが存在しません。');
  if (card.grammar_exercise) throw new Error('登録済みです。');
  if (draft.sentence !== card.sentence) throw new Error('原文が一致しません。');
  const { focus_tag, difficulty, blanks, distractors, explanation } = draft;
  const words = tokens(card.sentence);
  const ranges = blanks.map(({ word, occurrence }) => {
    const matches = words.filter(token => token.text === word);
    const index = occurrence === undefined && matches.length === 1 ? 1 : occurrence;
    if (!Number.isInteger(index) || !matches[index - 1]) throw new Error('単語または出現番号が不正です: ' + word);
    const { start, end } = matches[index - 1];
    return { start, end };
  });
  const exercise = { focus_tag, difficulty, blanks: ranges, distractors, explanation };
  const candidate = { ...card, grammar_exercise: exercise };
  validateExercise(candidate);
  let restored = card.sentence;
  for (let i = ranges.length - 1; i >= 0; i--) {
    const { start, end } = ranges[i];
    restored = restored.slice(0, start) + blanks[i].word + restored.slice(end);
  }
  if (restored !== card.sentence) throw new Error('原文を復元できません。');
  console.log(card.id, focus_tag, difficulty, answers(candidate).join(' / '));
  return exercise;
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options:
    Object.fromEntries(['input', 'output', 'count', 'tag', 'offset'].map(key => [key, { type: 'string' }])) });
  const [command] = positionals;
  if (positionals.length !== 1) throw new Error('コマンドを1つ指定してください。');
  const source = await read(file);
  const cards = JSON.parse(source);
  const words = JSON.parse(await read(new URL('words.json', file)));
  const { grammar } = validateMaterials(words, cards);
  if (command === 'stats') {
    const counts = key => Object.fromEntries(Object.entries(Object.groupBy(grammar, c => c.grammar_exercise[key]))
      .map(([name, list]) => [name, list.length]));
    console.log(json({ total: cards.length, registered: grammar.length, remaining: cards.length - grammar.length,
      difficulty: counts('difficulty'), focus_tag: counts('focus_tag') }));
    return;
  }
  if (command === 'extract') {
    const count = Number(values.count ?? 10);
    const offset = Number(values.offset ?? 0);
    if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(offset) || offset < 0) {
      throw new Error('件数または開始位置が不正です。');
    }
    const result = cards.filter(c => !c.grammar_exercise && (!values.tag || c.grammar_tags.includes(values.tag)))
      .slice(offset, offset + count).map(({ id, sentence, translation, grammar_tags, grammar }) =>
        ({ id, sentence, translation, grammar_tags, grammar }));
    if (!values.output) return process.stdout.write(json(result));
    await mkdir(dirname(values.output), { recursive: true });
    await writeFile(values.output, json(result), { flag: 'wx' });
    return;
  }
  if (!['validate', 'apply'].includes(command) || !values.input) throw new Error('validate / apply には --input が必要です。');
  const drafts = JSON.parse((await read(values.input)).replace(/^\uFEFF/, ''));
  if (!Array.isArray(drafts) || !drafts.length) throw new Error('問題の配列が必要です。');
  const byId = new Map(cards.map(c => [c.id, c]));
  const seen = new Set();
  for (const draft of drafts) {
    const id = draft?.id;
    if (seen.has(id)) throw new Error('英文IDの重複: ' + id);
    seen.add(id);
    const card = byId.get(id);
    try {
      const exercise = compile(card, draft);
      card.grammar_exercise = exercise;
    } catch (error) {
      throw new Error(id + ' … ' + error.message);
    }
  }
  validateMaterials(words, cards);
  if (command === 'apply') {
    const pending = new URL('../tmp/edit-grammar.pending', file);
    await mkdir(new URL('.', pending), { recursive: true });
    await writeFile(pending, json(cards).replaceAll('\n', source.includes('\r\n') ? '\r\n' : '\n'), { flag: 'wx' });
    try {
      if (source !== await read(file)) throw new Error('教材が変更されました。');
      await rename(pending, file);
    } finally {
      await rm(pending, { force: true });
    }
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

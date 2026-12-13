import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { validateMaterials } from '../src/materials.js';
import { shuffledCards } from '../src/study.js';

const wordsFile = new URL('../data/words.json', import.meta.url);
const sentencesFile = new URL('../data/sentences.json', import.meta.url);
const stagingDirectory = new URL('../tmp/', import.meta.url);
const stagingFile = new URL('edit-sentences.pending', stagingDirectory);
// src/app.js の tagLabels に登録されているタグ。
const grammarTags = new Set([
  'complement', 'concession', 'condition', 'comparison', 'embedded_question',
  'free_relative', 'infinitive', 'inversion', 'participial_clause', 'past_perfect',
  'relative_clause', 'that_clause', 'verb_pattern',
]);

const usage = [
  'node scripts/edit_sentences.js extract [--count 件数] [--output ファイル]',
  'node scripts/edit_sentences.js lookup 見出し語 [見出し語 ...]',
  'node scripts/edit_sentences.js match "英文"',
  'node scripts/edit_sentences.js match --input 下書きJSON [--output 候補JSON]',
  'node scripts/edit_sentences.js apply --input 下書きJSON --output 追加用JSON [--review 判断JSON]',
  'node scripts/edit_sentences.js append 追加用JSON',
  'node scripts/edit_sentences.js stats',
].join('\n');

function jsonArray(source, name) {
  const data = JSON.parse(source);
  if (!Array.isArray(data)) throw new Error(`${name} はJSON配列で指定してください。`);
  return data;
}

function generationFields({ id, word, pos, meaning }) {
  return { id, word, pos, meaning };
}

function headwordKey(word) {
  return word.trim().toLowerCase();
}

function coverage(words, sentences) {
  const usedIds = new Set(sentences.flatMap(card => card.word_ids));
  const priority = words.filter(word => word.priority === true);
  const unused = priority.filter(word => !usedIds.has(word.id));
  return { priorityCount: priority.length, unused };
}

// validateMaterials と同じ語列比較を使い、アプリで重複になる追加を防ぐ。
function sentenceKey(sentence) {
  return (sentence.toLowerCase().match(/[a-z]+/g) ?? []).join(' ');
}

function validateEntries(words, sentences, entries) {
  const seen = new Set(sentences.map(card => sentenceKey(card.sentence)));
  const errors = [];
  for (const [index, entry] of entries.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.hasOwn(entry, 'id')) {
      errors.push(`追加用JSONの ${index + 1} 件目: 各項目は id を含まない英文オブジェクトで指定してください。`);
    }
  }
  if (errors.length) throw new Error(errors.join('\n'));

  // 既存の検証を一括実行し、単語教材の検証とID索引の構築を一度にまとめる。
  try {
    validateMaterials(words, entries.map((entry, index) => ({ ...entry, id: `draft-${index + 1}` })));
  } catch (error) {
    throw new Error(error.message.replace(/^draft-(\d+) … /, '追加用JSONの $1 件目: '));
  }

  for (const [index, entry] of entries.entries()) {
    try {
      if (entry.level !== 'university_entrance') {
        throw new Error('level は university_entrance を指定してください。');
      }
      for (const tag of entry.grammar_tags) {
        if (!grammarTags.has(tag)) throw new Error(`未定義の文法タグです (${tag})。`);
      }
      for (const { point } of entry.grammar) {
        if (!entry.sentence.toLowerCase().includes(point.toLowerCase())) {
          throw new Error(`文法解説の point が原文にありません (${point})。`);
        }
      }
      const key = sentenceKey(entry.sentence);
      if (seen.has(key)) throw new Error('同じ英文があります。');
      seen.add(key);
    } catch (error) {
      errors.push(`追加用JSONの ${index + 1} 件目: ${error.message}`);
    }
  }
  if (errors.length) throw new Error(errors.join('\n'));
}

async function outputJson(value, output) {
  const result = JSON.stringify(value, null, 2) + '\n';
  if (output === undefined) {
    process.stdout.write(result);
    return;
  }
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, result, { flag: 'wx' });
}

async function runTagCommand(command, args, words) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    input: { type: 'string' },
    output: { type: 'string' },
    ...(command === 'apply' && { review: { type: 'string' } }),
  } });
  const { input, output, review } = values;
  const directMatch = command === 'match' && input === undefined;
  if (positionals.length !== Number(directMatch) || (command === 'apply' && (!input || !output))) {
    throw new Error(usage);
  }

  const drafts = input === undefined ? [{ sentence: positionals[0] }]
    : jsonArray(await readFile(input, 'utf8'), '下書きJSON');
  const { createWordIndex, matchDrafts, applyTags } = await import('./sentence-tools/match.mjs').catch(error => {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      throw new Error('npm ci --prefix scripts/sentence-tools で英文タグ用の依存関係をインストールしてください。');
    }
    throw error;
  });
  const index = createWordIndex(words);
  if (command === 'match') {
    await outputJson(matchDrafts(drafts, index), output);
    return;
  }
  const reviews = review === undefined ? [] : jsonArray(await readFile(review, 'utf8'), '判断JSON');
  const entries = applyTags(drafts, reviews, index);
  validateEntries(words, [], entries);
  await outputJson(entries, output);
}

function numberEntries(sentences, entries) {
  const ids = new Set(sentences.map(card => card.id));
  let lastNumber = 0n;
  for (const id of ids) {
    if (!/^s\d+$/.test(id)) continue;
    const number = BigInt(id.slice(1));
    if (number > lastNumber) lastNumber = number;
  }
  return entries.map(entry => {
    const id = `s${String(++lastNumber).padStart(6, '0')}`;
    if (ids.has(id)) throw new Error(`英文IDが重複しています (${id})。`);
    ids.add(id);
    return { id, ...entry };
  });
}

function appendToArray(source, hasEntries, additions) {
  const closingBracket = source.lastIndexOf(']');
  const endOfEntries = source.slice(0, closingBracket).trimEnd().length;
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const indent = source.match(/^\s*\[\r?\n([ \t]+)\{/)?.[1] ?? '  ';
  const records = additions.map(entry =>
    JSON.stringify(entry, null, indent).split('\n').map(line => indent + line).join(newline));
  const closing = source.slice(endOfEntries);
  return source.slice(0, endOfEntries) + (hasEntries ? ',' : '') + newline +
    records.join(',' + newline) + (/^\r?\n/.test(closing) ? '' : newline) + closing;
}

async function append(words, input) {
  const entries = jsonArray(await readFile(input, 'utf8'), '追加用JSON');
  if (!entries.length) throw new Error('追加用JSONに英文がありません。');

  await mkdir(stagingDirectory, { recursive: true });
  // 排他的に作る一時ファイルで、同時実行による採番の競合を防ぐ。
  const staging = await open(stagingFile, 'wx').catch(error => {
    if (error.code === 'EEXIST') {
      throw new Error('別の追加処理が実行中か、tmp/edit-sentences.pending が残っています。');
    }
    throw error;
  });
  let replaced = false;
  try {
    let additions;
    try {
      const source = await readFile(sentencesFile, 'utf8');
      const sentences = jsonArray(source, '英文教材');
      validateEntries(words, sentences, entries);
      additions = numberEntries(sentences, entries);
      await staging.writeFile(appendToArray(source, sentences.length > 0, additions), 'utf8');
    } finally {
      await staging.close();
    }
    await rename(stagingFile, sentencesFile);
    replaced = true;
    console.log(`${additions.length} 件追加しました (${additions.map(card => card.id).join(', ')})。`);
  } finally {
    if (!replaced) await rm(stagingFile, { force: true });
  }
}

async function main([command, ...args]) {
  if (command === '--help' && !args.length) {
    console.log(usage);
    return;
  }
  const validArguments = {
    lookup: args.length > 0,
    match: args.length > 0,
    apply: args.length > 0,
    append: args.length === 1,
    extract: true,
    stats: args.length === 0,
  };
  if (!Object.hasOwn(validArguments, command) || !validArguments[command]) throw new Error(usage);

  const words = jsonArray(await readFile(wordsFile, 'utf8'), '単語教材');
  if (command === 'match' || command === 'apply') {
    await runTagCommand(command, args, words);
    return;
  }
  if (command === 'lookup') {
    const queries = new Set(args.map(headwordKey));
    const matches = words.filter(word => queries.has(headwordKey(word.word)))
      .map(word => ({ ...generationFields(word), priority: word.priority }));
    console.log(JSON.stringify(matches, null, 2));
    return;
  }
  if (command === 'append') {
    await append(words, args[0]);
    return;
  }

  const sentences = jsonArray(await readFile(sentencesFile, 'utf8'), '英文教材');
  const { priorityCount, unused } = coverage(words, sentences);
  if (command === 'stats') {
    const used = priorityCount - unused.length;
    console.log(JSON.stringify({
      words: words.length,
      priorityWords: priorityCount,
      usedPriorityWords: used,
      unusedPriorityWords: unused.length,
      priorityCoveragePercent: priorityCount ? (used / priorityCount) * 100 : null,
      sentences: sentences.length,
    }, null, 2));
    return;
  }

  const { values } = parseArgs({ args, options: {
    count: { type: 'string', default: '10' },
    output: { type: 'string' },
  } });
  const count = Number(values.count);
  if (!/^\d+$/.test(values.count) || !Number.isSafeInteger(count) || count < 1) {
    throw new Error('--count は正の整数で指定してください。');
  }
  const selected = shuffledCards(unused).slice(0, count).map(generationFields);
  await outputJson(selected, values.output);
  if (selected.length === 0) console.error('優先学習単語の網羅が完了しました。');
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

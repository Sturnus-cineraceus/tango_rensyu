import { validateExercise } from './grammar.js';

const isText = value => typeof value === 'string' && value.trim().length > 0;
const roles = ['S', 'V', 'O', 'C', 'M'];

function uniqueIds(cards, name) {
  if (!Array.isArray(cards)) throw new Error(`${name}は配列で指定してください。`);
  const byId = new Map();
  for (const card of cards) {
    if (!card || !isText(card.id) || byId.has(card.id)) {
      throw new Error(`${name}に空または重複したIDがあります。`);
    }
    byId.set(card.id, card);
  }
  return byId;
}

function validateStructure(card) {
  const nodesById = new Map();
  const references = [];
  function visit(nodes, start, end) {
    if (!Array.isArray(nodes) || nodes.length === 0) throw new Error('構文ノードがありません。');
    let previousEnd = start;
    for (const node of nodes) {
      if (!node || !roles.includes(node.role) || !isText(node.label) ||
          !Number.isInteger(node.start) || !Number.isInteger(node.end) ||
          node.start < previousEnd || node.end > end || node.start >= node.end ||
          !isText(card.sentence.slice(node.start, node.end))) {
        throw new Error('構文の役割または原文範囲が不正です。');
      }
      previousEnd = node.end;
      if (node.translation !== undefined && node.translation !== null && !isText(node.translation)) {
        throw new Error('構文ノードの部分和訳は空白以外を含む文字列または null で指定してください。');
      }
      if (node.id !== undefined) {
        if (!isText(node.id) || nodesById.has(node.id)) throw new Error('構文ノードのIDが不正です。');
        nodesById.set(node.id, node);
      }
      if (node.modifies !== undefined) references.push(node);
      if (node.children !== undefined) visit(node.children, node.start, node.end);
    }
  }
  visit(card.structure, 0, card.sentence.length);
  for (const node of references) {
    const target = nodesById.get(node.modifies);
    if (!target || target === node) throw new Error('構文ノードの修飾先が不正です。');
  }
}

export function validateMaterials(words, sentences) {
  const allWordsById = uniqueIds(words, '単語教材');
  uniqueIds(sentences, '英文教材');
  for (const word of words) {
    if (!isText(word.word) || !isText(word.pos) || !isText(word.meaning) ||
        typeof word.duplicate !== 'boolean' || typeof word.priority !== 'boolean' ||
        !Number.isFinite(word.score)) {
      throw new Error(`${word.id} の単語データが不正です。`);
    }
  }

  const seen = new Set();
  for (const card of sentences) {
    try {
      if (!isText(card.sentence) || !isText(card.translation) || !isText(card.level) ||
          !Array.isArray(card.word_ids) || card.word_ids.length === 0 ||
          new Set(card.word_ids).size !== card.word_ids.length ||
          !Array.isArray(card.grammar) || card.grammar.length === 0 ||
          !card.grammar.every(item => item && isText(item.point) && isText(item.description)) ||
          !Array.isArray(card.grammar_tags) || card.grammar_tags.length === 0 ||
          !card.grammar_tags.every(isText) || new Set(card.grammar_tags).size !== card.grammar_tags.length ||
          !isText(card.explanation)) {
        throw new Error('英文データの必須項目が不正です。');
      }
      const tokens = card.sentence.toLowerCase().match(/[a-z]+/g) ?? [];
      const normalized = tokens.join(' ');
      if (seen.has(normalized)) throw new Error('同じ英文があります。');
      seen.add(normalized);
      const forms = card.word_forms;
      if (forms !== undefined && (!forms || typeof forms !== 'object' || Array.isArray(forms) ||
          Object.entries(forms).some(([id, form]) => !card.word_ids.includes(id) || !isText(form)))) {
        throw new Error('対象単語の出現形は word_ids に含まれるIDごとに指定してください。');
      }
      for (const id of card.word_ids) {
        const word = allWordsById.get(id);
        const form = forms && Object.hasOwn(forms, id) ? forms[id] : word?.word;
        const target = form?.toLowerCase().match(/[a-z]+/g);
        if (!word || !target || !` ${normalized} `.includes(` ${target.join(' ')} `)) {
          throw new Error(`対象単語 ${id} の参照または出現箇所が不正です。`);
        }
      }
      validateStructure(card);
      validateExercise(card);
    } catch (error) {
      throw new Error(`${card.id} … ${error.message}`);
    }
  }
  const word = words.filter(card => card.priority === true);
  const sentencesByWordId = new Map();
  for (const card of sentences) {
    for (const id of card.word_ids) {
      if (!sentencesByWordId.has(id)) sentencesByWordId.set(id, []);
      sentencesByWordId.get(id).push(card);
    }
  }
  return { word, sentence: sentences, grammar: sentences.filter(card => card.grammar_exercise), wordMap: new Map(word.map(card => [card.id, card])), sentencesByWordId };
}

export async function loadMaterials() {
  async function load(name) {
    const response = await fetch(new URL(`../data/${name}.json`, import.meta.url), { cache: 'no-cache' });
    if (!response.ok) throw new Error('教材を読み込めませんでした。');
    return response.json();
  }
  return validateMaterials(...await Promise.all([load('words'), load('sentences')]));
}

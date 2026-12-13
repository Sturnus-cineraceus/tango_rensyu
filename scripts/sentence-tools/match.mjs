import { createHash } from 'node:crypto';
import winkNLP from 'wink-nlp';
import model from 'wink-eng-lite-web-model';

const nlp = winkNLP(model, ['sbd', 'pos']);
const { its } = nlp;
const inflectedParts = new Set(['NOUN', 'VERB', 'AUX', 'ADJ']);
const subjectPronouns = new Set(['i', 'you', 'he', 'she', 'it', 'we', 'they']);
// 単語教材に片方の用法しかなく、推定品詞から区別しにくい語。
// that の関係詞用法と online、tomorrow の副詞用法は文脈で確認する。
const contextSensitiveHeadwords = new Set(['that', 'online', 'tomorrow']);
const normalize = text => text.toLowerCase().replaceAll('’', "'").replace(/[‐‑]/g, '-');
const lexicalTokens = text => [...text.matchAll(/[\p{L}\p{M}\p{N}]+(?:['’‐‑-][\p{L}\p{M}\p{N}]+)*/gu)];
const cardFields = ({ id, word, pos, meaning }) => ({ id, word, pos, meaning });

export function createWordIndex(words) {
  const byId = new Map();
  const headwords = new Map();
  const phrases = { next: new Map(), cards: [] };
  for (const card of words) {
    byId.set(card.id, card);
    const key = normalize(card.word.trim()).replace(/\s+/g, ' ');
    if (!headwords.has(key)) headwords.set(key, []);
    headwords.get(key).push(card);

    const parts = key.split(' ');
    if (parts.length < 2 || lexicalTokens(key).map(token => token[0]).join(' ') !== key) continue;
    let node = phrases;
    for (const part of parts) {
      if (!node.next.has(part)) node.next.set(part, { next: new Map(), cards: [] });
      node = node.next.get(part);
    }
    node.cards.push(card);
  }
  return { byId, headwords, phrases };
}

function analyzeByOffset(sentence) {
  const analyzed = new Map();
  let offset = 0;
  nlp.readDoc(sentence).tokens().each(token => {
    const form = token.out();
    offset += token.out(its.precedingSpaces).length;
    const pos = token.out(its.pos);
    const lemma = inflectedParts.has(pos) ? normalize(token.out(its.lemma)) : null;
    analyzed.set(offset, { form, pos, lemma });
    offset += form.length;
  });
  return analyzed;
}

function analyze(sentence, rawTokens) {
  const analyzed = analyzeByOffset(sentence);
  let lowercase;
  return rawTokens.map(({ 0: form, index: start }) => {
    const key = normalize(form);
    const analysis = analyzed.get(start);
    const negative = analysis?.pos === 'AUX' && analyzed.get(start + analysis.form.length);
    const negativeAux = negative?.pos === 'PART' && /^(?:not|n't)$/.test(normalize(negative.form)) &&
      form === analysis.form + negative.form;
    const { pos } = analysis?.form === form || negativeAux ? analysis : {};
    let lemma = pos ? analysis.lemma : null;
    let lemmaPos = pos;
    if (pos === 'PROPN' && /^[A-Z][a-zA-Z]+$/.test(form)) {
      // 文頭や全大文字の普通名詞は、原文の品詞を維持して候補だけ補う。
      lowercase ??= analyzeByOffset(sentence.replace(/[A-Z]/g, letter => letter.toLowerCase()));
      const alternative = lowercase.get(start);
      if (alternative?.form === key) {
        lemma = alternative.lemma;
        lemmaPos = alternative.pos;
      }
    }
    return { start, end: start + form.length, key, pos, lemma: lemma === key ? null : lemma, lemmaPos };
  });
}

function regularSForm(lemma) {
  if (/[^aeiou]y$/.test(lemma)) return lemma.slice(0, -1) + 'ies';
  return lemma + (/(?:[sxzo]|ch|sh)$/.test(lemma) ? 'es' : 's');
}

function allMatches(sentence, tokens, { headwords, phrases }) {
  const matches = [];
  for (const [start, token] of tokens.entries()) {
    const cards = [...(headwords.get(token.key) ?? [])];
    if (token.lemma) {
      const lemmaCards = headwords.get(token.lemma) ?? [];
      const sForm = token.key === regularSForm(token.lemma);
      cards.push(...lemmaCards.filter(card =>
        card.pos === token.lemmaPos ||
        (['VERB', 'AUX'].includes(token.lemmaPos) && ['VERB', 'AUX'].includes(card.pos)) ||
        (sForm && ['NOUN', 'VERB'].includes(token.lemmaPos) && ['NOUN', 'VERB'].includes(card.pos))));
    }
    if (cards.length) matches.push({ start, end: start, cards });

    let paths = [{ node: phrases, inflectedAt: -1 }];
    for (let end = start; end < tokens.length && paths.length; end++) {
      if (end > start && !/^\s+$/.test(sentence.slice(tokens[end - 1].end, tokens[end].start))) break;
      const part = tokens[end];
      const nextPaths = [];
      const phraseCards = [];
      for (const { node, inflectedAt } of paths) {
        const exact = node.next.get(part.key);
        if (exact) nextPaths.push({ node: exact, inflectedAt });
        const inflected = inflectedAt < 0 && part.lemma && node.next.get(part.lemma);
        if (inflected) nextPaths.push({ node: inflected, inflectedAt: end });
      }
      for (const { node, inflectedAt } of nextPaths) {
        phraseCards.push(...node.cards.filter(card => inflectedAt < 0 ||
          (card.pos === 'VERB' && inflectedAt === start && ['VERB', 'AUX'].includes(tokens[start].lemmaPos)) ||
          (card.pos === 'NOUN' && inflectedAt === end && tokens[end].lemmaPos === 'NOUN')));
      }
      if (phraseCards.length) matches.push({ start, end, cards: phraseCards });
      paths = nextPaths;
    }
  }
  return matches;
}

function supportsPartOfSpeech(sentence, tokens, index, cards, headwords) {
  const token = tokens[index];
  if (contextSensitiveHeadwords.has(token.key)) return false;
  if (cards.every(card => card.pos === token.pos)) return true;
  const previous = tokens[index - 1];
  const next = tokens[index + 1];
  const adjacentBefore = previous && /^\s+$/.test(sentence.slice(previous.end, token.start));
  const adjacentAfter = next && /^\s+$/.test(sentence.slice(token.end, next.start));
  // 同綴りの異品詞は推定だけで確定せず、直近の語から用法を確認できる場合に絞る。
  if (token.key === 'to' && adjacentAfter) {
    const nextCards = headwords.get(next.key) ?? [];
    return (token.pos === 'PART' && next.pos === 'VERB' &&
      nextCards.length > 0 && nextCards.every(card => card.pos === 'VERB')) ||
      (token.pos === 'ADP' && ['DET', 'PRON', 'PROPN'].includes(next.pos));
  }
  if (cards.some(card => card.pos === 'AUX')) {
    return token.pos === 'AUX' && adjacentAfter && next.pos === 'VERB' && token.key !== 'be' && token.lemma !== 'be';
  }
  if (!cards.every(card => ['NOUN', 'VERB'].includes(card.pos)) || !adjacentBefore) return false;
  return (token.pos === 'NOUN' && ['a', 'an', 'the'].includes(previous.key)) ||
    (token.pos === 'VERB' && subjectPronouns.has(previous.key) && previous.pos === 'PRON');
}

function matchSentence(draft, index, words, rawTokens) {
  const { sentence, target_id: targetId } = draft;
  const tokens = analyze(sentence, rawTokens);
  const matches = allMatches(sentence, tokens, words);
  const phraseParts = new Set();
  for (const { start, end, cards } of matches) {
    if (end === start || !cards.some(card => card.priority === true)) continue;
    for (let part = start; part <= end; part++) phraseParts.add(part);
  }

  const confirmed = new Map();
  const pending = [];
  let targetFound = false;
  for (const { start, end, cards } of matches) {
    const eligible = cards.filter(card => card.priority === true);
    if (!eligible.length) continue;
    const form = sentence.slice(tokens[start].start, tokens[end].end);
    const phrase = start !== end;
    const matchingPos = phrase ? [] : cards.filter(card => card.pos === tokens[start].pos);
    const supportedPos = !phrase && supportsPartOfSpeech(sentence, tokens, start, cards, words.headwords);
    const target = eligible.find(card => card.id === targetId);
    if (target) targetFound = true;
    // 品詞が一致する別カードや非優先カードも、確定の判断に含める。
    if (!target && !phraseParts.has(start) && supportedPos &&
        matchingPos.length === 1 && matchingPos[0].priority === true) {
      const { id } = matchingPos[0];
      if (!confirmed.has(id)) confirmed.set(id, { id, form });
      continue;
    }
    const options = supportedPos && matchingPos.some(card => card.priority === true)
      ? eligible.filter(card => card.pos === tokens[start].pos || card === target)
      : eligible;
    pending.push({ form, start: tokens[start].start, options });
  }

  const review = new Map();
  for (const { form, start, options } of pending) {
    const remaining = options.filter(card => !confirmed.has(card.id));
    if (!remaining.length) continue;
    const key = JSON.stringify([form, remaining.map(card => card.id)]);
    if (!review.has(key)) review.set(key, { form, starts: [], options: remaining.map(cardFields) });
    review.get(key).starts.push(start);
  }
  const result = { index, confirmed: [...confirmed.values()], review: [...review.values()] };
  if (targetId !== undefined) {
    result.target_id = targetId;
    if (!targetFound) result.target_missing = cardFields(words.byId.get(targetId));
  }
  const key = createHash('sha256').update(JSON.stringify([sentence, result])).digest('hex').slice(0, 16);
  return { ...result, key };
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function processDrafts(drafts, words, requireTarget, process) {
  if (!drafts.length) throw new Error('下書きJSONに英文がありません。');
  const errors = [];
  const results = [];
  for (const [offset, draft] of drafts.entries()) {
    const index = offset + 1;
    try {
      const tokens = isObject(draft) && typeof draft.sentence === 'string' ? lexicalTokens(draft.sentence) : [];
      if (!tokens.some(token => /[a-z]/i.test(token[0]))) throw new Error('sentence に英文を指定してください。');
      if ((requireTarget || draft.target_id !== undefined) && words.byId.get(draft.target_id)?.priority !== true) {
        throw new Error('target_id に優先学習対象の単語IDを指定してください。');
      }
      results.push(process(draft, matchSentence(draft, index, words, tokens), tokens));
    } catch (error) {
      errors.push(`下書きJSONの ${index} 件目: ${error.message}`);
    }
  }
  if (errors.length) throw new Error(errors.join('\n'));
  return results;
}

export function matchDrafts(drafts, words) {
  return processDrafts(drafts, words, false, (_draft, match) => match);
}

export function applyTags(drafts, reviews, words) {
  const byIndex = new Map();
  for (const [offset, review] of reviews.entries()) {
    if (!isObject(review) || !Number.isInteger(review.index) || review.index < 1 ||
        review.index > drafts.length || byIndex.has(review.index)) {
      throw new Error(`判断JSONの ${offset + 1} 件目: index が不正か重複しています。`);
    }
    byIndex.set(review.index, review);
  }

  return processDrafts(drafts, words, true, (draft, match, tokens) => {
    const { target_id: targetId, ...entry } = draft;
    if (['id', 'word_ids', 'word_forms'].some(key => Object.hasOwn(entry, key))) {
      throw new Error('下書きに id、word_ids、word_forms を指定しないでください。');
    }
    const decision = byIndex.get(match.index);
    if (decision && decision.key !== match.key) {
      throw new Error('判断JSONの key が一致しません。match を再実行してください。');
    }
    const { choices = [], omit = [], add = [] } = decision ?? {};
    if (!Array.isArray(choices) || choices.length !== match.review.length ||
        !Array.isArray(omit) || !Array.isArray(add)) {
      throw new Error('review の全グループに対する choices と、配列形式の omit、add を指定してください。');
    }

    const tags = new Map(match.confirmed.map(({ id, form }) => [id, form]));
    for (const id of omit) {
      if (!tags.delete(id)) throw new Error(`omit の単語IDが確定タグにないか重複しています (${id})。`);
    }
    for (const [index, group] of match.review.entries()) {
      const choice = choices[index];
      if (choice === 0) continue;
      const selected = Array.isArray(choice) ? choice : [choice];
      if (!selected.length || selected.length > group.starts.length ||
          new Set(selected).size !== selected.length ||
          selected.some(number => !Number.isInteger(number) || number < 1 || number > group.options.length)) {
        throw new Error(`choices の ${index + 1} 件目が候補番号の範囲外です。`);
      }
      for (const number of selected) {
        const { id } = group.options[number - 1];
        if (!tags.has(id)) tags.set(id, group.form);
      }
    }
    const starts = new Set(tokens.map(token => token.index));
    const ends = new Set(tokens.map(token => token.index + token[0].length));
    for (const addition of add) {
      if (!isObject(addition)) throw new Error('add の各項目は id、start、end を持つオブジェクトで指定してください。');
      const { id, start, end } = addition;
      if (words.byId.get(id)?.priority !== true || tags.has(id)) {
        throw new Error(`add の単語IDが優先学習対象にないか重複しています (${id})。`);
      }
      if (!starts.has(start) || !ends.has(end) || start >= end) {
        throw new Error(`add の原文範囲が不正です (${id})。`);
      }
      tags.set(id, entry.sentence.slice(start, end));
    }
    if (!tags.has(targetId)) {
      throw new Error(`対象単語 ${targetId} の用法を確認し、英文の修正または該当箇所の指定を行ってください。`);
    }
    const word_ids = [targetId, ...[...tags.keys()].filter(id => id !== targetId)];
    const forms = Object.fromEntries(word_ids.filter(id => tags.get(id) !== words.byId.get(id).word)
      .map(id => [id, tags.get(id)]));
    return { ...entry, word_ids, ...(Object.keys(forms).length && { word_forms: forms }) };
  });
}

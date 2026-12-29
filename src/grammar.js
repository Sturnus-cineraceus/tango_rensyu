import { shuffledCards } from './study.js';

const word = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;

export function tokens(sentence) {
  return [...sentence.matchAll(word)].map(({ 0: text, index: start }) =>
    ({ text, start, end: start + text.length }));
}

export function answers(card) {
  return card.grammar_exercise.blanks.map(({ start, end }) => card.sentence.slice(start, end));
}

export function validateExercise(card) {
  const exercise = card.grammar_exercise;
  if (exercise === undefined) return;
  if (!exercise || !card.grammar_tags.includes(exercise.focus_tag) ||
      !['basic', 'standard', 'advanced'].includes(exercise.difficulty) ||
      typeof exercise.explanation !== 'string' || !exercise.explanation.trim() ||
      !Array.isArray(exercise.blanks) || !exercise.blanks.length ||
      !Array.isArray(exercise.distractors)) throw new Error('文法問題の必須項目が不正です。');
  const words = tokens(card.sentence);
  let previous = 0;
  for (const blank of exercise.blanks) {
    if (!blank || blank.start < previous ||
        !words.some(w => w.start === blank.start && w.end === blank.end)) {
      throw new Error('空欄は原文順で重複のない単語を指定してください。');
    }
    previous = blank.end;
  }
  const options = new Set(answers(card).map(value => value.toLowerCase()));
  for (const value of exercise.distractors) {
    if (typeof value !== 'string' || tokens(value)[0]?.text !== value || options.has(value.toLowerCase())) {
      throw new Error('誤答選択肢が不正または重複しています。');
    }
    options.add(value.toLowerCase());
  }
  if (options.size < 2) throw new Error('異なる選択肢が2種類以上必要です。');
}

export function createAttempt(card) {
  const expected = answers(card);
  const choices = shuffledCards([...expected, ...card.grammar_exercise.distractors]);
  const slots = expected.map(() => null);
  let result;

  function place(choice, index) {
    if (result || !Number.isInteger(index) || index < 0 || index >= slots.length) return;
    if (choice !== null && (!Number.isInteger(choice) || choice < 0 || choice >= choices.length)) return;
    const previous = choice === null ? -1 : slots.indexOf(choice);
    if (previous >= 0) slots[previous] = slots[index];
    slots[index] = choice;
  }

  return {
    choices, slots, place,
    get complete() { return !slots.includes(null); },
    get result() { return result; },
    get allowedRatings() {
      if (!result) return [];
      return result.every(Boolean) ? ['good', 'easy'] : ['again'];
    },
    submit() {
      if (!this.complete) return false;
      result ??= slots.map((id, index) => choices[id] === expected[index]);
      return true;
    },
  };
}

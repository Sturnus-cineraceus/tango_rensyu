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

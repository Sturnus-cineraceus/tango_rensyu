import { summarizeAchievements } from './achievements.js';
import { $, definition, element } from './dom.js';
import { formatNumber } from './format.js';
import { renderSentenceAnalysis } from './sentence-analysis.js';
import { modeLabels, ratingLabels, titles } from './study-labels.js';
import { ratings } from './study.js';
import { wordAnswer } from './word-answer.js';

export function bindStudyView(materials, canReadQuestion, rate) {
  const buttons = ratings.map(rating => {
    const button = element('button', ratingLabels[rating]);
    button.type = 'button';
    button.addEventListener('click', () => rate(rating));
    return button;
  });
  $('ratings').replaceChildren(...buttons);
  let rendered;

  function renderQuestion({ type, mode, total, position, card, hasExamples }) {
    $('open-example').hidden = !hasExamples;
    $('study').dataset.type = type;
    $('study-title').textContent = `${titles[type]} · ${modeLabels[mode]}`;
    $('counter').textContent = `問題 ${position + 1} / ${total}`;
    $('progress').max = total;
    $('progress').value = position;
    $('answer').hidden = true;
    $('study-actions').hidden = false;
    $('reveal').hidden = false;
    $('reveal').setAttribute('aria-expanded', 'false');
    $('instruction').textContent = type === 'word' ?
      '次の英単語の意味を思い出してください。' : '次の英文を日本語に訳してください。';
    $('question').textContent = type === 'word' ? card.word : card.sentence;
    $('read-question').hidden = !canReadQuestion;
  }

  function renderExample(card, revealed) {
    $('example-sentence').textContent = card.sentence;
    $('read-example').hidden = !canReadQuestion;
    $('example-details').hidden = !revealed;
    if (revealed) {
      $('example-translation').textContent = card.translation;
      $('example-analysis').replaceChildren(renderSentenceAnalysis(card));
    } else {
      $('example-translation').textContent = '';
      $('example-analysis').replaceChildren();
    }
    $('close-example').disabled = false;
  }

  function renderAnswer({ type, card, hasExamples }) {
    const sentence = type === 'sentence';
    $('answer-title').textContent = sentence ? '模範和訳' : '単語の意味';
    $('translation').hidden = !sentence;
    $('word-answer').hidden = sentence;
    if (sentence) $('translation').textContent = card.translation;
    else $('word-answer').replaceChildren(...wordAnswer(card, materials.word)
      .map(({ pos, meaning }) => definition(pos, meaning)));
    $('sentence-detail').hidden = !sentence;
    if (sentence) {
      $('sentence-analysis').replaceChildren(renderSentenceAnalysis(card));
      const targetWords = $('target-words');
      const words = card.word_ids.map(id => materials.wordMap.get(id)).filter(Boolean);
      targetWords.parentElement.hidden = words.length === 0;
      targetWords.replaceChildren(...words.map(word => {
        const row = definition(word.word, word.meaning);
        row.firstChild.lang = 'en';
        return row;
      }));
    }
    $('answer').hidden = false;
    $('reveal').setAttribute('aria-expanded', 'true');
    $('reveal').hidden = true;
    $('study-actions').hidden = !hasExamples;
  }

  function render(view) {
    const dayChanged = view.phase === 'day-changed';
    $('study-day-changed').hidden = !dayChanged;
    if (dayChanged) {
      $('study-question').hidden = true;
      $('study-example').hidden = true;
      rendered = view;
      $('study-day-changed-title').focus();
      return;
    }
    const newQuestion = rendered?.id !== view.id || rendered.position !== view.position;
    const inExample = view.phase.endsWith('-example');
    const answered = view.phase === 'answer' || view.phase === 'answer-example';
    const wasInExample = !newQuestion && rendered.phase.endsWith('-example');
    const wasAnswered = !newQuestion && rendered.phase.startsWith('answer');
    if (newQuestion) renderQuestion(view);
    if (answered && !wasAnswered) renderAnswer(view);
    if (inExample) renderExample(view.example, answered);
    $('study-example').hidden = !inExample;
    $('study-question').hidden = inExample;
    rendered = view;
    if (inExample) $('example-sentence').focus();
    else if (newQuestion) $('question').focus();
    else if (wasInExample) $('open-example').focus();
    else if (answered && !wasAnswered) $('answer-title').focus();
  }

  function setSaving(saving) {
    for (const button of buttons) button.disabled = saving;
  }

  function showFinished({ type, mode }) {
    rendered = undefined;
    $('finished').dataset.type = type;
    $('finished').dataset.mode = mode;
    $('finished-summary').textContent = `${titles[type]}の${modeLabels[mode]}`;
    $('finished-stats').replaceChildren();
    showFinishedReview(false);
  }

  function showFinishedReview(enabled) {
    $('finished-today-review').hidden = !enabled;
  }

  function renderFinishedStats({ type, total }, data, confirmedMasteries) {
    const { word, sentence } = summarizeAchievements(data);
    $('finished-stats').replaceChildren(
      definition('今回の解答数', `${formatNumber(total)} 回`),
      definition('今回新たに習得した単語', `${formatNumber(type === 'word' ? confirmedMasteries : 0)} 語`),
      definition('今回新たに習得した英文', `${formatNumber(type === 'sentence' ? confirmedMasteries : 0)} 文`),
      definition('累計習得単語数', `${formatNumber(word.total)} 語`),
      definition('累計習得英文数', `${formatNumber(sentence.total)} 文`),
    );
  }

  return { render, setSaving, showFinished, showFinishedReview, renderFinishedStats,
    clear: () => { rendered = undefined; $('study-day-changed').hidden = true; } };
}

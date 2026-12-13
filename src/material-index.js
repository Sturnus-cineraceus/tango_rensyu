import { element } from './dom.js';
import { renderSentenceAnalysis } from './sentence-analysis.js';
import { formatNumber } from './share.js';
import { partOfSpeechLabel } from './word-answer.js';

const alphabet = new Intl.Collator('en', { sensitivity: 'base' });

function readButton(text, panel, label, reading) {
  if (!reading.available) return;
  const button = document.getElementById('read-question').cloneNode(true);
  button.removeAttribute('id');
  button.hidden = false;
  button.lang = 'ja';
  button.setAttribute('aria-label', `${label}を読み上げる`);
  button.addEventListener('click', () => reading.toggle(button, text, panel, label));
  return button;
}

function wordRow(card, reading, panel) {
  const row = element('tr');
  const headword = element('th');
  const word = element('span', card.word);
  headword.scope = 'row';
  headword.lang = 'en';
  headword.append(word);
  const button = readButton(word, panel, '単語', reading);
  if (button) headword.append(button);
  row.append(headword, element('td', partOfSpeechLabel(card.pos)), element('td', card.meaning));
  return row;
}

function sentenceEntry(card, reading, panel) {
  const entry = element('article', undefined, 'panel');
  const sentence = element('h2', card.sentence, 'index-sentence');
  sentence.lang = 'en';
  const details = element('details', undefined, 'index-analysis');
  const analysis = element('div', undefined, 'sentence-analysis');
  analysis.append(renderSentenceAnalysis(card));
  details.append(element('summary', '文法・構文解析'), analysis);
  const row = element('div', undefined, 'question-row');
  row.append(sentence);
  const button = readButton(sentence, panel, '英文', reading);
  if (button) row.append(button);
  entry.append(row, element('p', card.translation), details);
  return entry;
}

function bindIndex(section, cards, pageSize, renderEntry, rememberPage, reading) {
  const heading = section.querySelector('h1');
  const entries = section.querySelector('[data-material-entries]');
  const totalPages = Math.ceil(cards.length / pageSize);
  let currentPage = 1;
  const destinations = {
    first: () => 1,
    previous: () => currentPage - 1,
    next: () => currentPage + 1,
    last: () => totalPages,
  };
  const pagers = [...section.querySelectorAll('[data-pagination]')].map((container, index) => {
    container.append(document.getElementById('material-pagination').content.cloneNode(true));
    const status = container.querySelector('[data-page-status]');
    if (index === 0) status.setAttribute('role', 'status');
    const buttons = [...container.querySelectorAll('[data-step]')];
    for (const button of buttons) {
      button.addEventListener('click', () => {
        const page = destinations[button.dataset.step]();
        render(page);
        rememberPage(page);
        heading.focus({ preventScroll: true });
        section.scrollIntoView();
      });
    }
    return { status, buttons };
  });
  section.querySelector('[data-material-count]').textContent = formatNumber(cards.length);
  section.querySelector('[data-material-empty]').hidden = cards.length > 0;
  const tablePanel = entries.closest('.word-index-panel');
  if (tablePanel) tablePanel.hidden = cards.length === 0;

  function render(page = 1) {
    reading.stop();
    currentPage = totalPages === 0 ? 0 : Math.max(1, Math.min(page, totalPages));
    const start = Math.max(0, currentPage - 1) * pageSize;
    entries.replaceChildren(...cards.slice(start, start + pageSize).map(card => renderEntry(card, reading, section)));
    for (const { status, buttons } of pagers) {
      status.textContent = `${formatNumber(currentPage)} / ${formatNumber(totalPages)} ページ`;
      for (const button of buttons) {
        const destination = destinations[button.dataset.step]();
        button.disabled = destination < 1 || destination > totalPages || destination === currentPage;
      }
    }
  }
  return render;
}

export function bindMaterialIndexes(materials, rememberPage, reading) {
  const alphabeticalWords = [...materials.word].sort((left, right) => alphabet.compare(left.word, right.word));
  return {
    'word-index': bindIndex(document.getElementById('word-index'), alphabeticalWords, 100, wordRow, rememberPage, reading),
    'sentence-index': bindIndex(document.getElementById('sentence-index'), materials.sentence, 10, sentenceEntry, rememberPage, reading),
  };
}

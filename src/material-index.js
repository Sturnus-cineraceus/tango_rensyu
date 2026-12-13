import { element } from './dom.js';
import { renderSentenceAnalysis } from './sentence-analysis.js';
import { formatNumber } from './format.js';
import { partOfSpeechLabel } from './word-answer.js';

const alphabet = new Intl.Collator('en', { sensitivity: 'base' });

function wordRow(card) {
  const row = element('tr');
  const headword = element('th', card.word);
  headword.scope = 'row';
  headword.lang = 'en';
  row.append(headword, element('td', partOfSpeechLabel(card.pos)), element('td', card.meaning));
  return row;
}

function sentenceEntry(card) {
  const entry = element('article', undefined, 'panel');
  const sentence = element('h2', card.sentence, 'index-sentence');
  sentence.lang = 'en';
  const details = element('details', undefined, 'index-analysis');
  const analysis = element('div', undefined, 'sentence-analysis');
  analysis.append(renderSentenceAnalysis(card));
  details.append(element('summary', '文法・構文解析'), analysis);
  entry.append(sentence, element('p', card.translation), details);
  return entry;
}

function bindIndex(section, cards, pageSize, renderEntry, rememberPage) {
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
    currentPage = totalPages === 0 ? 0 : Math.max(1, Math.min(page, totalPages));
    const start = Math.max(0, currentPage - 1) * pageSize;
    entries.replaceChildren(...cards.slice(start, start + pageSize).map(renderEntry));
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

export function bindMaterialIndexes(materials, rememberPage) {
  const alphabeticalWords = [...materials.word].sort((left, right) => alphabet.compare(left.word, right.word));
  return {
    'word-index': bindIndex(document.getElementById('word-index'), alphabeticalWords, 100, wordRow, rememberPage),
    'sentence-index': bindIndex(document.getElementById('sentence-index'), materials.sentence, 10, sentenceEntry, rememberPage),
  };
}

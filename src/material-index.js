import { element } from './dom.js';
import { renderSentenceAnalysis } from './sentence-analysis.js';
import { formatNumber } from './format.js';
import { partOfSpeechLabel } from './word-answer.js';

const alphabet = new Intl.Collator('en', { sensitivity: 'base' });

function wordRow(card, appendReadButton) {
  const row = element('tr');
  const headword = element('th');
  headword.scope = 'row';
  headword.lang = 'en';
  headword.append(element('span', card.word));
  appendReadButton(headword, card.word, '単語');
  row.append(headword, element('td', partOfSpeechLabel(card.pos)), element('td', card.meaning));
  return row;
}

function sentenceEntry(card, appendReadButton) {
  const entry = element('article', undefined, 'panel');
  const sentence = element('h2', card.sentence, 'index-sentence');
  sentence.lang = 'en';
  const details = element('details', undefined, 'index-analysis');
  const analysis = element('div', undefined, 'sentence-analysis');
  analysis.append(renderSentenceAnalysis(card));
  details.append(element('summary', '文法・構文解析'), analysis);
  const row = element('div', undefined, 'question-row');
  row.append(sentence);
  appendReadButton(row, card.sentence, '英文');
  entry.append(row, element('p', card.translation), details);
  return entry;
}

function bindIndex(section, cards, pageSize, renderEntry, navigation, speech) {
  const heading = section.querySelector('h1');
  const entries = section.querySelector('[data-material-entries]');
  const totalPages = Math.ceil(cards.length / pageSize);
  const destinations = {
    first: () => 1,
    previous: currentPage => currentPage - 1,
    next: currentPage => currentPage + 1,
    last: () => totalPages,
  };
  const pagers = [...section.querySelectorAll('[data-pagination]')].map((container, index) => {
    container.append(document.getElementById('material-pagination').content.cloneNode(true));
    const status = container.querySelector('[data-page-status]');
    if (index === 0) status.setAttribute('role', 'status');
    const buttons = [...container.querySelectorAll('[data-step]')];
    for (const button of buttons) {
      button.addEventListener('click', () => {
        const route = navigation.current();
        if (route?.tangoPage !== section.id || !navigation.isIdle()) return;
        const page = destinations[button.dataset.step](route.indexPage);
        if (page < 1 || page > totalPages || page === route.indexPage) return;
        render(page);
        navigation.commit({ tangoPage: section.id, indexPage: page }, { record: 'push', focus: false });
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

  function appendReadButton(container, text, label) {
    if (!speech.available) return;
    const button = document.getElementById('read-question').cloneNode(true);
    button.removeAttribute('id');
    button.removeAttribute('data-reading');
    button.hidden = false;
    button.lang = 'ja';
    button.setAttribute('aria-label', label + 'を読み上げる');
    button.addEventListener('click', () => {
      if (navigation.current()?.tangoPage === section.id && navigation.isIdle() && entries.contains(button)) {
        speech.toggle(button, text, label);
      }
    });
    container.append(button);
  }

  function render(page = 1) {
    speech.stop();
    const currentPage = totalPages === 0 ? 0 : Math.max(1, Math.min(Number.isInteger(page) ? page : 1, totalPages));
    const start = Math.max(0, currentPage - 1) * pageSize;
    entries.replaceChildren(...cards.slice(start, start + pageSize).map(card => renderEntry(card, appendReadButton)));
    for (const { status, buttons } of pagers) {
      status.textContent = `${formatNumber(currentPage)} / ${formatNumber(totalPages)} ページ`;
      for (const button of buttons) {
        const destination = destinations[button.dataset.step](currentPage);
        button.disabled = destination < 1 || destination > totalPages || destination === currentPage;
      }
    }
    return currentPage;
  }
  return render;
}

export function bindMaterialIndexes(materials, navigation, speech) {
  const alphabeticalWords = [...materials.word].sort((left, right) => alphabet.compare(left.word, right.word));
  return {
    'word-index': bindIndex(document.getElementById('word-index'), alphabeticalWords, 100, wordRow, navigation, speech),
    'sentence-index': bindIndex(document.getElementById('sentence-index'), materials.sentence, 10, sentenceEntry, navigation, speech),
  };
}

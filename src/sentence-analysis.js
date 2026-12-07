import { definition, element } from './dom.js';

const tagLabels = {
  complement: '補語', concession: '譲歩', condition: '条件', comparison: '比較',
  embedded_question: '間接疑問', free_relative: '先行詞を含む関係詞', infinitive: '不定詞',
  inversion: '倒置', participial_clause: '分詞構文', past_perfect: '過去完了',
  relative_clause: '関係詞節', that_clause: 'that節', verb_pattern: '動詞の語法',
};

function renderStructure(card) {
  const index = new Map();
  function visit(nodes) {
    for (const node of nodes) {
      if (node.id) index.set(node.id, node);
      if (node.children) visit(node.children);
    }
  }
  function render(nodes) {
    const list = element('ul', undefined, 'structure');
    for (const node of nodes) {
      const item = element('li', undefined, 'structure-node');
      item.dataset.role = node.role;
      const line = element('div', undefined, 'structure-line');
      const phrase = element('span', card.sentence.slice(node.start, node.end), 'phrase');
      phrase.lang = 'en';
      line.append(element('span', node.role, 'role'), element('span', node.label, 'node-label'), phrase);
      item.append(line);
      if (node.translation) item.append(element('p', node.translation, 'phrase-translation'));
      if (node.modifies) {
        const target = index.get(node.modifies);
        const relation = element('p', '修飾先 ', 'muted modifier');
        const targetText = element('span', card.sentence.slice(target.start, target.end));
        targetText.lang = 'en';
        relation.append(targetText);
        item.append(relation);
      }
      if (node.children) item.append(render(node.children));
      list.append(item);
    }
    return list;
  }
  visit(card.structure);
  return render(card.structure);
}

export function renderSentenceAnalysis(card) {
  const analysis = document.getElementById('sentence-analysis-template').content.cloneNode(true);
  analysis.querySelector('[data-structure]').append(renderStructure(card));
  analysis.querySelector('[data-explanation]').textContent = card.explanation;
  analysis.querySelector('[data-grammar]').append(...card.grammar.map(({ point, description }) => {
    const row = definition(point, description);
    row.firstChild.lang = 'en';
    return row;
  }));
  analysis.querySelector('[data-grammar-tags]').append(...card.grammar_tags.map(tag => element('li', tagLabels[tag] ?? tag)));
  return analysis;
}

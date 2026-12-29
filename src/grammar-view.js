import { $, element } from './dom.js';

export function renderExercise(card, attempt) {
  const prompt = $('question');
  const bank = $('grammar-options');
  prompt.replaceChildren();
  bank.replaceChildren();
  let selected = null;
  let drag;

  function control(label, id, slot) {
    const button = element('button', label);
    button.type = 'button';
    if (slot !== undefined) button.dataset.slot = slot;
    function activate() {
      if (slot === undefined) selected = selected === id ? null : id;
      else {
        attempt.place(selected, slot);
        selected = null;
      }
      update();
    }
    button.addEventListener('click', event => {
      if (!event.detail || !drag?.handled) activate();
    });
    button.onpointerdown = event => {
      if (!event.isPrimary || event.button !== 0) return;
      const choice = slot === undefined ? id : attempt.slots[slot];
      drag = { choice, x: event.clientX, y: event.clientY };
      if (choice !== null) button.setPointerCapture(event.pointerId);
    };
    button.onpointermove = event => {
      if (!button.hasPointerCapture(event.pointerId) || drag?.choice == null) return;
      const { clientX: x, clientY: y } = event;
      if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) < 6) return;
      drag.moved = true;
      button.style.transform = 'translate(' + (x - drag.x) + 'px,' + (y - drag.y) + 'px)';
      button.classList.add('dragging');
    };
    button.onlostpointercapture = () => {
      button.style.transform = '';
      button.classList.remove('dragging');
    };
    button.onpointerup = event => {
      if (!event.isPrimary || event.button !== 0 || !drag) return;
      if (!drag.moved) {
        // A browser may suppress the first synthetic click after a touch drag.
        if (event.pointerType === 'touch') {
          drag.handled = true;
          activate();
        }
        return;
      }
      drag.handled = true;
      const target = document.elementsFromPoint(event.clientX, event.clientY)
        .find(node => node !== button && prompt.contains(node) && node.hasAttribute('data-slot'));
      if (target) {
        attempt.place(drag.choice, Number(target.dataset.slot));
        selected = null;
        update();
      }
    };
    return button;
  }

  let end = 0;
  const blanks = card.grammar_exercise.blanks.map((range, index) => {
    const button = control('', null, index);
    prompt.append(card.sentence.slice(end, range.start), button);
    end = range.end;
    return button;
  });
  prompt.append(card.sentence.slice(end));
  const options = attempt.choices.map((value, id) => control(value, id));
  bank.append(...options);

  function update() {
    $('reveal').disabled = !attempt.complete;
    options.forEach((button, id) => {
      button.disabled = attempt.slots.includes(id);
      button.setAttribute('aria-pressed', selected === id);
    });
    blanks.forEach((button, index) => {
      const value = attempt.choices[attempt.slots[index]];
      const mark = attempt.result ? (attempt.result[index] ? ' ✓' : ' ✗') : '';
      button.textContent = (value ?? String(index + 1)) + mark;
      button.setAttribute('aria-label', '空欄' + (index + 1) + ' ' + (value ?? '未選択') + mark);
      if (attempt.result) {
        button.disabled = true;
        button.dataset.correct = attempt.result[index];
      }
    });
  }
  update();
  return update;
}

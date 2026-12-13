import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpeech } from '../src/speech.js';

class Utterance {
  constructor(text) {
    this.text = text;
  }
}

function button() {
  const attributes = new Map();
  return {
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name),
    reading: () => attributes.has('data-reading'),
    label: () => attributes.get('aria-label'),
  };
}

test('読み上げを切り替えた後に古い終了・エラーイベントが届いても再生を維持する', () => {
  const spoken = [];
  let cancelled = 0;
  const speech = createSpeech({
    speak: utterance => spoken.push(utterance),
    cancel: () => { cancelled++; },
  }, Utterance);
  const question = button();
  const example = button();
  speech.toggle(question, 'word', '問題');
  assert.equal(spoken[0].text, 'word');
  assert.equal(spoken[0].lang, 'en-US');
  assert.equal(spoken[0].rate, 1);
  assert.equal(question.label(), '問題の読み上げを停止する');
  speech.toggle(example, 'An example.', '例文');
  assert.equal(cancelled, 1);
  assert.equal(question.label(), '問題を読み上げる');
  spoken[0].onend();
  spoken[0].onerror();
  assert.equal(example.reading(), true);
  spoken[1].onend();
  assert.equal(example.reading(), false);
  assert.equal(example.label(), '例文を読み上げる');

  speech.toggle(question, 'word', '問題');
  speech.toggle(question, 'word', '問題');
  assert.equal(spoken.length, 3);
  assert.equal(question.reading(), false);
  speech.toggle(example, 'An example.', '例文');
  speech.stop();
  speech.stop();
  spoken.at(-1).onend();
  assert.equal(cancelled, 3);
  assert.equal(example.reading(), false);
});

test('読み上げ開始に失敗してもボタンを復旧し、非対応時の操作を受け付けない', () => {
  const control = button();
  let fail = true;
  const speech = createSpeech({
    speak() { if (fail) throw new Error('speak failed'); },
    cancel() {},
  }, Utterance);
  assert.throws(() => speech.toggle(control, 'word', '問題'), /speak failed/);
  assert.equal(control.reading(), false);
  fail = false;
  speech.toggle(control, 'word', '問題');
  assert.equal(control.reading(), true);
  speech.stop();
  const unsupported = createSpeech(undefined, Utterance);
  assert.equal(unsupported.available, false);
  unsupported.toggle(control, 'word', '問題');
  assert.equal(control.reading(), false);
});

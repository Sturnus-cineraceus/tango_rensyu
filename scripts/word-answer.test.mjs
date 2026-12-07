import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { wordAnswer } from '../src/word-answer.js';

test('同じ見出し語の品詞と意味を出題カードから順に表示する', () => {
  const words = [
    { id: '1', word: 'book', pos: 'NOUN', meaning: '本' },
    { id: '2', word: 'book', pos: 'VERB', meaning: '予約する' },
    { id: '3', word: 'look', pos: 'VERB', meaning: '見る' },
  ];
  assert.deepEqual(wordAnswer(words[1], words), [
    { pos: '動詞', meaning: '予約する' }, { pos: '名詞', meaning: '本' },
  ]);
});

test('教材の全品詞を日本語で表示する', async () => {
  const words = JSON.parse(await readFile(new URL('../data/words.json', import.meta.url)));
  for (const card of words) {
    const [{ pos }] = wordAnswer(card, []);
    assert.notEqual(pos, '品詞不明', card.pos);
    assert.doesNotMatch(pos, /[A-Za-z]/);
  }
});

const posLabels = {
  ADJ: '形容詞', ADP: '前置詞', ADV: '副詞', AUX: '助動詞',
  CCONJ: '等位接続詞', DET: '限定詞', INTJ: '間投詞', NOUN: '名詞',
  PART: '不変化詞', PRON: '代名詞', SCONJ: '従属接続詞', VERB: '動詞',
};

export function partOfSpeechLabel(pos) {
  return posLabels[pos] ?? '品詞不明';
}

export function wordAnswer(card, words) {
  return [card, ...words.filter(word => word.word === card.word && word.id !== card.id)]
    .map(word => ({ pos: partOfSpeechLabel(word.pos), meaning: word.meaning }));
}

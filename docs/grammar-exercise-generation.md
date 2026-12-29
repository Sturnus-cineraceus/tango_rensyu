# 文法問題の追加

教材のみの追加は最新の develop から sentences/* を作り、develop 向けのPRにまとめる。件数の指定がなければ10問。英文ID、既存項目、教材リビジョンは変更しない。独自の問題・解説には原則 CC0-1.0 を適用する。

## 候補の抽出

AIは単語・英文の教材JSONを直接読み書きしない。登録済みの問題の偏りは `stats` が返す難易度別・分野別の件数で確認する。問題作成に必要な原文・和訳・文法解説は `extract` で候補に絞って取得する。

```sh
node scripts/edit_grammar_exercises.js stats
node scripts/edit_grammar_exercises.js extract --count 30 --output tmp/grammar-targets.json
```

未登録の英文を教材順に抽出する。必要なら `--tag inversion` で絞り、`--offset 30` で先頭30件を飛ばす。出力先には未使用のファイル名を指定する。

## 下書きとレビュー

原文・和訳・文法解説を読み、MARCHを目指す学習者向けに基礎から応用まで分野と難易度を分散する。学習対象の判別に必要な語だけを選ぶ。単一・連続・離れた空欄を使い分け、語順も問う。誤答には混同しやすい形を選ぶ。和訳を含めて全選択肢と語順を検討し、別解（who と that など）がある場合は選択肢を見直すか候補を替える。原文の暗記に頼らず解けるか、解説が根拠を正しく示すかを確認する。市販教材や入試問題から転載しない。

次の形式の配列を tmp/grammar-drafts.json に保存する。例は架空のカード。

```json
[
  {
    "id": "s999999",
    "sentence": "We went to the park to play tennis.",
    "focus_tag": "infinitive",
    "difficulty": "basic",
    "blanks": [{"word": "to", "occurrence": 2}, {"word": "play"}],
    "distractors": ["playing", "played"],
    "explanation": "公園に行った目的を表すので、to に動詞の原形 play を続ける。"
  }
]
```

id と sentence は抽出結果からそのまま転記する。focus_tag は当該英文の grammar_tags から1つ選び、difficulty は basic / standard / advanced とする。blanks は原文順に大文字小文字も含めて一致する単語を指定し、同じ表記が複数ある場合は出現順を1から数えて occurrence に指定する。同一語を複数回使う場合も1か所ずつ指定する。誤答のない並べ替えでは distractors を空配列にする。異なる選択肢が最低2種類必要。

## 検証と反映

```sh
node scripts/edit_grammar_exercises.js validate --input tmp/grammar-drafts.json
node scripts/edit_grammar_exercises.js apply --input tmp/grammar-drafts.json
node scripts/edit_grammar_exercises.js stats
node scripts/validate-data.mjs
```

スクリプトがUTF-16範囲を算出し、`apply` 時にも全件を再検証して一括反映する。失敗時は下書きを修正する。教材JSONだけを変更した場合は、上記の検証で十分であり、`node --test scripts/*.test.mjs` の実行は不要。

差分で既存項目の維持と追加した問題の品質を確認する。登録前後の `stats` の差から、今回の登録件数と難易度別・分野別の内訳を報告する。

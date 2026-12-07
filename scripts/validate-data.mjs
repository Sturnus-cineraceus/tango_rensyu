import { readFile } from 'node:fs/promises';
import { validateMaterials } from '../src/materials.js';

try {
  const files = ['words', 'sentences'].map(name => new URL(`../data/${name}.json`, import.meta.url));
  const [words, sentences] = await Promise.all(files.map(async file => JSON.parse(await readFile(file, 'utf8'))));
  const { word } = validateMaterials(words, sentences);
  console.log(`単語 ${words.length} 件（優先 ${word.length} 件、対象外 ${words.length - word.length} 件）、英文 ${sentences.length} 件を検証しました。`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

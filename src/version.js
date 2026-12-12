export const appVersion = '0.10.0';

export async function loadDataVersions() {
  const response = await fetch(new URL('../data/versions.json', import.meta.url), { cache: 'no-cache' });
  if (!response.ok) throw new Error('教材のバージョン情報を読み込めませんでした。');

  const versions = await response.json();
  if (![versions?.vocabulary, versions?.sentences].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new Error('教材のバージョンは正の整数で指定してください。');
  }
  return versions;
}

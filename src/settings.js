import { $ } from './dom.js';
import { saveSettings } from './storage.js';
import { limits, settingsFor, types } from './study.js';
import { appVersion, loadDataVersions } from './version.js';

async function renderVersions() {
  $('app-version').textContent = appVersion;
  try {
    const { vocabulary, sentences } = await loadDataVersions();
    $('vocabulary-version').textContent = vocabulary;
    $('sentences-version').textContent = sentences;
  } catch {
    $('vocabulary-version').textContent = '取得できませんでした';
    $('sentences-version').textContent = '取得できませんでした';
  }
}

export function bindSettings({ db, navigation, requestPersistence, tell }) {
  const form = $('limit-form');
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (navigation.current()?.tangoPage !== 'settings') return;
    void navigation.run(async isCurrent => {
      const settings = types.map(type => ({
        type,
        ...Object.fromEntries(limits.map(limit => [limit, form.elements[`${type}-${limit}`].valueAsNumber])),
      }));
      if (settings.some(row => limits.some(limit => !Number.isSafeInteger(row[limit]) || row[limit] < 0))) {
        throw new Error('出題数には0以上の整数を入力してください。');
      }
      await saveSettings(db, settings);
      requestPersistence();
      if (isCurrent()) tell('出題数を保存しました。');
    });
  });
  void renderVersions();

  return data => {
    for (const type of types) {
      const settings = settingsFor(data, type);
      for (const limit of limits) form.elements[`${type}-${limit}`].value = settings[limit];
    }
  };
}

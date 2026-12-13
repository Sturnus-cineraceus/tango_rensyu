import { bindBackup } from './backup-ui.js';
import { bindDashboard } from './dashboard.js';
import { $ } from './dom.js';
import { bindMaterialIndexes } from './material-index.js';
import { loadMaterials } from './materials.js';
import { createNavigation, regularPages } from './navigation.js';
import { bindSettings } from './settings.js';
import { createSpeech } from './speech.js';
import { openDatabase, readData } from './storage.js';
import { bindStudy } from './study-ui.js';
import { localDay } from './study.js';

function tell(message, error = false) {
  $('notice').textContent = message;
  $('notice').hidden = !message;
  $('notice').classList.toggle('error', error);
}

function reportError(error) {
  tell(error.message || '学習データを処理できませんでした。', true);
}

async function start() {
  const [materials, db] = await Promise.all([loadMaterials(), openDatabase()]);
  const speech = createSpeech(window.speechSynthesis, window.SpeechSynthesisUtterance);
  let displayedDay;
  let persistenceRequested = false;
  const navigation = createNavigation(history, {
    restore,
    show,
    onPop() {
      speech.stop();
      backup.invalidateCheck();
    },
    onStart: () => tell(''),
    onError: reportError,
    onRestoreError: () => study.recover(),
  });
  const page = () => navigation.current()?.tangoPage;
  const dashboard = bindDashboard(materials, () => page() === 'achievements');
  const settings = bindSettings({ db, navigation, requestPersistence, tell });
  const backup = bindBackup({ db, navigation, renderSettings: settings, requestPersistence, tell,
    openSettings: focusTarget => navigate('settings', focusTarget) });
  const study = bindStudy({ db, materials, navigation, speech, refresh, requestPersistence, tell });
  const indexes = bindMaterialIndexes(materials, navigation, speech);

  function requestPersistence() {
    if (persistenceRequested || !navigator.storage?.persist) return;
    persistenceRequested = true;
    navigator.storage.persist().catch(() => {});
  }

  function show(name, previous, focus, focusTarget) {
    if (name !== previous) {
      speech.stop();
      if (previous === 'home') backup.leaveHome();
      document.querySelectorAll('.page').forEach(section => { section.hidden = section.id !== name; });
      const current = name === 'study' || name === 'finished' ? 'home' : name in indexes ? 'settings' : name;
      document.querySelectorAll('nav [data-page]').forEach(button => {
        if (button.dataset.page === current) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
      });
    }
    if (focus) (focusTarget ?? $(name).querySelector('h1')).focus();
  }

  async function renderDataPage(name, data, now, isCurrent) {
    if (name === 'settings') settings(data);
    else if (name === 'finished') study.refreshFinished(data, now);
    else await dashboard[name](data, now, isCurrent);
    if (isCurrent() && name !== 'settings') displayedDay = localDay(now);
  }

  async function refresh(data, now, isCurrent) {
    const name = page();
    await renderDataPage(name, data, now, isCurrent);
    if (isCurrent() && name === 'home') backup.check();
  }

  async function open(name, options, isCurrent, indexPage) {
    let route = { tangoPage: name };
    if (name in indexes) {
      route = { tangoPage: name, indexPage: indexes[name](indexPage) };
      if (options.record === 'none' && route.indexPage !== indexPage) options.record = 'replace';
    } else {
      const data = await readData(db);
      if (!isCurrent()) return;
      await renderDataPage(name, data, Date.now(), isCurrent);
      if (!isCurrent()) return;
    }
    navigation.commit(route, options);
    study.clear();
    if (name === 'home') backup.check();
  }

  function navigate(name, focusTarget) {
    if (!regularPages.includes(name)) return;
    void navigation.run(isCurrent => open(name, { record: name === page() ? 'none' : 'push', focusTarget }, isCurrent));
  }

  function restore(state, isCurrent, focus = true) {
    if (study.restore(state)) return;
    const name = regularPages.includes(state?.tangoPage) ? state.tangoPage : 'home';
    return open(name, { record: name === state?.tangoPage ? 'none' : 'replace', focus }, isCurrent, state?.indexPage);
  }

  function refreshPage() {
    if (!['home', 'dashboard', 'achievements', 'finished'].includes(page())) return;
    void navigation.run(async isCurrent => {
      const data = await readData(db);
      if (isCurrent()) await refresh(data, Date.now(), isCurrent);
    });
  }

  document.querySelectorAll('[data-page]').forEach(button => {
    button.disabled = false;
    button.addEventListener('click', () => navigate(button.dataset.page));
  });
  window.addEventListener('popstate', event => { void navigation.pop(event.state); });
  window.addEventListener('focus', refreshPage);
  window.addEventListener('pagehide', speech.stop);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) speech.stop();
    else if (navigation.isIdle()) backup.check();
  });
  setInterval(() => {
    if (displayedDay !== localDay(Date.now())) refreshPage();
  }, 15000);

  await navigation.run(isCurrent => restore(history.state, isCurrent, false));
}

void start().catch(reportError);

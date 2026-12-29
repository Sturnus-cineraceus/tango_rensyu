import { $ } from './dom.js';
import { readData, saveReview, StudyDayChangedError } from './storage.js';
import { createStudySession, selectStudy } from './study-session.js';
import { bindStudyView } from './study-view.js';
import { dailyStudy, recordsFor } from './study.js';

export function bindStudy({ db, materials, navigation, speech, refresh, requestPersistence, tell }) {
  const session = createStudySession({
    save: review => saveReview(db, review),
    examplesFor: cardId => materials.sentencesByWordId.get(cardId),
  });
  const view = bindStudyView(materials, speech.available, rate);
  const closeExample = $('close-example');
  const page = () => navigation.current()?.tangoPage;
  const isStudyIdle = () => page() === 'study' && navigation.isIdle();
  const tabId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  let nextSessionId = 0;
  let finishedStatsPending = false;

  function start(type, mode) {
    if (!['home', 'finished'].includes(page())) return;
    void navigation.run(async isCurrent => {
      const data = await readData(db);
      if (!isCurrent()) return;
      const now = Date.now();
      const selection = selectStudy(recordsFor(materials, data, type, now), type, mode);
      if (!selection.queue.length) {
        await refresh(data, now, isCurrent);
        if (isCurrent()) tell('出題できる問題がありません。');
        return;
      }
      const state = session.start({ ...selection, id: `${tabId}-${++nextSessionId}` });
      if (!state) return;
      navigation.commit({ tangoPage: 'study', studyId: state.id }, { record: 'push', focus: false });
      view.render(state);
    });
  }

  function showFinished(state, record) {
    view.showFinished(state);
    finishedStatsPending = true;
    navigation.commit({ tangoPage: 'finished' }, { record });
  }

  function refreshFinished(data, now) {
    const state = session.current();
    if (state?.phase !== 'finished') return;
    if (finishedStatsPending) {
      view.renderFinishedStats(state, data, session.confirmedMasteries(data.progress));
      finishedStatsPending = false;
    }
    const daily = state.mode === 'free' ? null : dailyStudy(recordsFor(materials, data, state.type, now), state.type);
    view.showFinishedReview(daily?.mode === 'today' && daily.enabled);
  }

  function rate(rating) {
    if (page() !== 'study' || session.current()?.phase !== 'answer') return;
    void navigation.run(async isCurrent => {
      view.setSaving(true);
      try {
        const state = await session.rate(rating);
        if (!state) return;
        requestPersistence();
        speech.stop();
        if (!isCurrent()) return;
        if (state.phase === 'finished') {
          showFinished(state, 'push');
          const data = await readData(db);
          if (isCurrent()) refreshFinished(data, Date.now());
        } else {
          view.render(state);
        }
      } catch (error) {
        if (!(error instanceof StudyDayChangedError)) throw error;
        if (isCurrent()) {
          speech.stop();
          view.render(session.current());
        }
      } finally {
        view.setSaving(false);
      }
    });
  }

  function restore(state) {
    if (page() !== 'study' || state?.tangoPage !== 'study') return false;
    const current = session.restore(state);
    if (!current) return false;
    navigation.commit(state, { focus: false });
    view.render(current);
    return true;
  }

  function recover() {
    const state = session.current();
    if (page() !== 'study' || !state) return;
    if (state.phase === 'finished') showFinished(state, 'replace');
    else view.render(state);
  }

  document.querySelectorAll('.mode [data-mode], [data-daily-study]').forEach(button => {
    button.addEventListener('click', () => {
      if (page() === 'home') start(button.closest('.mode').dataset.type, button.dataset.mode);
    });
  });
  $('finished-today-review').addEventListener('click', () => {
    const state = session.current();
    if (page() === 'finished' && state?.phase === 'finished') start(state.type, 'today');
  });
  $('reveal').addEventListener('click', () => {
    if (!isStudyIdle()) return;
    const state = session.reveal();
    if (state) view.render(state);
  });
  $('open-example').addEventListener('click', () => {
    if (!isStudyIdle()) return;
    const state = session.openExample();
    if (!state) return;
    speech.stop();
    navigation.commit({ tangoPage: 'study', studyId: state.id, exampleId: state.position },
      { record: 'push', focus: false });
    view.render(state);
  });
  closeExample.addEventListener('click', () => {
    if (isStudyIdle() && session.current()?.phase.endsWith('-example') && navigation.back()) {
      closeExample.disabled = true;
    }
  });
  if (speech.available) {
    $('read-question').addEventListener('click', () => {
      const state = session.current();
      if (isStudyIdle() && state?.type !== 'grammar' && ['question', 'answer'].includes(state?.phase)) {
        speech.toggle($('read-question'), state.card.word ?? state.card.sentence, '問題');
      }
    });
    $('read-example').addEventListener('click', () => {
      const state = session.current();
      if (isStudyIdle() && state?.phase.endsWith('-example')) {
        speech.toggle($('read-example'), state.example.sentence, '例文');
      }
    });
  }

  function clear() {
    session.clear();
    view.clear();
    finishedStatsPending = false;
  }

  return { restore, recover, refreshFinished, clear };
}

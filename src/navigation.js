export const regularPages = ['home', 'dashboard', 'achievements', 'settings', 'word-index', 'sentence-index'];

export function createNavigation(history, { restore, show, onPop, onStart, onError, onRestoreError }) {
  let route;
  let busy = false;
  let pendingHistory;
  let returning = false;

  function isIdle() {
    return !busy && !returning && !pendingHistory;
  }

  function commit(next, { record = 'none', focus = true, focusTarget } = {}) {
    if (pendingHistory) return;
    if (record === 'push') history.pushState(next, '');
    if (record === 'replace') history.replaceState(next, '');
    const previous = route?.tangoPage;
    route = next;
    show(next.tangoPage, previous, focus, focusTarget);
  }

  async function execute(action, restoring = false) {
    const isCurrent = () => !pendingHistory;
    onStart();
    try {
      await action(isCurrent);
    } catch (error) {
      if (!isCurrent()) return;
      if (restoring && route) {
        history.replaceState(route, '');
        onRestoreError();
      }
      onError(error);
    }
  }

  async function drain(action) {
    busy = true;
    try {
      if (action) await execute(action);
      // A popstate already changed the browser's entry. Only restore the latest one.
      while (pendingHistory) {
        const { state } = pendingHistory;
        pendingHistory = undefined;
        await execute(isCurrent => restore(state, isCurrent), true);
      }
    } finally {
      busy = false;
    }
  }

  function run(action) {
    if (isIdle()) return drain(action);
  }

  function pop(state) {
    returning = false;
    pendingHistory = { state };
    onPop();
    if (!busy) return drain();
  }

  function back() {
    if (!isIdle()) return false;
    returning = true;
    try {
      history.back();
      return true;
    } catch (error) {
      returning = false;
      onError(error);
      return false;
    }
  }

  return { current: () => route, isIdle, commit, run, pop, back };
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { createNavigation } from '../src/navigation.js';

function setup(restore = (state, isCurrent, navigation) => {
  if (isCurrent()) navigation.commit(state);
}) {
  const pushes = [];
  const replacements = [];
  const errors = [];
  let backs = 0;
  const history = {
    back: () => { backs++; },
    pushState: state => pushes.push(state),
    replaceState: state => replacements.push(state),
  };
  const navigation = createNavigation(history, {
    restore: (state, isCurrent) => restore(state, isCurrent, navigation),
    show() {},
    onPop() {},
    onStart() {},
    onError: error => errors.push(error.message),
    onRestoreError() {},
  });
  return { navigation, pushes, replacements, errors, backs: () => backs };
}

test('排他処理中の複数の履歴移動では最後の移動先を適用する', async () => {
  const restored = [];
  const { navigation, pushes } = setup((state, isCurrent, nav) => {
    restored.push(state);
    if (isCurrent()) nav.commit(state);
  });
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const pending = navigation.run(async isCurrent => {
    await waiting;
    assert.equal(isCurrent(), false);
    navigation.commit({ tangoPage: 'finished' }, { record: 'push' });
  });
  assert.equal(navigation.isIdle(), false);
  assert.equal(navigation.run(() => assert.fail('処理中に開始した')), undefined);
  navigation.pop({ tangoPage: 'home' });
  const settings = { tangoPage: 'settings' };
  navigation.pop(settings);
  release();
  await pending;
  assert.deepEqual(restored, [settings]);
  assert.deepEqual(pushes, []);
  assert.equal(navigation.current(), settings);
  assert.equal(navigation.isIdle(), true);
});

test('履歴による画面読み込みも後続の履歴移動で上書きできる', async () => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const rendered = [];
  const { navigation } = setup(async (state, isCurrent, nav) => {
    if (state.tangoPage === 'achievements') await waiting;
    if (!isCurrent()) return;
    rendered.push(state.tangoPage);
    nav.commit(state);
  });
  const restoring = navigation.pop({ tangoPage: 'achievements' });
  navigation.pop({ tangoPage: 'home' });
  release();
  await restoring;
  assert.deepEqual(rendered, ['home']);
  assert.equal(navigation.current().tangoPage, 'home');
});

test('戻る操作の連打を抑止し、履歴復元の失敗後に操作を再開できる', async () => {
  const { navigation, replacements, errors, backs } = setup(async () => {
    throw new Error('read failed');
  });
  const current = { tangoPage: 'study', studyId: 'session', exampleId: 0 };
  navigation.commit(current, { record: 'push' });
  assert.equal(navigation.back(), true);
  assert.equal(navigation.back(), false);
  assert.equal(backs(), 1);
  assert.equal(navigation.isIdle(), false);
  await navigation.pop({ tangoPage: 'study', studyId: 'session' });
  assert.equal(navigation.current(), current);
  assert.deepEqual(replacements, [current]);
  assert.deepEqual(errors, ['read failed']);
  assert.equal(navigation.isIdle(), true);
});

test('処理が失敗しても排他状態を解除し、後続の処理を実行できる', async () => {
  const { navigation, errors } = setup();
  await navigation.run(async () => { throw new Error('save failed'); });
  assert.deepEqual(errors, ['save failed']);
  assert.equal(navigation.isIdle(), true);
  await navigation.run(() => navigation.commit({ tangoPage: 'home' }));
  assert.equal(navigation.current().tangoPage, 'home');
});

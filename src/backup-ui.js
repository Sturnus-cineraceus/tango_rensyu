import { $ } from './dom.js';
import { createBackupFile, downloadBackup } from './backup.js';
import { claimBackupReminder, readBackupSnapshot, recordBackupOperation, restoreData, validateBackup } from './storage.js';

export function bindBackup({ db, navigation, openSettings, renderSettings, requestPersistence, tell }) {
  const toast = $('backup-reminder');
  const status = $('backup-reminder-status');
  let reminder;
  let homeVisit = 0;

  function close() {
    if (!reminder) return;
    clearTimeout(reminder.timer);
    reminder = undefined;
    if (toast.contains(document.activeElement)) $('home').querySelector('h1').focus();
    toast.hidden = true;
    status.textContent = '';
  }

  function invalidateCheck() {
    homeVisit++;
  }

  function leaveHome() {
    invalidateCheck();
    close();
  }

  function check() {
    const visit = homeVisit;
    const canDisplay = () => visit === homeVisit && navigation.current()?.tangoPage === 'home' && !document.hidden;
    if (!canDisplay()) return;
    void claimBackupReminder(db, () => {
      if (!canDisplay()) return false;
      close();
      toast.hidden = false;
      status.textContent = toast.querySelector('h2').textContent + '。' + toast.querySelector('p').textContent;
      const visible = {};
      reminder = visible;
      visible.timer = setTimeout(() => { if (reminder === visible) close(); }, 12000);
      return true;
    }).catch(error => { if (canDisplay()) tell(error.message, true); });
  }

  function runInSettings(action) {
    if (navigation.current()?.tangoPage === 'settings') void navigation.run(action);
  }

  $('export').addEventListener('click', () => runInSettings(async isCurrent => {
    const { data, revision } = await readBackupSnapshot(db);
    if (!isCurrent()) return;
    downloadBackup(createBackupFile(data));
    await recordBackupOperation(db, revision);
  }));
  $('backup-reminder-go').addEventListener('click', () => openSettings($('backup-heading')));
  $('backup-reminder-close').addEventListener('click', close);
  $('restore-form').addEventListener('submit', event => {
    event.preventDefault();
    const form = event.currentTarget;
    runInSettings(async isCurrent => {
      const file = $('restore-file').files[0];
      if (!file) return;
      let parsed;
      try {
        parsed = JSON.parse(await file.text());
      } catch {
        throw new Error('バックアップをJSONとして読み込めませんでした。');
      }
      if (!isCurrent()) return;
      const backup = validateBackup(parsed);
      if (!window.confirm('現在の学習記録と設定を、バックアップの内容で上書きしますか？')) return;
      await restoreData(db, backup);
      requestPersistence();
      if (!isCurrent()) return;
      renderSettings(backup);
      form.reset();
      tell('バックアップを復元しました。');
    });
  });

  return { check, invalidateCheck, leaveHome };
}

import { localDay } from './study.js';

export function createBackupFile(data, now = Date.now()) {
  return new File([JSON.stringify(data, null, 2)], `tango-backup-${localDay(now)}.json`, {
    type: 'application/json',
  });
}

export function canShareBackup(file) {
  try {
    return typeof navigator.share === 'function' && typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

export function downloadBackup(file) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

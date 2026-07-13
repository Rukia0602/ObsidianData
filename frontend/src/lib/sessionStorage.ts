import { STORAGE_KEYS } from '@/lib/brand';

export function saveActiveDatasetId(fileId: string) {
  sessionStorage.setItem(STORAGE_KEYS.activeDataset, fileId);
}

export function loadActiveDatasetId(): string | null {
  return sessionStorage.getItem(STORAGE_KEYS.activeDataset);
}

export function clearActiveSession() {
  sessionStorage.removeItem(STORAGE_KEYS.activeDataset);
  sessionStorage.removeItem(STORAGE_KEYS.activeSession);
  sessionStorage.removeItem(STORAGE_KEYS.activeSessionLegacy);
}

export function clearLegacyLocalData() {
  sessionStorage.removeItem(STORAGE_KEYS.activeSession);
  sessionStorage.removeItem(STORAGE_KEYS.activeSessionLegacy);
  localStorage.removeItem(STORAGE_KEYS.analysisHistory);

  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const key = localStorage.key(index);
    if (key?.startsWith(`${STORAGE_KEYS.dashboardLayoutPrefix}:`)) {
      localStorage.removeItem(key);
    }
    if (key?.startsWith(STORAGE_KEYS.dashboardLayoutLegacyPrefix)) {
      localStorage.removeItem(key);
    }
  }
}

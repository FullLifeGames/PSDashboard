import { UI_SCALE_STEPS, type UiScaleSetting } from './ui-scale';
import { readStored, removeStored, writeStored } from './browser-storage';

export const UI_SCALE_STORAGE_KEY = 'ps-replay-interceptor:ui-scale';

export function parseUiScale(raw: string | null | undefined): UiScaleSetting {
  const value = Number(raw);
  return UI_SCALE_STEPS.find(step => step === value) ?? 'auto';
}

export function readUiScale(): UiScaleSetting {
  return parseUiScale(readStored(UI_SCALE_STORAGE_KEY));
}

export function writeUiScale(setting: UiScaleSetting): void {
  if (setting === 'auto') removeStored(UI_SCALE_STORAGE_KEY);
  else writeStored(UI_SCALE_STORAGE_KEY, String(setting));
}

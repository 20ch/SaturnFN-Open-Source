import { validResolution } from '@shared/resolution';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { LANGUAGES } from '@shared/i18n';
import { normalizePreferredItemSlots } from '@shared/preferred-item-slots';
import type { Language, LauncherSettings, SetupStep } from '@shared/types';

export const DEFAULT_SETTINGS: LauncherSettings = { introSeen: false, setupStep: 'pseudo', buildRoot: null, installDir: null, lastLaunchedBuildRoot: null, language: null, bubbleWrapBuilds: false, performanceMode: false, stretchedResolution: '', resetOnRelease: false, disablePreEdit: false, dualKeybinds: false, preferredItemSlots: normalizePreferredItemSlots(null) };
const STEPS: SetupStep[] = ['pseudo', 'checks', 'build', 'prepare', 'done'];

function clean(value: unknown): LauncherSettings {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const path = (key: string) => typeof input[key] === 'string' ? input[key] as string : null;
  return {
    introSeen: input.introSeen === true,
    setupStep: STEPS.includes(input.setupStep as SetupStep) ? input.setupStep as SetupStep : DEFAULT_SETTINGS.setupStep,
    buildRoot: path('buildRoot'),
    ...(path('liteImages') && { liteImages: path('liteImages')! }),
    ...(path('standardBuildRoot') && { standardBuildRoot: path('standardBuildRoot')! }),
    installDir: path('installDir'),
    lastLaunchedBuildRoot: path('lastLaunchedBuildRoot'),
    language: LANGUAGES.includes(input.language as Language) ? input.language as Language : null,
    bubbleWrapBuilds: input.bubbleWrapBuilds === true,
    stretchedResolution: validResolution(input.stretchedResolution) ? input.stretchedResolution : '',
    performanceMode: input.performanceMode === true,
    resetOnRelease: input.resetOnRelease === true,
    disablePreEdit: input.disablePreEdit === true,
    dualKeybinds: input.dualKeybinds === true,
    preferredItemSlots: normalizePreferredItemSlots(input.preferredItemSlots),
  };
}

export function loadSettings(file: string): LauncherSettings {
  try { return clean(JSON.parse(readFileSync(file, 'utf8'))); } catch { return clean(DEFAULT_SETTINGS); }
}

export function saveSettings(file: string, patch: Partial<LauncherSettings>): LauncherSettings {
  const settings = clean({ ...loadSettings(file), ...patch });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file + '.tmp', JSON.stringify(settings, null, 2));
  renameSync(file + '.tmp', file);
  return settings;
}

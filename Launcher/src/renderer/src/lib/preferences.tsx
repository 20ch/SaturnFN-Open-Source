import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { saturn } from './launcher';

export type Preferences = {
  language: 'fr' | 'en';
  fps: 30 | 60;
  afterLaunch: 'keep' | 'minimize' | 'close';
  lite: boolean;
  frost: number;
  /** The Christmas decoration, shown only during the season (components/Christmas.tsx). */
  christmas: boolean;
};

export const PREFERENCES_STORAGE_KEY = 'saturnfn.preferences.v1';
const LEGACY_PREFERENCES_STORAGE_KEY = 'saturnfn.beta.preferences.v1';

function defaultLanguage(): Preferences['language'] {
  if (saturn?.initialLanguage) return saturn.initialLanguage;
  return typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('fr') ? 'fr' : 'en';
}

/** Treat saved browser data as untrusted; accept only the supported settings. */
export function sanitizePreferences(input: unknown, language: Preferences['language'] = defaultLanguage()): Preferences {
  const saved = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  return {
    language: saved.language === 'fr' || saved.language === 'en' ? saved.language : language,
    fps: saved.fps === 30 ? 30 : 60,
    afterLaunch: saved.afterLaunch === 'minimize' || saved.afterLaunch === 'close' ? saved.afterLaunch : 'keep',
    lite: typeof saved.lite === 'boolean' ? saved.lite : false,
    frost: typeof saved.frost === 'number' && Number.isFinite(saved.frost) ? Math.round(Math.min(100, Math.max(0, saved.frost))) : 75,
    christmas: typeof saved.christmas === 'boolean' ? saved.christmas : true,
  };
}

function loadPreferences(): Preferences {
  try {
    return sanitizePreferences(JSON.parse(localStorage.getItem(PREFERENCES_STORAGE_KEY) ?? localStorage.getItem(LEGACY_PREFERENCES_STORAGE_KEY) ?? 'null'));
  } catch {
    return sanitizePreferences(null);
  }
}

type PreferencesContextValue = {
  preferences: Preferences;
  updatePreferences(patch: Partial<Preferences>): void;
  t(fr: string, en: string): string;
  /** Failed native synchronization or persistence is visible to the Settings UI. */
  error: string | null;
};

const PreferencesContext = createContext<PreferencesContextValue | null>(null);
const failureMessage = (failure: unknown) => failure instanceof Error ? failure.message : String(failure);

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState(loadPreferences);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [languageError, setLanguageError] = useState<string | null>(null);
  const [behaviorError, setBehaviorError] = useState<string | null>(null);

  const updatePreferences = useCallback((patch: Partial<Preferences>) => {
    setPreferences(current => sanitizePreferences({ ...current, ...patch }, current.language));
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(preferences));
      setStorageError(null);
    } catch (failure) {
      setStorageError(failureMessage(failure));
    }
  }, [preferences]);

  useEffect(() => {
    document.documentElement.lang = preferences.language;
    let active = true;
    setLanguageError(null);
    const nativeApi = saturn;
    if (nativeApi) {
      void Promise.resolve().then(() => nativeApi.updateSettings({ language: preferences.language })).catch(failure => {
        if (active) setLanguageError(failureMessage(failure));
      });
    }
    return () => { active = false; };
  }, [preferences.language]);

  useEffect(() => {
    let active = true;
    setBehaviorError(null);
    const beta = typeof window === 'undefined' ? undefined : window.beta;
    if (beta) {
      void Promise.resolve().then(() => beta.setAfterLaunch(preferences.afterLaunch)).catch(failure => {
        if (active) setBehaviorError(failureMessage(failure));
      });
    }
    return () => { active = false; };
  }, [preferences.afterLaunch]);

  const t = useCallback((fr: string, en: string) => preferences.language === 'fr' ? fr : en, [preferences.language]);
  const error = [storageError, languageError, behaviorError].filter(Boolean).join(' · ') || null;
  const value = useMemo(() => ({ preferences, updatePreferences, t, error }), [preferences, updatePreferences, t, error]);
  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences(): PreferencesContextValue {
  const context = useContext(PreferencesContext);
  if (!context) throw new Error('usePreferences must be used inside PreferencesProvider');
  return context;
}

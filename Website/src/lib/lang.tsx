import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

// The site speaks French and English. ?lang= wins, then the visitor's last choice, then the browser's languages:
// a browser that lists French before English gets French, everyone else English.
export type Lang = 'fr' | 'en';
const STORAGE_KEY = 'saturnfn-lang';

function initialLang(): Lang {
  const asked = new URLSearchParams(location.search).get('lang');
  if (asked === 'fr' || asked === 'en') return asked;
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'fr' || saved === 'en') return saved;
  } catch { /* private mode */ }
  for (const language of navigator.languages ?? [navigator.language]) {
    if (/^fr\b/i.test(language)) return 'fr';
    if (/^en\b/i.test(language)) return 'en';
  }
  return 'en';
}

const META: Record<Lang, { title: string; description: string }> = {
  fr: { title: 'SaturnFN, la saison 13 sur Mac',
    description: 'SaturnFN fait revivre Fortnite chapitre 2, saison 3 sur Mac : l’île inondée, la boutique, l’Arène et des parties entre amis.' },
  en: { title: 'SaturnFN, Season 13 on Mac',
    description: 'SaturnFN brings Fortnite Chapter 2, Season 3 back to the Mac: the flooded island, the shop, Arena and matches with friends.' },
};

type LangContext = { lang: Lang; setLang: (lang: Lang) => void; t: <T>(fr: T, en: T) => T };
const Context = createContext<LangContext | null>(null);

export function LangProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang);
  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try { localStorage.setItem(STORAGE_KEY, next); } catch { /* private mode */ }
    const url = new URL(location.href);
    if (url.searchParams.has('lang')) { url.searchParams.delete('lang'); history.replaceState(null, '', url); }
  }, []);
  useEffect(() => {
    const { title, description } = /^\/shop\/?$/.test(location.pathname)
      ? { title: lang === 'fr' ? 'Boutique · SaturnFN' : 'Shop · SaturnFN',
          description: lang === 'fr' ? 'Full Locker et pack Skeleton + Star Crown pour ton compte SaturnFN.' : 'Full Locker and Skeleton + Star Crown bundle for your SaturnFN account.' }
      : META[lang];
    document.documentElement.lang = lang;
    document.title = title;
    for (const selector of ['meta[name="description"]', 'meta[property="og:description"]'])
      document.querySelector(selector)?.setAttribute('content', description);
    document.querySelector('meta[property="og:title"]')?.setAttribute('content', title);
  }, [lang]);
  const t = useCallback(<T,>(fr: T, en: T) => lang === 'fr' ? fr : en, [lang]);
  return <Context.Provider value={{ lang, setLang, t }}>{children}</Context.Provider>;
}

export function useLang() {
  const context = useContext(Context);
  if (!context) throw new Error('useLang outside LangProvider');
  return context;
}

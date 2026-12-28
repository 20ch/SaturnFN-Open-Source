import { Fragment, useMemo, type ReactNode } from 'react';
import { formatBytes, formatDate, formatEta, formatNumber, formatSpeed } from '@shared/format';
import { LOCALES, translate, type Params } from '@shared/i18n';
import { useLauncher } from './store';

/** The window's text in the launcher's language: `t` for a sentence (French, its own key), `rich` when its
 *  {placeholders} are elements, and the formats of that language. */
export function useI18n() {
  const { language } = useLauncher();
  return useMemo(() => ({
    language,
    locale: LOCALES[language],
    t: (text: string, params?: Params) => translate(language, text, params),
    rich: (text: string, nodes: Record<string, ReactNode>): ReactNode =>
      translate(language, text).split(/\{(\w+)\}/).map((part, index) => <Fragment key={index}>{index % 2 ? nodes[part] ?? `{${part}}` : part}</Fragment>),
    bytes: (value: number) => formatBytes(value, language),
    speed: (value: number) => formatSpeed(value, language),
    eta: (seconds: number | null) => formatEta(seconds, language),
    date: (iso: string) => formatDate(iso, language),
    number: (value: number) => formatNumber(value, language),
  }), [language]);
}

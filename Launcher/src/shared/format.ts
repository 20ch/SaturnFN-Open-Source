import { LOCALES, translate } from './i18n';
import type { Language } from './types';

const UNITS: Record<Language, string[]> = { fr: ['o', 'Ko', 'Mo', 'Go', 'To'], en: ['B', 'kB', 'MB', 'GB', 'TB'] };

/** Decimal units like the Finder: one decimal under 10, none above, with a decimal comma in French. */
export function formatBytes(bytes: number, language: Language = 'fr'): string {
  const units = UNITS[language];
  if (!Number.isFinite(bytes) || bytes < 1000) return `${Math.max(0, Math.round(bytes || 0))} ${units[0]}`;
  let unit = 0, value = bytes;
  while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit++; }
  const text = value < 10 ? value.toFixed(1).replace(/\.0$/, '').replace('.', language === 'fr' ? ',' : '.') : String(Math.round(value));
  return `${text} ${units[unit]}`;
}

export function formatSpeed(bytesPerSecond: number, language: Language = 'fr'): string {
  return `${formatBytes(bytesPerSecond, language)}/s`;
}

function hoursMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 60) return '< 1 min';
  return hoursMinutes(Math.floor(seconds / 60));
}

export function formatEta(seconds: number | null, language: Language = 'fr'): string {
  if (seconds === null || !Number.isFinite(seconds)) return '—';
  return translate(language, 'environ {duration}', { duration: hoursMinutes(Math.max(1, Math.round(seconds / 60))) });
}

export function formatDate(iso: string, language: Language = 'fr'): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(LOCALES[language], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(date);
}

/** A count with the language's grouping (13 500 / 13,500). */
export function formatNumber(value: number, language: Language = 'fr'): string {
  return value.toLocaleString(LOCALES[language]);
}

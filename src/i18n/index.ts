// Mehrsprachigkeit: Alle Texte der Oberfläche stehen in den Sprachdateien (de.json, en.json).
// Zugriff über t('bereich.schluessel', { platzhalter: wert }); Platzhalter im Text: {name}.
import de from './de.json';
import en from './en.json';

export type Lang = 'de' | 'en';

/** Verfügbare Sprachen mit ihrem Namen in der jeweiligen Sprache */
export const LANGUAGES: Record<Lang, string> = { de: 'Deutsch', en: 'English' };

type Dict = { [key: string]: string | Dict };

/** Alle Schlüssel der (deutschen) Referenzdatei, z. B. "toolbar.select" */
type Leaves<T, P extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${P}${K}` : Leaves<T[K], `${P}${K}.`>;
}[keyof T & string];
export type MsgKey = Leaves<typeof de>;

export type Params = Record<string, string | number | undefined>;

const DICTS: Record<Lang, Dict> = { de, en };
const STORAGE_LANG = 'packetviewer.lang.v1';

function readStored(): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_LANG);
  } catch {
    return null;
  }
}

/** Gespeicherte Wahl, sonst Browsersprache (Deutsch bei deutschem Browser, sonst Englisch). Ohne Browser: Deutsch. */
function detect(): Lang {
  const stored = readStored();
  if (stored === 'de' || stored === 'en') return stored;
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'de';
  const prefs = navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const p of prefs) {
    const base = (p ?? '').toLowerCase().split('-')[0];
    if (base === 'de' || base === 'en') return base;
  }
  return 'en';
}

let current: Lang = detect();

export function getLang(): Lang {
  return current;
}

/** Sprache umstellen und merken (die Oberfläche muss danach neu aufgebaut werden). */
export function setLang(lang: Lang): void {
  current = lang;
  try {
    localStorage.setItem(STORAGE_LANG, lang);
  } catch {
    /* Speicher nicht verfügbar – gilt dann nur bis zum Neuladen */
  }
}

function lookup(dict: Dict, key: string): string | undefined {
  let node: string | Dict | undefined = dict;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = node[part];
  }
  return typeof node === 'string' ? node : undefined;
}

function fill(text: string, params?: Params): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (m, name: string) => (name in params ? String(params[name] ?? '') : m));
}

/** Führt fn mit einer anderen Sprache aus (z. B. um einen Standardtext in jeder Sprache zu erzeugen). */
export function inLang<T>(lang: Lang, fn: () => T): T {
  const prev = current;
  current = lang;
  try {
    return fn();
  } finally {
    current = prev;
  }
}

/** Übersetzter Text zum Schlüssel; fehlt er in der aktuellen Sprache, wird Deutsch verwendet. */
export function t(key: MsgKey, params?: Params): string {
  const text = lookup(DICTS[current], key) ?? lookup(DICTS.de, key) ?? key;
  return fill(text, params);
}

/** Wie t(), aber für Schlüssel, die erst zur Laufzeit zusammengesetzt werden (z. B. "devices.pc"). */
export function tDyn(key: string, params?: Params): string {
  return t(key as MsgKey, params);
}

/** Einzahl/Mehrzahl: verwendet "<key>.one" bzw. "<key>.other"; {n} wird ersetzt. */
export function tn(key: string, n: number, params?: Params): string {
  const form = new Intl.PluralRules(current).select(n) === 'one' ? 'one' : 'other';
  return tDyn(`${key}.${form}`, { n, ...params });
}

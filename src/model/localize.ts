// Standard-Webseiten im Netz in die aktuelle Sprache bringen: Die Seiten werden beim Anlegen eines Servers
// bzw. Beispielnetzes fest ins Netz geschrieben. Wurde das Netz in einer anderen Sprache angelegt (oder danach
// umgestellt), werden nur die unveränderten Standardseiten übersetzt – selbst geschriebene Seiten bleiben.
// Ebenso Notizen, Bereichsbeschriftungen und Webseiten der Beispielnetze, solange sie unverändert sind.
// Gerätenamen bleiben bewusst, wie sie sind.
import { getLang, inLang, LANGUAGES, type Lang } from '../i18n';
import { defaultPage, type Topology } from './topology';
import { dmzNatPage, dmzPage, EXAMPLE_NETWORKS, schoolPage, vpnPage } from './example';

/** Webseiten, die NetworkPacketViewer selbst erzeugt */
const PAGES: (() => string)[] = [defaultPage, schoolPage, dmzPage, dmzNatPage, vpnPage];

let pageKeys: Map<string, string> | null = null;

/**
 * Mitgelieferte Standardseite (in irgendeiner Sprache) → sprachunabhängiger Schlüssel, sonst null.
 * Für Vergleiche, die ein Sprachwechsel nicht stören soll (Regel „Saubere Lösung“).
 */
export function builtinPageKey(page: string): string | null {
  if (!pageKeys) {
    pageKeys = new Map();
    for (const lang of Object.keys(LANGUAGES) as Lang[]) PAGES.forEach((gen, i) => pageKeys!.set(inLang(lang, gen), `builtin:${i}`));
  }
  return pageKeys.get(page) ?? null;
}

/** Texte der Beispielnetze: Text in Sprache „from“ → derselbe Text in Sprache „to“ (je Sprachpaar einmal berechnet) */
const exampleTexts = new Map<string, { notes: Map<string, string>; pages: Map<string, string> }>();

function exampleMap(from: Lang, to: Lang): { notes: Map<string, string>; pages: Map<string, string> } {
  const key = `${from}>${to}`;
  let m = exampleTexts.get(key);
  if (m) return m;
  m = { notes: new Map(), pages: new Map() };
  for (const build of Object.values(EXAMPLE_NETWORKS)) {
    // Dasselbe Beispiel in beiden Sprachen bauen: Notizen und Geräte stehen in derselben Reihenfolge
    const a = inLang(from, build);
    const b = inLang(to, build);
    a.notes?.forEach((n, i) => {
      const other = b.notes?.[i];
      if (other && other.kind === n.kind && other.text !== n.text) m!.notes.set(n.text, other.text);
    });
    a.devices.forEach((d, i) => {
      const pa = d.services?.http.page;
      const pb = b.devices[i]?.services?.http.page;
      if (pa && pb && pa !== pb) m!.pages.set(pa, pb);
    });
  }
  exampleTexts.set(key, m);
  return m;
}

/** Gibt true zurück, wenn etwas übersetzt wurde. */
export function localizeDefaults(topo: Topology): boolean {
  let changed = false;
  const others = (Object.keys(LANGUAGES) as Lang[]).filter((l) => l !== getLang());
  for (const from of others) {
    const pages = PAGES.map((gen) => [inLang(from, gen), gen()] as const);
    for (const d of topo.devices) {
      const http = d.services?.http;
      if (!http) continue;
      const hit = pages.find(([old]) => old === http.page);
      if (hit && hit[1] !== http.page) {
        http.page = hit[1];
        changed = true;
      }
    }
    // Notizen, Bereiche und Webseiten der Beispielnetze (nur unveränderte Texte)
    if (!topo.notes?.length && !topo.devices.some((d) => d.services?.http.page)) continue;
    const ex = exampleMap(from, getLang());
    for (const n of topo.notes ?? []) {
      const text = ex.notes.get(n.text);
      if (text !== undefined) {
        n.text = text;
        changed = true;
      }
    }
    for (const d of topo.devices) {
      const http = d.services?.http;
      const page = http ? ex.pages.get(http.page) : undefined;
      if (http && page !== undefined) {
        http.page = page;
        changed = true;
      }
    }
  }
  return changed;
}

// Standard-Webseiten im Netz in die aktuelle Sprache bringen: Die Seiten werden beim Anlegen eines Servers
// bzw. Beispielnetzes fest ins Netz geschrieben. Wurde das Netz in einer anderen Sprache angelegt (oder danach
// umgestellt), werden nur die unveränderten Standardseiten übersetzt – selbst geschriebene Seiten bleiben.
// Gerätenamen bleiben bewusst, wie sie sind.
import { getLang, inLang, LANGUAGES, type Lang } from '../i18n';
import { defaultPage, type Topology } from './topology';
import { dmzNatPage, dmzPage, schoolPage, vpnPage } from './example';

/** Webseiten, die PacketViewer selbst erzeugt */
const PAGES: (() => string)[] = [defaultPage, schoolPage, dmzPage, dmzNatPage, vpnPage];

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
  }
  return changed;
}

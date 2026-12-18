// Adressen im simulierten Browser: Links einer Seite gegen die aktuelle Adresse auflösen.
// Reine Logik (ohne DOM) – testbar. Adressen stehen ohne „http://“ (wie in der Adresszeile).

/** Adresse ohne Schema: „http://www.schule.lan/a“ → „www.schule.lan/a“ */
function bare(url: string): string {
  return url.trim().replace(/^https?:\/\//i, '');
}

/** Server-Teil der Adresse (Name, IP oder [IPv6]) */
function hostOf(url: string): string {
  const u = bare(url);
  if (u.startsWith('[')) return u.slice(0, u.indexOf(']') + 1);
  const slash = u.indexOf('/');
  return slash < 0 ? u : u.slice(0, slash);
}

/** Startseite des Servers der Adresse */
export function siteRoot(url: string): string {
  return `${hostOf(url)}/`;
}

/**
 * Ziel eines Links auf der Seite `base`: absolut (http://…), ab der Wurzel (/datei) oder relativ (datei).
 * Anker, mailto: usw. → null (bleiben ohne Wirkung).
 */
export function resolveLink(base: string, href: string): string | null {
  const h = href.trim();
  if (!h || h.startsWith('#') || (/^[a-z][a-z0-9+.-]*:/i.test(h) && !/^https?:/i.test(h))) return null;
  if (/^https?:\/\//i.test(h)) return bare(h);
  if (h.startsWith('//')) return h.slice(2);
  const host = hostOf(base);
  if (h.startsWith('/')) return host + h;
  // relativ: zum Verzeichnis der aktuellen Seite
  const path = bare(base).slice(host.length) || '/';
  const dir = path.slice(0, path.lastIndexOf('/') + 1) || '/';
  return host + dir + h;
}

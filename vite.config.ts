import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

/** Einstellungen einer Schülerversion, aufbereitet von scripts/schueler.mjs (Umgebungsvariable PV_UNIT) */
interface UnitBuild {
  id: string;
  title: string;
  tasks: string[];
  folders: string[];
  /** Einzelaufgaben und Sammlungen gemischt, in der Reihenfolge fürs Menü (fehlt bei älteren Builds) */
  order?: string[];
  /** Inhalt eigener .pva-Dateien */
  files: string[];
  /** Kürzel der Beispielnetze; leer = Menü „Beispiel“ ausblenden */
  networks: string[];
  teacher: boolean;
  start: 'task' | 'empty' | 'example';
}

interface CatalogEntry {
  id: string;
  fn: string;
  i18n: string;
}

const src = (p: string) => fileURLToPath(new URL(`./src/${p}`, import.meta.url)).replace(/\\/g, '/');

/**
 * Schülerversion: Ersetzt src/task/catalog.ts durch die gewählten Aufgaben und Ordner. Nicht gewählte
 * Aufgaben (samt Musterlösung und Regeln) werden nicht importiert und fallen beim Build heraus; ihre
 * Texte werden aus den Sprachdateien entfernt.
 */
function unitPlugin(unit: UnitBuild): Plugin {
  const catalog = JSON.parse(readFileSync(src('task/catalog.json'), 'utf8')) as { tasks: CatalogEntry[]; folders: CatalogEntry[]; networks: (CatalogEntry & { label: string })[] };
  const pick = (list: CatalogEntry[], ids: string[]) =>
    ids.map((id) => {
      const e = list.find((x) => x.id === id);
      if (!e) throw new Error(`Unbekanntes Kürzel: ${id}`);
      return e;
    });
  const tasks = pick(catalog.tasks, unit.tasks);
  const folders = pick(catalog.folders, unit.folders);
  const networks = unit.networks.map((id) => {
    const e = catalog.networks.find((x) => x.id === id);
    if (!e) throw new Error(`Unbekanntes Beispielnetz: ${id}`);
    return e;
  });
  // Menütexte (toolbar.exSmall, toolbar.exSmallTitle …) der nicht gewählten Beispielnetze
  const dropNetLabels = new Set(catalog.networks.filter((n) => !unit.networks.includes(n.id)).map((n) => n.label.split('.')[1]));
  const keep = new Set([...tasks, ...folders].map((e) => e.i18n));
  const drop = [...catalog.tasks, ...catalog.folders].map((e) => e.i18n).filter((k) => !keep.has(k));
  const catalogFile = src('task/catalog.ts');
  const code = `
import { decodeFile } from '${src('model/task.ts')}';
${tasks.length ? `import { ${tasks.map((e) => e.fn).join(', ')} } from '${src('task/examples.ts')}';` : ''}
${folders.length ? `import { ${folders.map((e) => e.fn).join(', ')} } from '${src('task/folders.ts')}';` : ''}
${networks.length ? `import { ${[...new Set(networks.map((e) => e.fn))].join(', ')} } from '${src('model/example.ts')}';` : ''}
export const UNIT = ${JSON.stringify({ id: unit.id, title: unit.title, teacher: unit.teacher, start: unit.start })};
// Eigene Aufgaben (.pva): nur die Aufgabe, keine Lösung
const own = ${JSON.stringify(unit.files)}.flatMap((text) => {
  try {
    const d = decodeFile(text);
    return d.kind === 'task' ? [{ task: d.file.task, solution: () => structuredClone(d.file.task.start) }] : [];
  } catch {
    return [];
  }
});
export const CATALOG_TASKS = [${tasks.map((e) => `${e.fn}()`).join(', ')}${tasks.length ? ', ' : ''}...own];
export const CATALOG_FOLDERS = [${folders.map((e) => `${e.fn}()`).join(', ')}];
// Reihenfolge im Menü: gewählte Aufgaben und Sammlungen wie angegeben, eigene Dateien am Ende
export const CATALOG_ORDER = [${(unit.order ?? [...unit.tasks, ...unit.folders])
    .map((id) => (unit.tasks.includes(id) ? `{ kind: 'task', index: ${unit.tasks.indexOf(id)} }` : `{ kind: 'folder', index: ${unit.folders.indexOf(id)} }`))
    .join(', ')}${unit.tasks.length + unit.folders.length ? ', ' : ''}...own.map((_, k) => ({ kind: 'task', index: ${tasks.length} + k }))];
export const CATALOG_NETWORKS = ${networks.length ? `{ ${networks.map((e) => `${JSON.stringify(e.id)}: ${e.fn}`).join(', ')} }` : 'null'};
`;
  return {
    name: 'packetviewer-unit',
    enforce: 'pre',
    load(id) {
      if (id.replace(/\\/g, '/').split('?')[0] === catalogFile) return code;
      return null;
    },
    transform(text, id) {
      // Texte der nicht gewählten Aufgaben aus den Sprachdateien entfernen
      if (!/\/src\/i18n\/[a-z]+\.json$/.test(id.replace(/\\/g, '/'))) return null;
      const dict = JSON.parse(text);
      for (const key of drop) {
        const parts = key.split('.');
        const last = parts.pop()!;
        const parent = parts.reduce((o, p) => o?.[p], dict);
        if (parent) delete parent[last];
      }
      if (dict.toolbar) for (const k of Object.keys(dict.toolbar)) if (dropNetLabels.has(k.replace(/Title$/, ''))) delete dict.toolbar[k];
      return { code: JSON.stringify(dict), map: null };
    },
  };
}

const unit = process.env.PV_UNIT ? (JSON.parse(process.env.PV_UNIT) as UnitBuild) : null;

// Der Build erzeugt eine einzige HTML-Datei (dist/index.html), die per Doppelklick offline läuft.
export default defineConfig({
  base: './',
  plugins: [viteSingleFile(), ...(unit ? [unitPlugin(unit)] : [])],
});

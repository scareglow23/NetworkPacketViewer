import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { spawn } from 'node:child_process';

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

/**
 * Nur im Entwicklungsserver (npm run dev): Schnittstelle für das Fenster „Schülerversion bauen“.
 * Speichert die Einstellungen in schueler/<name>.json und ruft scripts/schueler.mjs auf, wie auf der Kommandozeile.
 *   GET  /__pv/units                 gespeicherte Einstellungen (Vorlagen)
 *   POST /__pv/units/build           { name, cfg, uploads: [{ name, text }] } → { ok, out, file, log }
 *   GET  /__pv/units/file            zuletzt gebaute Schülerdatei herunterladen
 *   POST /__pv/units/reveal          zuletzt gebaute Datei im Explorer zeigen
 *   POST /__pv/units/pick-folder     Windows-Dialog „Ordner wählen“ → { path }
 */
function unitBuilderPlugin(): Plugin {
  const root = fileURLToPath(new URL('.', import.meta.url));
  const unitDir = join(root, 'schueler');
  const distDir = join(unitDir, 'dist');
  /** Zuletzt gebaute Datei (vollständiger Pfad): nur diese lässt sich herunterladen bzw. im Ordner zeigen */
  let lastOut = '';
  const json = (res: import('node:http').ServerResponse, status: number, body: unknown) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(body));
  };
  const readBody = (req: import('node:http').IncomingMessage) =>
    new Promise<string>((resolve, reject) => {
      let data = '';
      req.setEncoding('utf8');
      req.on('data', (c: string) => (data += c));
      req.on('end', () => resolve(data));
      req.on('error', reject);
    });
  /** Dateiname ohne Pfadanteile und ohne Sonderzeichen, die Windows nicht erlaubt */
  const safeName = (s: string) => basename(String(s)).replace(/[\\/:*?"<>|]/g, '_');
  return {
    name: 'packetviewer-unit-builder',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? '', 'http://localhost');
        if (!url.pathname.startsWith('/__pv/units')) return next();
        try {
          if (req.method === 'GET' && url.pathname === '/__pv/units') {
            const units = existsSync(unitDir)
              ? readdirSync(unitDir)
                  .filter((f) => f.endsWith('.json'))
                  .flatMap((f) => {
                    try {
                      return [{ name: f.replace(/\.json$/, ''), cfg: JSON.parse(readFileSync(join(unitDir, f), 'utf8')) }];
                    } catch {
                      return [];
                    }
                  })
              : [];
            return json(res, 200, units);
          }
          if (req.method === 'POST' && url.pathname === '/__pv/units/build') {
            const body = JSON.parse(await readBody(req)) as { name: string; cfg: Record<string, unknown>; uploads?: { name: string; text: string }[] };
            if (!/^[\w-]+$/.test(body.name ?? '')) return json(res, 400, { ok: false, log: 'Ungültiger Kurzname (nur Buchstaben, Ziffern, - und _).' });
            mkdirSync(unitDir, { recursive: true });
            // Hochgeladene eigene Aufgaben neben die Einstellungen legen: schueler/<name>-dateien/
            const files = Array.isArray(body.cfg.dateien) ? (body.cfg.dateien as string[]) : [];
            if (body.uploads?.length) {
              const dir = join(unitDir, `${body.name}-dateien`);
              mkdirSync(dir, { recursive: true });
              for (const u of body.uploads) {
                const f = safeName(u.name);
                writeFileSync(join(dir, f), u.text);
                const rel = `${body.name}-dateien/${f}`;
                if (!files.includes(rel)) files.push(rel);
              }
            }
            const cfg = { ...body.cfg, dateien: files };
            writeFileSync(join(unitDir, `${body.name}.json`), JSON.stringify(cfg, null, 2) + '\n');
            // Bauen wie auf der Kommandozeile, in einem eigenen Prozess (eigene Umgebung PV_UNIT).
            // NODE_ENV=production: Der Entwicklungsserver setzt development, das würde sonst vererbt (Entwicklungs-Build)
            const child = spawn(process.execPath, [join(root, 'scripts', 'schueler.mjs'), body.name], { cwd: root, env: { ...process.env, PV_UNIT: '', NODE_ENV: 'production' } });
            let log = '';
            child.stdout.on('data', (d) => (log += d));
            child.stderr.on('data', (d) => (log += d));
            const code = await new Promise<number>((resolve) => child.on('close', (c) => resolve(c ?? 1)));
            const out = /Fertig: (.+)/.exec(log)?.[1]?.trim() ?? '';
            if (code === 0 && out) lastOut = out;
            return json(res, 200, { ok: code === 0 && !!out, out, file: out ? basename(out) : '', dateien: files, log: log.trim() });
          }
          if (req.method === 'GET' && url.pathname === '/__pv/units/file') {
            const p = lastOut;
            if (!p || !existsSync(p)) return json(res, 404, { ok: false });
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(basename(p))}`);
            return res.end(readFileSync(p));
          }
          if (req.method === 'POST' && url.pathname === '/__pv/units/reveal') {
            const p = lastOut && existsSync(lastOut) ? lastOut : '';
            if (process.platform === 'win32') spawn('explorer.exe', p ? [`/select,${p}`] : [distDir], { detached: true });
            else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [p ? dirname(p) : distDir], { detached: true });
            return json(res, 200, { ok: true });
          }
          if (req.method === 'POST' && url.pathname === '/__pv/units/pick-folder') {
            if (process.platform !== 'win32') return json(res, 200, { ok: false, path: '' });
            const { start } = JSON.parse((await readBody(req)) || '{}') as { start?: string };
            // Windows-Dialog über PowerShell (STA), im Vordergrund; Pfad als UTF-8 zurück
            const ps = [
              '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
              'Add-Type -AssemblyName System.Windows.Forms',
              '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
              '$d.ShowNewFolderButton = $true',
              `$d.SelectedPath = $env:PV_START`,
              // Unsichtbares Hilfsfenster, das wirklich angezeigt wird und immer oben liegt: Der Dialog gehört ihm
              // und erscheint so vor dem Browser (sonst landet er dahinter, weil der Prozess im Hintergrund läuft)
              "$o = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; FormBorderStyle = 'None'; Opacity = 0; StartPosition = 'CenterScreen'; Width = 1; Height = 1 }",
              '$o.Show()',
              '$o.Activate()',
              '$r = $d.ShowDialog($o)',
              '$o.Close()',
              "if ($r -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }",
            ].join('; ');
            const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { env: { ...process.env, PV_START: start && existsSync(start) ? start : distDir } });
            let out = '';
            child.stdout.setEncoding('utf8');
            child.stdout.on('data', (d: string) => (out += d));
            await new Promise((resolve) => child.on('close', resolve));
            return json(res, 200, { ok: !!out.trim(), path: out.trim() });
          }
          return json(res, 404, { ok: false });
        } catch (e) {
          return json(res, 500, { ok: false, log: String(e) });
        }
      });
    },
  };
}

const unit = process.env.PV_UNIT ? (JSON.parse(process.env.PV_UNIT) as UnitBuild) : null;

// Der Build erzeugt eine einzige HTML-Datei (dist/index.html), die per Doppelklick offline läuft.
export default defineConfig({
  base: './',
  plugins: [viteSingleFile(), unitBuilderPlugin(), ...(unit ? [unitPlugin(unit)] : [])],
});

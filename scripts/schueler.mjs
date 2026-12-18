// Schülerversion bauen: eine einzige HTML-Datei, die nur die gewählten Aufgaben enthält.
//
//   npm run packagebuild                     Assistent: fragt alles ab, legt schueler/<name>.json an und baut
//   npm run packagebuild -- --liste          alle Kürzel von Aufgaben, Sammlungen und Beispielnetzen anzeigen
//   npm run packagebuild -- fehlersuche      baut schueler/fehlersuche.json → schueler/dist/<Titel>.html
//
// Aufbau der Einstellungen (schueler/<name>.json):
//   {
//     "titel": "Fehlersuche Klasse 10a",   Name der Datei und Titel im Browser (ohne Angabe: NetworkPacketViewer)
//     "aufgaben": ["dhcp", "dns"],          einzelne mitgelieferte Aufgaben (Kürzel)
//     "sammlungen": ["fehlersuche-1"],      Aufgabensammlungen (Kürzel; alter Name "ordner" geht auch)
//     "dateien": ["meine-aufgabe.pva"],     eigene Aufgaben, Pfad relativ zur Einstellungsdatei
//     "beispielnetze": false,               Menü „Beispiel“: false = ausblenden, true = alle Beispielnetze,
//                                           ["dhcp", "dns"] = nur diese (Kürzel: --liste)
//     "lehrkraft": false,                   Bereich „Für Lehrkräfte“ anzeigen?
//     "zielordner": "C:/Unterricht/10a",    wohin die fertige Datei kommt (ohne Angabe: schueler/dist;
//                                           relative Pfade gelten ab dem Ordner der Einstellungsdatei)
//     "start": "aufgabe"                    beim Öffnen: "aufgabe" = gleich die erste Aufgabe,
//                                           "leer" = leere Arbeitsfläche, Aufgabe über das Menü wählen,
//                                           "beispiel" = erstes der gewählten Beispielnetze
//   }
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve, basename, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const unitDir = join(root, 'schueler');
const catalog = JSON.parse(readFileSync(join(root, 'src/task/catalog.json'), 'utf8'));
const de = JSON.parse(readFileSync(join(root, 'src/i18n/de.json'), 'utf8'));
const lookup = (key) => key.split('.').reduce((o, p) => o?.[p], de);
const title = (key) => lookup(key)?.title ?? '';
const label = (key) => lookup(key) ?? key;

/** Nummern wie „2,3,13“ oder „1-4“ → 1-basierte Nummern; null bei ungültiger Eingabe */
function parseNumbers(text, max) {
  const nums = new Set();
  for (const part of text.split(/[\s,;]+/).filter(Boolean)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) return null;
    const [from, to] = [Number(m[1]), Number(m[2] ?? m[1])];
    // Bereich in der angegebenen Richtung („5-3“ = 5, 4, 3)
    const step = from <= to ? 1 : -1;
    for (let n = from; n !== to + step; n += step) {
      if (n < 1 || n > max) return null;
      nums.add(n);
    }
  }
  // Reihenfolge wie eingegeben (doppelte zählen beim ersten Vorkommen)
  return [...nums];
}

function printList() {
  console.log('Einzelne Aufgaben ("aufgaben", zusammen mit den Sammlungen in der gewünschten Reihenfolge):');
  for (const e of catalog.tasks) console.log(`  ${e.id.padEnd(24)} ${title(e.i18n)}`);
  console.log('\nAufgabensammlungen (ebenfalls in "aufgaben"):');
  for (const e of catalog.folders) console.log(`  ${e.id.padEnd(24)} ${title(e.i18n)}`);
  console.log('\nBeispielnetze ("beispielnetze"):');
  for (const e of catalog.networks) console.log(`  ${e.id.padEnd(24)} ${label(e.label)}`);
}

/** Titel, wenn keiner angegeben ist */
const DEFAULT_TITLE = 'NetworkPacketViewer';

const isTaskFile = (text) => {
  const t = text.trimStart();
  return t.startsWith('PVTASK1') || /"format"\s*:\s*"packetviewer-task"/.test(t);
};

// ---------- Assistent ----------

async function wizard() {
  // Zeilen über einen Iterator lesen: funktioniert auch, wenn die Antworten per Pipe kommen
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (q, def = '') => {
    process.stdout.write(def ? `${q} [${def}] ` : `${q} `);
    const { value, done } = await lines.next();
    if (done) {
      console.log('\nAbgebrochen.');
      process.exit(1);
    }
    if (!process.stdin.isTTY) console.log(value);
    return value.trim() || def;
  };
  const yesNo = async (q, def) => {
    for (;;) {
      const a = (await ask(`${q} (${def ? 'J/n' : 'j/N'})`)).toLowerCase();
      if (!a) return def;
      if (['j', 'ja', 'y', 'yes'].includes(a)) return true;
      if (['n', 'nein', 'no'].includes(a)) return false;
    }
  };

  console.log('Schülerversion anlegen – eine HTML-Datei, die nur die gewählten Aufgaben enthält.\n');
  const unitTitle = await ask('Titel (erscheint im Browser und als Dateiname), z. B. „Fehlersuche Klasse 10a“:', DEFAULT_TITLE);
  const slug =
    unitTitle
      .toLowerCase()
      .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'einheit';
  let name;
  for (;;) {
    name = (await ask('Kurzname der Einstellungsdatei:', slug)).replace(/\.json$/, '');
    if (!/^[\w-]+$/.test(name)) {
      console.log('  Bitte nur Buchstaben, Ziffern, - und _.');
      continue;
    }
    if (!existsSync(join(unitDir, `${name}.json`)) || (await yesNo(`  schueler/${name}.json gibt es schon – überschreiben?`, false))) break;
  }

  // Auswahl per Nummer
  const all = [...catalog.tasks.map((e) => ({ ...e, kind: 'task' })), ...catalog.folders.map((e) => ({ ...e, kind: 'folder' }))];
  console.log('\nEinzelne Aufgaben:');
  all.forEach((e, i) => {
    if (i === catalog.tasks.length) console.log('Aufgabensammlungen (alle Aufgaben der Sammlung):');
    console.log(`  ${String(i + 1).padStart(2)}  ${e.kind === 'folder' ? '📁 ' : ''}${title(e.i18n)}`);
  });
  let picked = [];
  for (;;) {
    const nums = parseNumbers(await ask('\nNummern in der gewünschten Reihenfolge, z. B. „13,2,3“ oder „1-4“ (leer = keine mitgelieferten):'), all.length);
    if (!nums) {
      console.log(`  Das verstehe ich nicht – bitte Nummern von 1 bis ${all.length}.`);
      continue;
    }
    picked = nums.map((n) => all[n - 1]);
    break;
  }
  if (picked.length) console.log('  Gewählt: ' + picked.map((e) => title(e.i18n)).join(', '));

  // Eigene Aufgaben
  const files = [];
  console.log('\nEigene Aufgaben (.pva): Pfad eingeben (auch per Drag & Drop ins Terminal), leer = fertig.');
  for (;;) {
    const a = (await ask(`  Datei ${files.length + 1}:`)).replace(/^["']|["']$/g, '').replace(/^& '(.*)'$/, '$1');
    if (!a) break;
    const abs = isAbsolute(a) ? a : resolve(process.cwd(), a);
    if (!existsSync(abs)) {
      console.log(`  Nicht gefunden: ${abs}`);
      continue;
    }
    if (!isTaskFile(readFileSync(abs, 'utf8'))) {
      console.log('  Das ist keine Aufgabendatei (.pva aus „Aufgabe exportieren“).');
      continue;
    }
    files.push(relative(unitDir, abs).replace(/\\/g, '/'));
  }
  // Ganz ohne Aufgaben geht auch: z. B. nur Beispielnetze oder eine leere Arbeitsfläche

  let networks = await yesNo('\nMenü „Beispiel“ mit Beispielnetzen anzeigen?', false);
  if (networks) {
    catalog.networks.forEach((e, i) => console.log(`  ${String(i + 1).padStart(2)}  ${label(e.label)}`));
    for (;;) {
      const nums = parseNumbers(await ask('Welche Beispielnetze? Nummern wie oben (leer = alle):'), catalog.networks.length);
      if (!nums) {
        console.log(`  Das verstehe ich nicht – bitte Nummern von 1 bis ${catalog.networks.length}.`);
        continue;
      }
      if (nums.length && nums.length < catalog.networks.length) {
        networks = nums.map((n) => catalog.networks[n - 1].id);
        console.log('  Gewählt: ' + nums.map((n) => label(catalog.networks[n - 1].label)).join(', '));
      }
      break;
    }
  }
  const teacher = await yesNo('Bereich „Für Lehrkräfte“ (Aufgaben erstellen/bearbeiten) anzeigen?', false);
  const firstNet = networks === true ? catalog.networks[0] : Array.isArray(networks) ? catalog.networks.find((e) => e.id === networks[0]) : null;
  console.log('Womit soll die Datei beim Öffnen starten?\n  1  gleich mit der ersten Aufgabe\n  2  mit einer leeren Arbeitsfläche (Aufgabe über das Menü „Aufgabe“ wählen)');
  if (firstNet) console.log(`  3  mit dem Beispielnetz „${label(firstNet.label)}“`);
  let start = '';
  while (!start) {
    const a = await ask('Auswahl:', '1');
    start = a === '1' ? 'aufgabe' : a === '2' ? 'leer' : a === '3' && firstNet ? 'beispiel' : '';
  }

  const cfg = {
    titel: unitTitle,
    // Einzelaufgaben und Sammlungen gemischt, in der gewählten Reihenfolge
    aufgaben: picked.map((e) => e.id),
    dateien: files,
    beispielnetze: networks,
    lehrkraft: teacher,
    start,
  };
  mkdirSync(unitDir, { recursive: true });
  const cfgPath = join(unitDir, `${name}.json`);
  writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
  console.log(`\nGespeichert: ${cfgPath}`);
  console.log(`Später erneut bauen: npm run packagebuild -- ${name}`);
  const build = await yesNo('Jetzt die Schülerdatei bauen?', true);
  rl.close();
  if (build) await buildUnit(cfgPath);
}

// ---------- Bauen ----------

async function buildUnit(cfgPath) {
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  } catch (e) {
    console.error(`${cfgPath} ist kein gültiges JSON: ${e.message}`);
    process.exit(1);
  }
  const id = basename(cfgPath, '.json');
  const list = (v) => (Array.isArray(v) ? v.map(String) : []);
  const errors = [];
  const check = (ids, known, what) => {
    for (const x of ids) if (!known.some((e) => e.id === x)) errors.push(`Unbekannte ${what}: "${x}" (Liste: npm run packagebuild -- --liste)`);
  };
  // "aufgaben": Einzelaufgaben und Sammlungen gemischt, in dieser Reihenfolge im Menü.
  // Ältere Dateien: "sammlungen" bzw. "ordner" kommen dahinter.
  const order = [...new Set([...list(cfg.aufgaben), ...list(cfg.sammlungen), ...list(cfg.ordner)])];
  for (const x of order) if (!catalog.tasks.some((e) => e.id === x) && !catalog.folders.some((e) => e.id === x)) errors.push(`Unbekannte Aufgabe oder Sammlung: "${x}" (Liste: npm run packagebuild -- --liste)`);
  const tasks = order.filter((x) => catalog.tasks.some((e) => e.id === x));
  const folders = order.filter((x) => catalog.folders.some((e) => e.id === x));
  const nets = cfg.beispielnetze === true ? catalog.networks.map((e) => e.id) : list(cfg.beispielnetze);
  check(nets, catalog.networks, 'Beispielnetz');
  if (cfg.start === 'beispiel' && !nets.length) errors.push('"start": "beispiel" braucht mindestens ein Beispielnetz ("beispielnetze").');
  const files = list(cfg.dateien).map((f) => {
    const p = resolve(dirname(cfgPath), f);
    if (!existsSync(p)) {
      errors.push(`Datei nicht gefunden: ${p}`);
      return '';
    }
    const text = readFileSync(p, 'utf8');
    if (!isTaskFile(text)) errors.push(`Keine Aufgabendatei (.pva): ${p}`);
    return text;
  });
  if (cfg.start !== undefined && !['aufgabe', 'leer', 'beispiel'].includes(cfg.start)) errors.push(`"start" muss "aufgabe", "leer" oder "beispiel" sein, nicht "${cfg.start}".`);
  if (errors.length) {
    for (const e of errors) console.error(e);
    process.exit(1);
  }

  const unit = {
    id,
    title: String(cfg.titel || DEFAULT_TITLE),
    tasks,
    folders,
    order,
    files,
    networks: nets,
    teacher: cfg.lehrkraft === true,
    // Ohne Aufgaben gibt es keine erste Aufgabe: dann mit leerer Arbeitsfläche starten
    start: cfg.start === 'beispiel' ? 'example' : cfg.start === 'leer' || (!tasks.length && !folders.length && !files.length) ? 'empty' : 'task',
  };
  console.log('Baue …');
  process.env.PV_UNIT = JSON.stringify(unit);
  const tmp = join(unitDir, 'dist', '.build');
  const { build } = await import('vite');
  await build({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'warn', build: { outDir: tmp, emptyOutDir: true } });
  const target = typeof cfg.zielordner === 'string' && cfg.zielordner.trim() ? resolve(dirname(cfgPath), cfg.zielordner.trim()) : join(unitDir, 'dist');
  const out = join(target, `${unit.title.replace(/[\\/:*?"<>|]/g, '_')}.html`);
  mkdirSync(dirname(out), { recursive: true });
  copyFileSync(join(tmp, 'index.html'), out);
  rmSync(tmp, { recursive: true, force: true });
  console.log(`Fertig: ${out}`);
  console.log(`  ${tasks.length} Aufgabe(n), ${folders.length} Sammlung(en), ${files.length} eigene Datei(en)` + `, Beispielnetze ${nets.length === catalog.networks.length ? 'alle' : nets.length || 'nein'}, Lehrkraft-Bereich ${unit.teacher ? 'ja' : 'nein'}, Start ${{ empty: 'leer', example: `mit Beispielnetz „${nets[0]}“`, task: 'mit Aufgabe' }[unit.start]}`);
}

// ---------- Start ----------

const arg = process.argv[2];
if (!arg) await wizard();
else if (arg === '--liste' || arg === '--help') {
  printList();
  console.log('\nAssistent: npm run packagebuild   ·   Bauen: npm run packagebuild -- <name>   (Einstellungen in schueler/<name>.json)');
} else {
  const cfgPath = existsSync(arg) ? resolve(arg) : join(unitDir, `${arg.replace(/\.json$/, '')}.json`);
  if (!existsSync(cfgPath)) {
    console.error(`Einstellungen nicht gefunden: ${cfgPath}`);
    process.exit(1);
  }
  await buildUnit(cfgPath);
}

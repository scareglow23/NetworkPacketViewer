// Fenster „Schülerversion bauen“ (nur im Entwicklungsserver, npm run dev).
// Stellt die Einstellungen zusammen wie der Assistent `npm run packagebuild` und lässt den Entwicklungsserver
// (vite.config.ts, Plugin packetviewer-unit-builder) schueler/<name>.json speichern und die Datei bauen.
// In gebauten Versionen fehlt dieses Modul: Es wird nur hinter import.meta.env.DEV geladen.
import catalog from '../task/catalog.json';
import { h, select } from './dom';
import { openModal } from './modal';
import { t, tDyn } from '../i18n';

/** Einstellungen wie in schueler/<name>.json */
interface UnitConfig {
  titel?: string;
  aufgaben?: string[];
  sammlungen?: string[];
  ordner?: string[];
  dateien?: string[];
  beispielnetze?: boolean | string[];
  lehrkraft?: boolean;
  start?: 'aufgabe' | 'leer' | 'beispiel';
  /** Wohin die fertige Datei kommt (leer = schueler/dist) */
  zielordner?: string;
}

interface BuildResult {
  ok: boolean;
  out?: string;
  file?: string;
  /** eigene Dateien, wie sie jetzt in den Einstellungen stehen */
  dateien?: string[];
  log?: string;
}

const slugOf = (title: string) =>
  title
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'einheit';

const entryTitle = (id: string): string => {
  const e = [...catalog.tasks, ...catalog.folders].find((x) => x.id === id);
  return e ? tDyn(`${e.i18n}.title`) : id;
};
const isFolder = (id: string) => catalog.folders.some((x) => x.id === id);

export function openUnitBuilder(): void {
  // ---------- Zustand ----------
  let order: string[] = []; // gewählte Aufgaben und Sammlungen in Reihenfolge des Anklickens
  let files: string[] = []; // bereits gespeicherte eigene Dateien (Pfad relativ zu schueler/)
  let uploads: { name: string; text: string }[] = []; // neu gewählte .pva-Dateien
  let nets: 'none' | 'all' | 'pick' = 'none';
  let pickedNets = new Set<string>();
  let nameTouched = false;

  // ---------- Felder ----------
  const titleIn = h('input', { type: 'text', value: 'NetworkPacketViewer' });
  const nameIn = h('input', { type: 'text', value: 'packetviewer', spellcheck: 'false' });
  titleIn.addEventListener('input', () => {
    if (!nameTouched) nameIn.value = slugOf(titleIn.value);
  });
  nameIn.addEventListener('input', () => (nameTouched = true));

  const taskBox = h('div', { class: 'ub-list' });
  const orderLine = h('p', { class: 'muted ub-order' });
  const fileList = h('div', { class: 'ub-files' });
  const fileIn = h('input', { type: 'file', accept: '.pva,.json', multiple: true, hidden: true });
  const netsSel = select(
    [
      ['none', t('unitBuilder.netsNone')],
      ['all', t('unitBuilder.netsAll')],
      ['pick', t('unitBuilder.netsPick')],
    ],
    'none',
    (v) => {
      nets = v as typeof nets;
      renderNets();
      renderStart();
    },
  );
  const netBox = h('div', { class: 'ub-nets' });
  const teacherBox = h('input', { type: 'checkbox' });
  let start: 'aufgabe' | 'leer' | 'beispiel' = 'aufgabe';
  const startWrap = h('span');
  const status = h('div', { class: 'ub-status' });
  const folderIn = h('input', { type: 'text', placeholder: t('unitBuilder.folderDefault'), spellcheck: 'false' });
  const pickBtn = h('button', {}, t('unitBuilder.pickFolder'));
  pickBtn.addEventListener('click', async () => {
    pickBtn.disabled = true;
    pickBtn.textContent = t('unitBuilder.pickOpen');
    try {
      const r = (await (await fetch('/__pv/units/pick-folder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ start: folderIn.value.trim() }) })).json()) as { ok: boolean; path: string };
      if (r.ok) folderIn.value = r.path;
    } catch {
      showStatus(false, t('unitBuilder.noServer'));
    } finally {
      pickBtn.disabled = false;
      pickBtn.textContent = t('unitBuilder.pickFolder');
    }
  });

  // ---------- Darstellung ----------
  const renderTasks = () => {
    const known = new Set<string>();
    const groups = catalog.topics
      .map((tp) => {
        const ids = [...tp.learn, ...tp.practice, ...tp.fault];
        ids.forEach((id) => known.add(id));
        return { label: tDyn(`toolbar.topics.${tp.id}`), ids };
      })
      .filter((g) => g.ids.length);
    const rest = [...catalog.tasks, ...catalog.folders].map((e) => e.id).filter((id) => !known.has(id));
    if (rest.length) groups.push({ label: t('unitBuilder.other'), ids: rest });
    taskBox.replaceChildren(
      ...groups.flatMap((g) => [
        h('div', { class: 'ub-group' }, g.label),
        ...g.ids.map((id) => {
          const n = order.indexOf(id);
          const box = h('input', { type: 'checkbox', checked: n >= 0 });
          box.addEventListener('change', () => {
            order = box.checked ? [...order, id] : order.filter((x) => x !== id);
            renderTasks();
          });
          return h(
            'label',
            { class: 'ub-item' + (n >= 0 ? ' on' : '') },
            box,
            h('span', { class: 'ub-num' }, n >= 0 ? String(n + 1) : ''),
            isFolder(id) ? '📚 ' : '',
            entryTitle(id),
          );
        }),
      ]),
    );
    orderLine.textContent = order.length ? `${t('unitBuilder.order')}: ${order.map(entryTitle).join(' → ')}` : t('unitBuilder.orderHint');
  };

  const renderFiles = () => {
    const row = (label: string, remove: () => void) =>
      h('div', { class: 'ub-file' }, `📄 ${label}`, h('button', { class: 'icon-btn', title: t('unitBuilder.remove'), onClick: () => (remove(), renderFiles()) }, '✕'));
    fileList.replaceChildren(
      ...files.map((f) => row(f, () => (files = files.filter((x) => x !== f)))),
      ...uploads.map((u) => row(u.name, () => (uploads = uploads.filter((x) => x !== u)))),
      h('button', { onClick: () => fileIn.click() }, t('unitBuilder.addFiles')),
    );
  };
  fileIn.addEventListener('change', async () => {
    for (const f of [...(fileIn.files ?? [])]) {
      const text = await f.text();
      const s = text.trimStart();
      if (s.startsWith('PVTASK1') || /"format"\s*:\s*"packetviewer-task"/.test(s)) uploads.push({ name: f.name, text });
      else showStatus(false, t('unitBuilder.notTask', { name: f.name }));
    }
    fileIn.value = '';
    renderFiles();
  });

  const renderNets = () => {
    netBox.hidden = nets !== 'pick';
    netBox.replaceChildren(
      ...catalog.networks.map((e) => {
        const box = h('input', { type: 'checkbox', checked: pickedNets.has(e.id) });
        box.addEventListener('change', () => {
          if (box.checked) pickedNets.add(e.id);
          else pickedNets.delete(e.id);
          renderStart();
        });
        return h('label', { class: 'ub-net' }, box, ` ${tDyn(e.label)}`);
      }),
    );
  };

  const renderStart = () => {
    const hasNets = nets === 'all' || (nets === 'pick' && pickedNets.size > 0);
    if (start === 'beispiel' && !hasNets) start = 'aufgabe';
    const opts: [string, string][] = [
      ['aufgabe', t('unitBuilder.startTask')],
      ['leer', t('unitBuilder.startEmpty')],
    ];
    if (hasNets) opts.push(['beispiel', t('unitBuilder.startExample')]);
    startWrap.replaceChildren(select(opts, start, (v) => (start = v as typeof start)));
  };

  const showStatus = (ok: boolean, text: string, extra: HTMLElement[] = []) => {
    status.className = 'ub-status ' + (ok ? 'ok' : 'fail');
    status.replaceChildren(h('div', {}, text), ...extra);
    status.scrollIntoView({ block: 'nearest' });
  };

  // ---------- Vorlage laden ----------
  const load = (name: string, cfg: UnitConfig) => {
    titleIn.value = cfg.titel ?? 'NetworkPacketViewer';
    nameIn.value = name;
    nameTouched = true;
    const known = (id: string) => catalog.tasks.some((e) => e.id === id) || catalog.folders.some((e) => e.id === id);
    order = [...new Set([...(cfg.aufgaben ?? []), ...(cfg.sammlungen ?? []), ...(cfg.ordner ?? [])])].filter(known);
    files = [...(cfg.dateien ?? [])];
    uploads = [];
    nets = cfg.beispielnetze === true ? 'all' : Array.isArray(cfg.beispielnetze) && cfg.beispielnetze.length ? 'pick' : 'none';
    pickedNets = new Set(Array.isArray(cfg.beispielnetze) ? cfg.beispielnetze : []);
    netsSel.value = nets;
    teacherBox.checked = cfg.lehrkraft === true;
    start = cfg.start ?? 'aufgabe';
    folderIn.value = cfg.zielordner ?? '';
    status.replaceChildren();
    status.className = 'ub-status';
    renderTasks();
    renderFiles();
    renderNets();
    renderStart();
  };
  const templateWrap = h('span', {}, h('span', { class: 'muted' }, t('unitBuilder.loading')));
  fetch('/__pv/units')
    .then((r) => r.json() as Promise<{ name: string; cfg: UnitConfig }[]>)
    .then((units) => {
      if (!units.length) {
        templateWrap.replaceChildren(h('span', { class: 'muted' }, t('unitBuilder.noTemplates')));
        return;
      }
      templateWrap.replaceChildren(
        select([['', t('unitBuilder.newUnit')], ...units.map((u): [string, string] => [u.name, `${u.name}.json · ${u.cfg.titel ?? ''}`])], '', (v) => {
          const u = units.find((x) => x.name === v);
          if (u) load(u.name, u.cfg);
        }),
      );
    })
    .catch(() => templateWrap.replaceChildren(h('span', { class: 'muted' }, t('unitBuilder.noServer'))));

  // ---------- Bauen ----------
  let building = false;
  const build = async () => {
    if (building) return;
    const name = nameIn.value.trim();
    if (!/^[\w-]+$/.test(name)) return showStatus(false, t('unitBuilder.badName'));
    const cfg: UnitConfig = {
      titel: titleIn.value.trim() || 'NetworkPacketViewer',
      aufgaben: order,
      dateien: files,
      beispielnetze: nets === 'all' ? true : nets === 'pick' ? [...pickedNets] : false,
      lehrkraft: teacherBox.checked,
      start,
      ...(folderIn.value.trim() ? { zielordner: folderIn.value.trim() } : {}),
    };
    building = true;
    showStatus(true, t('unitBuilder.building'));
    status.classList.add('busy');
    try {
      const r = (await (await fetch('/__pv/units/build', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, cfg, uploads }) })).json()) as BuildResult;
      if (r.ok && r.file) {
        // Hochgeladene Dateien liegen jetzt in schueler/<name>-dateien/ und stehen in den Einstellungen
        files = r.dateien ?? files;
        uploads = [];
        renderFiles();
        const file = r.file;
        showStatus(true, t('unitBuilder.done', { out: r.out ?? file }), [
          h(
            'div',
            { class: 'ub-actions' },
            h('button', { class: 'primary', onClick: () => void fetch('/__pv/units/reveal', { method: 'POST' }) }, t('unitBuilder.reveal')),
            h('button', { onClick: () => h('a', { href: '/__pv/units/file', download: file }).click() }, t('unitBuilder.download')),
          ),
          h('pre', { class: 'ub-log' }, r.log ?? ''),
        ]);
      } else {
        showStatus(false, t('unitBuilder.failed'), [h('pre', { class: 'ub-log' }, r.log ?? '')]);
      }
    } catch (e) {
      showStatus(false, t('unitBuilder.noServer'), [h('pre', { class: 'ub-log' }, String(e))]);
    } finally {
      building = false;
      status.classList.remove('busy');
    }
  };

  const row = (label: string, ...field: HTMLElement[]) => h('label', { class: 'ub-row' }, h('span', {}, label), ...field);
  renderTasks();
  renderFiles();
  renderNets();
  renderStart();
  const modal = openModal(
    t('unitBuilder.title'),
    [
      h('div', { class: 'ub' },
        row(t('unitBuilder.template'), templateWrap),
        h('div', { class: 'grid2' }, row(t('unitBuilder.unitTitle'), titleIn), row(t('unitBuilder.fileName'), nameIn)),
        h('h3', {}, t('unitBuilder.tasks')),
        taskBox,
        orderLine,
        h('h3', {}, t('unitBuilder.ownTasks')),
        fileList,
        fileIn,
        h('h3', {}, t('unitBuilder.options')),
        h('div', { class: 'grid2' }, row(t('unitBuilder.networks'), netsSel), row(t('unitBuilder.start'), startWrap)),
        netBox,
        h('label', { class: 'ub-check' }, teacherBox, ` ${t('unitBuilder.teacher')}`),
        h('div', { class: 'ub-row' }, h('span', {}, t('unitBuilder.folder')), h('div', { class: 'ub-folder' }, folderIn, pickBtn)),
        status,
      ),
    ],
    [
      { label: t('common.close') },
      {
        label: t('unitBuilder.build'),
        primary: true,
        onClick: () => {
          void build();
          return false;
        },
      },
    ],
  );
  // Kompaktes Fenster
  modal.body.closest<HTMLElement>('.dialog')?.classList.add('unit-builder');
}

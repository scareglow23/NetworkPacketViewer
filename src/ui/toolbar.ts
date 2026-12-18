// Werkzeugleiste: Geräte | Werkzeuge | Ansicht | Datei – alles als kompakte Symbolknöpfe in einer Leiste.
import type { App, Tool } from './app';
import { h } from './dom';
import { deviceIcon, TOOL_ICONS } from './icons';
import { DEVICE_LABELS, DEVICE_TYPES } from '../model/topology';
import { CATALOG_FOLDERS, CATALOG_NETWORKS, CATALOG_ORDER, CATALOG_TASKS, UNIT } from '../task/catalog';
import { getLang, LANGUAGES, t, tDyn, type Lang } from '../i18n';
import catalog from '../task/catalog.json';
import type { ExampleNetwork } from '../model/example';

/** Übersetzung oder '' (für optionale Tooltips) */
const tDynOpt = (key: string) => {
  const s = tDyn(key);
  return s === key ? '' : s;
};

function iconButton(svg: string, label: string, active: boolean, title: string, onClick: () => void): HTMLButtonElement {
  const b = h('button', { class: 'tool-btn' + (active ? ' active' : ''), title, 'aria-pressed': active ? 'true' : 'false', onClick });
  b.innerHTML = `<svg width="30" height="24" viewBox="-30 -27 60 50" aria-hidden="true">${svg}</svg>`;
  b.append(h('span', {}, label));
  return b;
}

const divider = () => h('div', { class: 'tb-divider', 'aria-hidden': 'true' });

export class Toolbar {
  constructor(
    private readonly app: App,
    private readonly el: HTMLElement,
  ) {
    this.render();
    // Leiste bleibt immer einzeilig: bei jeder Größenänderung neu einpassen
    new ResizeObserver(() => this.fit()).observe(this.el);
  }

  /** Knopf "⋯ Mehr" mit den Knöpfen, die nicht mehr in die Leiste passen */
  private moreBtn: HTMLButtonElement | null = null;

  /**
   * Einpassen in eine Zeile: 1. Beschriftungen ausblenden (nur Symbole), 2. Knöpfe von rechts ins Menü "⋯" verschieben.
   */
  private fit(): void {
    const el = this.el;
    const items = [...el.children].filter((c) => c !== this.moreBtn) as HTMLElement[];
    for (const c of items) c.classList.remove('tb-overflow');
    this.moreBtn?.remove();
    this.moreBtn = null;
    el.classList.remove('compact');
    const overflows = () => el.scrollWidth > el.clientWidth + 1;
    if (!overflows()) return;
    el.classList.add('compact');
    if (!overflows()) return;
    const more = h('button', { class: 'tool-btn more-btn', title: t('toolbar.more') }, '⋯') as HTMLButtonElement;
    more.addEventListener('click', () => this.openMenu(more, this.overflowEntries()));
    el.append(more);
    this.moreBtn = more;
    // Von rechts nach links ausblenden; Geräte-Knöpfe (links) bleiben möglichst sichtbar
    for (let i = items.length - 1; i > 0 && overflows(); i--) items[i].classList.add('tb-overflow');
    // Trennstriche am Ende der sichtbaren Knöpfe ebenfalls ausblenden
    for (let i = items.length - 1; i > 0; i--) {
      if (items[i].classList.contains('tb-overflow')) continue;
      if (items[i].classList.contains('tb-divider')) items[i].classList.add('tb-overflow');
      else break;
    }
  }

  /** Menüeinträge für die ausgeblendeten Knöpfe (lösen denselben Klick aus) */
  private overflowEntries(): HTMLElement[] {
    const hidden = [...this.el.querySelectorAll<HTMLButtonElement>('.tool-btn.tb-overflow')];
    return hidden.map((b) => {
      const label = b.querySelector('span')?.textContent ?? b.title;
      const on = b.classList.contains('active');
      return h(
        'button',
        {
          title: b.title,
          disabled: b.disabled,
          onClick: () => {
            this.closeMenu();
            // Untermenüs (Beispiel, Aufgabe) öffnen sich dann am Knopf "⋯"
            b.click();
          },
        },
        `${on ? '✓ ' : ''}${label}`,
      );
    });
  }

  render(): void {
    const app = this.app;
    const tool = app.tool;
    const is = (kind: Tool['kind']) => tool.kind === kind;

    const devices = DEVICE_TYPES.map((type) =>
      iconButton(deviceIcon(type), DEVICE_LABELS[type], tool.kind === 'place' && tool.type === type, t('toolbar.place', { device: DEVICE_LABELS[type] }), () =>
        app.setTool({ kind: 'place', type }),
      ),
    );
    const tools = [
      iconButton(TOOL_ICONS.select, t('toolbar.select'), is('select'), t('toolbar.selectTitle'), () => app.setTool({ kind: 'select' })),
      iconButton(TOOL_ICONS.cable, t('toolbar.cable'), is('cable'), t('toolbar.cableTitle'), () => app.setTool({ kind: 'cable' })),
      iconButton(TOOL_ICONS.pdu, t('toolbar.pdu'), tool.kind === 'pdu' && !tool.v6, t('toolbar.pduTitle'), () => app.setTool({ kind: 'pdu' })),
    ];
    // Mit IPv6 im Netz: eigener Umschlag für einen Ping über IPv6
    if (app.topo.ipv6) tools.push(iconButton(TOOL_ICONS.pdu6, t('toolbar.pdu6'), tool.kind === 'pdu' && !!tool.v6, t('toolbar.pdu6Title'), () => app.setTool({ kind: 'pdu', v6: true })));
    const undo = iconButton(TOOL_ICONS.undo, t('toolbar.undo'), false, t('toolbar.undoTitle'), () => app.undo());
    undo.disabled = !app.canUndo();
    const redo = iconButton(TOOL_ICONS.redo, t('toolbar.redo'), false, t('toolbar.redoTitle'), () => app.redo());
    redo.disabled = !app.canRedo();
    tools.push(undo, redo);

    const settingsBtn: HTMLButtonElement = iconButton(TOOL_ICONS.settings, t('toolbar.settings'), false, t('toolbar.settingsTitle'), () =>
      this.toggleSettingsMenu(settingsBtn),
    );
    this.settingsBtn = settingsBtn;
    const taskLabel = app.taskMode === 'author' ? t('toolbar.editor') : t('toolbar.task');
    const taskBtn = iconButton(TOOL_ICONS.task, taskLabel, !!app.task, t('toolbar.taskTitle'), () =>
      this.toggleTaskMenu(taskBtn),
    );

    const exampleBtnRef: { el: HTMLElement | null } = { el: null };
    const file = [
      iconButton(TOOL_ICONS.new, t('toolbar.new'), false, t('toolbar.newTitle'), () => app.newTopology()),
      iconButton(TOOL_ICONS.open, t('toolbar.open'), false, t('toolbar.openTitle'), () => app.openFile()),
      iconButton(TOOL_ICONS.save, t('toolbar.save'), false, t('toolbar.saveTitle'), () => app.saveFile()),
      iconButton(TOOL_ICONS.example, t('toolbar.example'), false, t('toolbar.exampleTitle'), () => this.toggleExampleMenu(exampleBtnRef.el!)),
      settingsBtn,
      iconButton(TOOL_ICONS.help, t('toolbar.help'), false, t('toolbar.helpTitle'), () => app.showHelp()),
    ];

    exampleBtnRef.el = file[3];
    if (!CATALOG_NETWORKS) file[3].hidden = true; // Schülerversion ohne Beispielnetze
    this.moreBtn = null;
    this.el.replaceChildren(
      h('div', { class: 'brand', title: 'NetworkPacketViewer' }, 'PV'),
      ...devices,
      divider(),
      ...tools,
      divider(),
      taskBtn,
      divider(),
      ...file,
    );
    this.fit();
  }

  private menu: HTMLElement | null = null;
  private anchor: HTMLElement | null = null;
  /** Zuletzt aufgeklapptes Thema je Menü (null = keins, undefined = noch nie geöffnet) */
  private openTopics: Record<'tasks' | 'networks', string | null | undefined> = { tasks: undefined, networks: undefined };
  /** Aktueller Einstellungsknopf (die Leiste wird bei jeder Änderung neu aufgebaut) */
  private settingsBtn: HTMLElement | null = null;

  private closeMenu = (e?: Event): void => {
    // Klicks im Menü selbst oder auf den Menü-Knopf (der schaltet selbst um) nicht abfangen
    if (e && (this.menu?.contains(e.target as Node) || this.anchor?.contains(e.target as Node))) return;
    this.menu?.remove();
    this.menu = null;    document.removeEventListener('pointerdown', this.closeMenu, true);
  };

  private item(label: string, onClick: () => void, title = ''): HTMLElement {
    return h(
      'button',
      {
        title,
        onClick: () => {
          this.closeMenu();
          onClick();
        },
      },
      label,
    );
  }

  /** Eintrag einer Einzelaufgabe: kleines blaues Kästchen vor dem Titel (Sammlungen haben 📚) */
  private taskItem(label: string, onClick: () => void): HTMLElement {
    const it = this.item(label, onClick);
    it.prepend(h('span', { class: 'task-icon', 'aria-hidden': 'true' }));
    return it;
  }

  /** Klappt ein Menü unter dem Knopf auf (zweiter Klick schließt es wieder). */
  private openMenu(anchor: HTMLElement, entries: HTMLElement[]): void {
    const wasSame = this.anchor === anchor && this.menu;
    this.closeMenu();
    if (wasSame) return;
    // Knopf ist ins Menü "⋯" gewandert (unsichtbar) → Menü dort öffnen
    const r = (anchor.offsetParent === null && this.moreBtn ? this.moreBtn : anchor).getBoundingClientRect();
    const menu = h('div', { class: 'dropdown' }, ...entries);
    menu.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - 300))}px`;
    menu.style.top = `${r.bottom + 4}px`;
    // Lange Menüs (z. B. Aufgaben) nicht unten aus dem Fenster ragen lassen, sondern scrollen
    menu.style.maxHeight = `${Math.max(160, window.innerHeight - r.bottom - 12)}px`;
    document.body.append(menu);
    this.menu = menu;
    this.anchor = anchor;
    setTimeout(() => document.addEventListener('pointerdown', this.closeMenu, true), 0);
  }

  /** Einstellungen: Häkchen-Einträge, das Menü bleibt nach dem Umschalten offen */
  private toggleSettingsMenu(anchor: HTMLElement): void {
    const app = this.app;
    const check = (label: string, on: boolean, title: string, toggle: () => void): HTMLElement => {
      const b = h('button', { class: 'check-item' + (on ? ' on' : ''), title }, h('span', { class: 'check-box' }, on ? '✓' : ''), label);
      b.addEventListener('click', () => {
        // Position merken: toggle() baut die Leiste neu auf, der alte Knopf hängt dann nicht mehr im Dokument
        const left = this.menu?.style.left;
        const top = this.menu?.style.top;
        toggle();
        // Menü neu aufbauen (damit die Häkchen stimmen) – an derselben Stelle und am neuen Knopf
        this.closeMenu();
        this.anchor = null;
        this.toggleSettingsMenu(this.settingsBtn ?? anchor);
        if (this.menu && left && top) Object.assign(this.menu.style, { left, top });
      });
      return b;
    };
    this.openMenu(anchor, [
      h('div', { class: 'menu-title' }, t('toolbar.menuView')),
      check(t('toolbar.showIps'), app.view.showIps, t('toolbar.showIpsTitle'), () => app.setView({ showIps: !app.view.showIps })),
      check(t('toolbar.showMacs'), !!app.view.showMacs, t('toolbar.showMacsTitle'), () => app.setView({ showMacs: !app.view.showMacs })),
      check(t('toolbar.showPorts'), app.view.showPorts, t('toolbar.showPortsTitle'), () => app.setView({ showPorts: !app.view.showPorts })),
      check(t('toolbar.copyOnSelect'), app.view.copyOnSelect !== false, t('toolbar.copyOnSelectTitle'), () => app.setView({ copyOnSelect: app.view.copyOnSelect === false })),
      check(t('toolbar.darkMode'), app.darkMode, t('toolbar.darkModeTitle'), () => app.setDarkMode(!app.darkMode)),
      this.item(t('toolbar.present'), () => app.setPresent(true), t('toolbar.presentTitle')),
      this.item(t('toolbar.resetLayout'), () => app.resetLayout(), t('toolbar.resetLayoutTitle')),
      h('div', { class: 'menu-title' }, t('toolbar.menuNet')),
      check(t('toolbar.useIpv6'), !!app.topo.ipv6, t('toolbar.useIpv6Title'), () => app.setIpv6(!app.topo.ipv6)),
      h('div', { class: 'menu-title' }, t('toolbar.menuLanguage')),
      ...(Object.keys(LANGUAGES) as Lang[]).map((lang) =>
        check(LANGUAGES[lang], getLang() === lang, t('toolbar.languageTitle'), () => {
          if (lang !== getLang()) app.setLanguage(lang);
        }),
      ),
      h('div', { class: 'menu-title' }, t('toolbar.menuExport')),
      this.item(t('toolbar.exportPng'), () => app.exportImage('png'), t('toolbar.exportPngTitle')),
      this.item(t('toolbar.exportSvg'), () => app.exportImage('svg'), t('toolbar.exportSvgTitle')),
      this.item(t('toolbar.downloadApp'), () => app.downloadApp(), t('toolbar.downloadAppTitle')),
    ]);
  }

  private toggleExampleMenu(anchor: HTMLElement): void {
    const app = this.app;
    // Reihenfolge und Beschriftung aus catalog.json; Schülerversionen enthalten evtl. nur einen Teil der Netze
    const has = (id: string) => !!CATALOG_NETWORKS && id in CATALOG_NETWORKS;
    const net = (id: string) => {
      const n = catalog.networks.find((x) => x.id === id)!;
      return this.item(tDyn(n.label), () => app.loadExample(n.id as ExampleNetwork), tDynOpt(`${n.label}Title`));
    };
    const title = h('div', { class: 'menu-title' }, t('toolbar.examplesTitle'));
    if (UNIT) {
      // Schülerversion: nur die gewählten Netze, flach
      this.openMenu(anchor, [title, ...catalog.networks.filter((n) => has(n.id)).map((n) => net(n.id))]);
      return;
    }
    const sections = catalog.topics.map((tp, n) => ({ id: tp.id, n, ids: tp.networks.filter(has), body: () => tp.networks.filter(has).map(net) }));
    this.openMenu(anchor, [title, this.topicAccordion('networks', sections, null)]);
  }

  /** Eintrag einer Aufgabensammlung (eine offene Sammlung ist markiert und behält ihre aktuelle Aufgabe) */
  private folderItem(fi: number, cls = ''): HTMLElement {
    const app = this.app;
    const f = CATALOG_FOLDERS[fi];
    const open = app.task !== null && app.folder?.folder === fi;
    const it = this.item(`📚 ${f.title}`, () => (open ? undefined : app.startFolder(fi)), f.text);
    if (cls) it.classList.add(cls);
    if (open) it.classList.add('active');
    return it;
  }

  /**
   * Themen zum Aufklappen (catalog.json „topics“), gemeinsam für die Menüs „Aufgabe“ und „Beispiel“.
   * Ein Thema ist aufgeklappt, ein Klick auf ein anderes klappt dieses auf; das Menü bleibt dabei offen.
   * Themen ohne Einträge fehlen, die Nummern bleiben in beiden Menüs dieselben.
   */
  private topicAccordion(menu: 'tasks' | 'networks', sections: { id: string; n: number; ids: string[]; body: () => HTMLElement[] }[], initial: string | null): HTMLElement {
    const list = h('div', { class: 'topic-list' });
    let openId = initial;
    const rebuild = () => {
      const entries: HTMLElement[] = [];
      for (const sec of sections) {
        if (!sec.ids.length) continue;
        const open = openId === sec.id;
        const head = h('button', { class: 'topic-head' + (open ? ' open' : ''), 'aria-expanded': open ? 'true' : 'false' }, `${open ? '▾' : '▸'} ${sec.n + 1} · ${tDyn(`toolbar.topics.${sec.id}`)}`, h('span', { class: 'topic-count' }, String(sec.ids.length)));
        head.addEventListener('click', () => {
          openId = open ? null : sec.id;
          this.openTopics[menu] = openId;
          rebuild();
        });
        entries.push(head);
        if (open) entries.push(...sec.body());
      }
      list.replaceChildren(...entries);
    };
    // Zuletzt aufgeklapptes Thema dieses Menüs, sonst das vorgegebene
    if (this.openTopics[menu] !== undefined && initial === null) openId = this.openTopics[menu]!;
    rebuild();
    return list;
  }

  /** Menü „Aufgabe“ (Vollversion): Beispielaufgaben und Sammlungen je Thema in der Reihenfolge Lernen, Üben, Fehlersuche */
  private taskTopics(): HTMLElement {
    const app = this.app;
    const taskIndex = new Map(catalog.tasks.map((e, i) => [e.id, i]));
    const folderIndex = new Map(catalog.folders.map((e, i) => [e.id, i]));
    const ids = (tp: (typeof catalog.topics)[number]) => [...tp.learn, ...tp.practice, ...tp.fault];
    // Das Thema der gerade offenen Sammlung ist aufgeklappt
    const current = app.task !== null && app.folder ? catalog.folders[app.folder.folder]?.id : undefined;
    const initial = catalog.topics.find((tp) => current && ids(tp).includes(current))?.id ?? null;
    const sections = catalog.topics.map((tp, n) => ({
      id: tp.id,
      n,
      ids: ids(tp),
      body: () => {
        const out: HTMLElement[] = [];
        for (const kind of ['learn', 'practice', 'fault'] as const) {
          for (const id of tp[kind]) {
            const ti = taskIndex.get(id);
            if (ti !== undefined && CATALOG_TASKS[ti]) out.push(this.taskItem(CATALOG_TASKS[ti].task.title, () => app.loadExampleTask(ti)));
            const fi = folderIndex.get(id);
            if (fi !== undefined && CATALOG_FOLDERS[fi]) out.push(this.folderItem(fi));
          }
        }
        return out;
      },
    }));
    return this.topicAccordion('tasks', sections, initial);
  }

  private toggleTaskMenu(anchor: HTMLElement): void {
    const app = this.app;
    const item = (label: string, onClick: () => void, title = '') => this.item(label, onClick, title);
    const entries: HTMLElement[] = [];
    if (UNIT && CATALOG_ORDER) {
      // Schülerversion: eine flache Liste in der Reihenfolge, die die Lehrkraft gewählt hat
      if (CATALOG_ORDER.length) entries.push(h('div', { class: 'menu-title' }, t('toolbar.unitTasks')));
      for (const e of CATALOG_ORDER) {
        if (e.kind === 'folder' && CATALOG_FOLDERS[e.index]) entries.push(this.folderItem(e.index));
        else if (e.kind === 'task' && CATALOG_TASKS[e.index]) entries.push(this.taskItem(CATALOG_TASKS[e.index].task.title, () => app.loadExampleTask(e.index)));
      }
    } else if (UNIT) {
      // Ältere Schülerversion ohne Reihenfolge: erst Einzelaufgaben, dann Sammlungen
      if (CATALOG_TASKS.length) entries.push(h('div', { class: 'menu-title' }, t('toolbar.unitTasks')));
      CATALOG_TASKS.forEach((ex, i) => entries.push(this.taskItem(ex.task.title, () => app.loadExampleTask(i))));
      // Aufgabensammlungen: nur die Sammlung selbst, die einzelnen Aufgaben stehen im Aufgabenbereich
      if (CATALOG_FOLDERS.length) entries.push(h('div', { class: 'menu-title' }, t('toolbar.taskFolders')));
      CATALOG_FOLDERS.forEach((_, fi) => entries.push(this.folderItem(fi)));
    } else {
      entries.push(h('div', { class: 'menu-title' }, t('toolbar.exampleTasks')), this.taskTopics());
    }
    entries.push(h('div', { class: 'menu-title' }, t('toolbar.openTaskTitle')));
    entries.push(item(t('toolbar.openTaskFile'), () => app.openFile()));
    if (!UNIT || UNIT.teacher) {
      entries.push(h('div', { class: 'menu-title' }, t('toolbar.forTeachers')));
      entries.push(item(t('toolbar.newTask'), () => app.startAuthoring()));
      if (app.task && app.taskMode === 'student') entries.push(item(t('toolbar.editTask'), () => app.editTask()));
      if (app.task && app.taskMode === 'author') entries.push(item(t('toolbar.testAsStudent'), () => app.testAsStudent()));
      // Nur im Entwicklungsserver (npm run dev): Schülerversion bauen. Fällt beim Bauen komplett heraus.
      if (import.meta.env.DEV && !UNIT) entries.push(item(t('toolbar.buildUnit'), () => void import('./unit-builder').then((m) => m.openUnitBuilder()), t('toolbar.buildUnitTitle')));
    }
    if (app.task) entries.push(item(t('toolbar.closeTask'), () => app.closeTask()));
    this.openMenu(anchor, entries);
  }
}

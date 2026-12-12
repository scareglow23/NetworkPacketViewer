// Werkzeugleiste: Geräte | Werkzeuge | Ansicht | Datei – alles als kompakte Symbolknöpfe in einer Leiste.
import type { App, Tool } from './app';
import { h } from './dom';
import { deviceIcon, TOOL_ICONS } from './icons';
import { DEVICE_LABELS, DEVICE_TYPES } from '../model/topology';
import { EXAMPLE_TASKS } from '../task/examples';
import { TASK_FOLDERS } from '../task/folders';
import { getLang, LANGUAGES, t, type Lang } from '../i18n';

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
      iconButton(TOOL_ICONS.pdu, t('toolbar.pdu'), is('pdu'), t('toolbar.pduTitle'), () => app.setTool({ kind: 'pdu' })),
    ];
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
    this.moreBtn = null;
    this.el.replaceChildren(
      h('div', { class: 'brand', title: 'PacketViewer' }, 'PV'),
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
      check(t('toolbar.darkMode'), app.darkMode, t('toolbar.darkModeTitle'), () => app.setDarkMode(!app.darkMode)),
      this.item(t('toolbar.present'), () => app.setPresent(true), t('toolbar.presentTitle')),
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
    this.openMenu(anchor, [
      h('div', { class: 'menu-title' }, t('toolbar.examplesTitle')),
      this.item(t('toolbar.exSmall'), () => app.loadExample('klein'), t('toolbar.exSmallTitle')),
      this.item(t('toolbar.exDhcp'), () => app.loadExample('dhcp'), t('toolbar.exDhcpTitle')),
      this.item(t('toolbar.exDns'), () => app.loadExample('dns'), t('toolbar.exDnsTitle')),
      this.item(t('toolbar.exSchool'), () => app.loadExample('schule')),
      this.item(t('toolbar.exSubnets'), () => app.loadExample('subnetze'), t('toolbar.exSubnetsTitle')),
      this.item(t('toolbar.exRouting'), () => app.loadExample('routing'), t('toolbar.exRoutingTitle')),
      this.item(t('toolbar.exRip'), () => app.loadExample('rip'), t('toolbar.exRipTitle')),
      this.item(t('toolbar.exL3Switch'), () => app.loadExample('l3switch'), t('toolbar.exL3SwitchTitle')),
      this.item(t('toolbar.exHub'), () => app.loadExample('hub'), t('toolbar.exHubTitle')),
      this.item(t('toolbar.exStorm'), () => app.loadExample('sturm'), t('toolbar.exStormTitle')),
      this.item(t('toolbar.exWlan'), () => app.loadExample('wlan'), t('toolbar.exWlanTitle')),
      this.item(t('toolbar.exDmz'), () => app.loadExample('dmz'), t('toolbar.exDmzTitle')),
      this.item(t('toolbar.exDmzNat'), () => app.loadExample('dmzNat'), t('toolbar.exDmzNatTitle')),
      this.item(t('toolbar.exVpn'), () => app.loadExample('vpn'), t('toolbar.exVpnTitle')),
      this.item(t('toolbar.exVpnRa'), () => app.loadExample('vpnRa'), t('toolbar.exVpnRaTitle')),
      this.item(t('toolbar.exFirmennetz'), () => app.loadExample('firmennetz'), t('toolbar.exFirmennetzTitle')),
    ]);
  }

  private toggleTaskMenu(anchor: HTMLElement): void {
    const app = this.app;
    const item = (label: string, onClick: () => void, title = '') => this.item(label, onClick, title);
    const entries: HTMLElement[] = [h('div', { class: 'menu-title' }, t('toolbar.exampleTasks'))];
    EXAMPLE_TASKS.forEach((ex, i) => entries.push(item(ex.task.title, () => app.loadExampleTask(i))));
    // Aufgabenordner: zusammenhängende Aufgaben, die aufeinander aufbauen
    entries.push(h('div', { class: 'menu-title' }, t('toolbar.taskFolders')));
    TASK_FOLDERS.forEach((f, fi) => {
      entries.push(item(`📁 ${f.title}`, () => app.loadFolderTask(fi, 0), f.text));
      f.tasks.forEach((ex, i) => {
        const it = item(ex.task.title, () => app.loadFolderTask(fi, i));
        it.classList.add('menu-sub');
        entries.push(it);
      });
    });
    entries.push(h('div', { class: 'menu-title' }, t('toolbar.openTaskTitle')));
    entries.push(item(t('toolbar.openTaskFile'), () => app.openFile()));
    entries.push(h('div', { class: 'menu-title' }, t('toolbar.forTeachers')));
    entries.push(item(t('toolbar.newTask'), () => app.startAuthoring()));
    if (app.task && app.taskMode === 'student') entries.push(item(t('toolbar.editTask'), () => app.editTask()));
    if (app.task && app.taskMode === 'author') entries.push(item(t('toolbar.testAsStudent'), () => app.testAsStudent()));
    if (app.task) entries.push(item(t('toolbar.closeTask'), () => app.closeTask()));
    this.openMenu(anchor, entries);
  }
}

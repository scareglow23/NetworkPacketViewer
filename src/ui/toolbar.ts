// Werkzeugleiste: Geräte | Werkzeuge | Ansicht | Datei – alles als kompakte Symbolknöpfe in einer Leiste.
import type { App, Tool } from './app';
import { h } from './dom';
import { deviceIcon, TOOL_ICONS } from './icons';
import { DEVICE_LABELS, DEVICE_TYPES } from '../model/topology';
import { EXAMPLE_TASKS } from '../task/examples';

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
    const more = h('button', { class: 'tool-btn more-btn', title: 'Weitere Funktionen' }, '⋯') as HTMLButtonElement;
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
    const t = app.tool;
    const is = (kind: Tool['kind']) => t.kind === kind;

    const devices = DEVICE_TYPES.map((type) =>
      iconButton(deviceIcon(type), DEVICE_LABELS[type], t.kind === 'place' && t.type === type, `${DEVICE_LABELS[type]} platzieren`, () =>
        app.setTool({ kind: 'place', type }),
      ),
    );
    const tools = [
      iconButton(TOOL_ICONS.select, 'Auswahl', is('select'), 'Auswählen, verschieben, konfigurieren (Esc)', () => app.setTool({ kind: 'select' })),
      iconButton(TOOL_ICONS.cable, 'Verbindung', is('cable'), 'Zwei Geräte verbinden', () => app.setTool({ kind: 'cable' })),
      iconButton(TOOL_ICONS.pdu, 'Paket', is('pdu'), 'Einfaches Paket: einzelnen Ping von Quelle zu Ziel senden', () => app.setTool({ kind: 'pdu' })),
    ];
    const undo = iconButton(TOOL_ICONS.undo, 'Zurück', false, 'Rückgängig (Strg+Z)', () => app.undo());
    undo.disabled = !app.canUndo();
    const redo = iconButton(TOOL_ICONS.redo, 'Vor', false, 'Wiederholen (Strg+Y)', () => app.redo());
    redo.disabled = !app.canRedo();
    tools.push(undo, redo);

    const settingsBtn: HTMLButtonElement = iconButton(TOOL_ICONS.settings, 'Einstellungen', false, 'Anzeige und Netz-Einstellungen (IP-Adressen, Port-Namen, IPv6)', () =>
      this.toggleSettingsMenu(settingsBtn),
    );
    const taskLabel = app.taskMode === 'author' ? 'Editor' : 'Aufgabe';
    const taskBtn = iconButton(TOOL_ICONS.task, taskLabel, !!app.task, 'Aufgaben: erstellen, Beispiele, bearbeiten, schließen', () =>
      this.toggleTaskMenu(taskBtn),
    );

    const exampleBtnRef: { el: HTMLElement | null } = { el: null };
    const file = [
      iconButton(TOOL_ICONS.new, 'Neu', false, 'Neues, leeres Netzwerk', () => app.newTopology()),
      iconButton(TOOL_ICONS.open, 'Öffnen', false, 'Netzwerk aus .json-Datei laden', () => app.openFile()),
      iconButton(TOOL_ICONS.save, 'Speichern', false, 'Netzwerk als .json-Datei speichern', () => app.saveFile()),
      iconButton(TOOL_ICONS.example, 'Beispiel', false, 'Beispielnetz laden', () => this.toggleExampleMenu(exampleBtnRef.el!)),
      settingsBtn,
      iconButton(TOOL_ICONS.help, 'Hilfe', false, 'Kurzanleitung', () => app.showHelp()),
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
        toggle();
        // Menü neu aufbauen, damit die Häkchen stimmen
        this.closeMenu();
        this.anchor = null;
        this.toggleSettingsMenu(anchor);
      });
      return b;
    };
    this.openMenu(anchor, [
      h('div', { class: 'menu-title' }, 'Anzeige'),
      check('IP-Adressen anzeigen', app.view.showIps, 'IP-Adressen unter den Geräten', () => app.setView({ showIps: !app.view.showIps })),
      check('Port-Namen anzeigen', app.view.showPorts, 'Port-Namen an den Verbindungen', () => app.setView({ showPorts: !app.view.showPorts })),
      h('div', { class: 'menu-title' }, 'Netz'),
      check('IPv6 verwenden', !!app.topo.ipv6, 'IPv6 in diesem Netz ein-/ausschalten (zusätzliche Felder und Protokolle)', () => app.setIpv6(!app.topo.ipv6)),
    ]);
  }

  private toggleExampleMenu(anchor: HTMLElement): void {
    const app = this.app;
    this.openMenu(anchor, [
      h('div', { class: 'menu-title' }, 'Beispielnetze'),
      this.item('Kleines Netz – Switch, 2 PCs, Notebook', () => app.loadExample('klein'), 'Gut zum Einstieg: ein Netz, feste IP-Adressen'),
      this.item('Schulnetz – Router, Server, DHCP, DNS, Internet', () => app.loadExample('schule')),
      this.item('Hub vs. Switch', () => app.loadExample('hub'), 'Gleicher Ping links am Hub und rechts am Switch: Der Hub gibt jeden Frame an alle weiter'),
      this.item('Broadcast-Sturm', () => app.loadExample('sturm'), 'Vier Switches vermascht, Spanning Tree aus: Ein Ping von PC0 an PC1 löst den Sturm aus. Danach STP an den Switches einschalten und vergleichen'),
    ]);
  }

  private toggleTaskMenu(anchor: HTMLElement): void {
    const app = this.app;
    const item = (label: string, onClick: () => void, title = '') => this.item(label, onClick, title);
    const entries: HTMLElement[] = [h('div', { class: 'menu-title' }, 'Beispielaufgaben')];
    EXAMPLE_TASKS.forEach((ex, i) => entries.push(item(ex.task.title, () => app.loadExampleTask(i))));
    entries.push(h('div', { class: 'menu-title' }, 'Aufgabe öffnen / Abgabe prüfen'));
    entries.push(item('📂 Datei öffnen (.pva / .pvr) …', () => app.openFile()));
    entries.push(h('div', { class: 'menu-title' }, 'Für Lehrkräfte'));
    entries.push(item('✚ Neue Aufgabe aus aktuellem Netz', () => app.startAuthoring()));
    if (app.task && app.taskMode === 'student') entries.push(item('✎ Aufgabe bearbeiten', () => app.editTask()));
    if (app.task && app.taskMode === 'author') entries.push(item('👁 Als Schüler testen', () => app.testAsStudent()));
    if (app.task) entries.push(item('✕ Aufgabe schließen', () => app.closeTask()));
    this.openMenu(anchor, entries);
  }
}

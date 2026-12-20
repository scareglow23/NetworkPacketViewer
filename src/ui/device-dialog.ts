// Gerätedialog mit Reitern: Konfiguration, Dienste, Eingabeaufforderung, Browser, Status.
import type { App } from './app';
import type { DockMode, DockSide } from './dock';
import { h, makeDraggable, placeBeside, placeInView, select, storageGet, storageSet } from './dom';
import { abortCommand, executeCommand, promptFor } from './terminal';
import { openModal } from './modal';
import {
  DEVICE_LABELS,
  canUseWlan,
  setWlanMode,
  defaultFirewall,
  defaultVpn,
  defaultRemoteAccess,
  defaultPool6,
  newFirewallRule,
  isValidVlan,
  parseVlanList,
  type DeviceConfig,
  type DhcpPoolConfig,
  type FirewallAction,
  type FirewallProto,
  type Dhcp6PoolConfig,
  type DnsRecord,
  type PortConfig,
  type RouteConfig,
  defaultRouteOf,
  isL3Port,
  isPhysical,
  sviName,
  addRouterPort,
  removePortAt,
  linkAt,
  MAX_ROUTER_PORTS,
  ROUTER_BASE_PORTS,
  MAX_FILE_SIZE,
  fileLine,
  parseFiles,
  DEFAULT_LEASE,
  MIN_LEASE,
} from '../model/topology';
import { randomMac } from '../net/addr';
import { resolveLink, siteRoot } from './browser-url';
import { isValidIp, isValidMask, networkAddress, prefixLength, prefixToMask } from '../net/addr';
import { isValidNet } from '../sim/vpn';
import { isValidIp6, isValidPrefixLen, linkLocal } from '../net/ipv6';
import type { StatusTable } from '../sim/device';
import { PUBLIC_DNS } from '../sim/devices/internet';
import { HostDevice } from '../sim/devices/host';
import { isValidAddrSpec, isValidPortSpec } from '../sim/firewall';
import { t, tDyn } from '../i18n';

type TabId = 'config' | 'services' | 'cmd' | 'browser' | 'status';

const tabLabel = (tab: TabId): string => tDyn(`dialog.tabs.${tab}`);

function tabsFor(cfg: DeviceConfig): TabId[] {
  switch (cfg.type) {
    case 'server':
      return ['config', 'services', 'cmd', 'browser', 'status'];
    case 'pc':
    case 'laptop':
    case 'phone':
      return ['config', 'cmd', 'browser', 'status'];
    case 'router':
    case 'l3switch':
      return ['config', 'cmd', 'status'];
    default:
      return ['config', 'status'];
  }
}

// ---------- Formular-Helfer ----------

/** Schnittstellen mit IP-Adresse: beim Router alle, beim Layer-3-Switch die VLAN-Schnittstellen und gerouteten Ports */
function l3Ifaces(cfg: DeviceConfig): PortConfig[] {
  return cfg.type === 'l3switch' ? cfg.ports.filter(isL3Port) : cfg.ports;
}

interface FieldOpts {
  validate?: (v: string) => boolean;
  placeholder?: string;
  disabled?: boolean;
}

/** Eigenes Netz (erste LAN-Schnittstelle mit Adresse) als Vorschlag, z. B. 192.168.1.0/24 */
function lanNet(cfg: DeviceConfig): string {
  const lan = cfg.ports.find((p, i) => i !== 2 && p.ip && isValidMask(p.mask));
  return lan ? `${networkAddress(lan.ip, lan.mask)}/${prefixLength(lan.mask)}` : '';
}

function textField(label: string, value: string, onCommit: (v: string) => void, opts: FieldOpts = {}): HTMLElement {
  const input = inlineInput(value, onCommit, opts.validate, opts.placeholder);
  input.disabled = !!opts.disabled;
  return h('label', { class: 'field' }, h('span', {}, label), input);
}

/** Textfeld ohne Beschriftung: markiert ungültige Eingaben rot, übernimmt den Wert beim Verlassen */
function inlineInput(value: string, onCommit: (v: string) => void, validate?: (v: string) => boolean, placeholder?: string): HTMLInputElement {
  const input = h('input', { type: 'text', value, placeholder, spellcheck: 'false' });
  const check = () => {
    const v = input.value.trim();
    input.classList.toggle('invalid', !!validate && v !== '' && !validate(v));
  };
  input.addEventListener('input', check);
  input.addEventListener('change', () => {
    check();
    onCommit(input.value.trim());
  });
  check();
  return input;
}

/**
 * Erklärtext: steht nicht im Dialog, sondern hinter einem „?“-Knopf an der Überschrift des Abschnitts
 * (siehe DeviceDialog.collapseHelp). Warnungen und Zustände bleiben sichtbare Absätze.
 */
function help(text: string): HTMLElement {
  return h('p', { class: 'dlg-help' }, text);
}

/** Erklärtexte (help) einsammeln und durch einen „?“-Knopf an der Überschrift ihres Abschnitts ersetzen */
function collapseHelp(root: HTMLElement): void {
  const groups = new Map<Element, { anchor: HTMLElement | null; title: string; texts: string[]; first: HTMLElement }>();
  for (const el of [...root.querySelectorAll<HTMLElement>('p.dlg-help')]) {
    const box = el.parentElement?.closest('fieldset:not(.locked), .rip-fields, .section-body') ?? root;
    const anchor =
      box.matches('fieldset')
        ? box.querySelector<HTMLElement>(':scope > legend')
        : box.matches('.rip-fields')
          ? box.querySelector<HTMLElement>(':scope > h4')
          : box.matches('.section-body')
            ? (box.parentElement?.querySelector<HTMLElement>(':scope > summary .section-title') ?? null)
            : null;
    let g = groups.get(box);
    if (!g) groups.set(box, (g = { anchor, title: anchor?.textContent?.trim() || t('dialog.help'), texts: [], first: el }));
    g.texts.push(el.textContent ?? '');
    if (el !== g.first) el.remove();
  }
  for (const g of groups.values()) {
    const open = (e: Event) => {
      e.preventDefault();
      e.stopPropagation(); // in der Abschnittsüberschrift: nicht auf- oder zuklappen
      openModal(g.title, g.texts.map((x) => h('p', { class: 'help-text' }, x)), [{ label: 'OK', primary: true }]);
    };
    const btn = h('button', { type: 'button', class: 'help-btn', title: t('dialog.helpTitle'), 'aria-label': t('dialog.helpTitle'), onClick: open }, '?');
    if (g.anchor) {
      g.anchor.append(btn);
      g.first.remove();
    } else {
      // Ohne Überschrift (z. B. ganz oben im Reiter): kleiner Knopf an der Stelle des Textes
      g.first.replaceWith(h('div', { class: 'help-row' }, btn, h('span', { class: 'muted' }, t('dialog.helpTitle'))));
    }
  }
}

function checkField(label: string, checked: boolean, onChange: (v: boolean) => void): HTMLElement {
  const input = h('input', { type: 'checkbox', checked });
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'check' }, input, ` ${label}`);
}

function radio(name: string, label: string, checked: boolean, onSelect: () => void): HTMLElement {
  const input = h('input', { type: 'radio', name, checked });
  input.addEventListener('change', () => {
    if (input.checked) onSelect();
  });
  return h('label', { class: 'check' }, input, ` ${label}`);
}

function textArea(label: string, value: string, rows: number, onCommit: (v: string) => void, placeholder = ''): HTMLElement {
  const ta = h('textarea', { rows: String(rows), placeholder, spellcheck: 'false' });
  ta.value = value;
  ta.addEventListener('change', () => onCommit(ta.value));
  return h('label', { class: 'field' }, h('span', {}, label), ta);
}

function parseRoutes(text: string): RouteConfig[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const parts = l.split(/\s+/).filter((x) => x.toLowerCase() !== 'via');
      let [network = '', mask = '', nextHop = ''] = parts;
      if (network.includes('/')) {
        const [n, p] = network.split('/');
        nextHop = mask;
        mask = prefixToMask(Number(p));
        network = n;
      }
      return { network, mask, nextHop };
    });
}

/** DNS-Einträge: „Name Adresse“ (A/AAAA), „Name CNAME Zielname“ (Alias) oder „Zone NS Nameserver“ (Delegation) */
function parseRecords(text: string): DnsRecord[] {
  return text
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter((t) => t.length >= 2 && t[0])
    .map(([name, a, b]): DnsRecord => {
      if (a.toUpperCase() === 'CNAME' && b) return { name, ip: '', cname: b };
      if (a.toUpperCase() === 'NS' && b) return { name, ip: '', ns: b };
      if ((a.toUpperCase() === 'A' || a.toUpperCase() === 'AAAA') && b) return { name, ip: b };
      return { name, ip: a };
    });
}

/** Ein DNS-Eintrag als Textzeile (Gegenstück zu parseRecords) */
function recordLine(r: DnsRecord): string {
  return r.ns ? `${r.name} NS ${r.ns}` : r.cname ? `${r.name} CNAME ${r.cname}` : `${r.name} ${r.ip}`;
}

function renderTable(tbl: StatusTable): HTMLElement {
  return h(
    'section',
    {},
    h('h3', {}, tbl.title),
    tbl.note ? h('p', { class: 'muted' }, tbl.note) : null,
    tbl.rows.length
      ? h(
          'table',
          { class: 'tbl' },
          h('thead', {}, h('tr', {}, ...tbl.head.map((c) => h('th', {}, c)))),
          h('tbody', {}, ...tbl.rows.map((r) => h('tr', {}, ...r.map((c) => h('td', { class: 'mono' }, c))))),
        )
      : h('p', { class: 'muted' }, t('dialog.empty')),
  );
}

// ---------- Dialog ----------

export class DeviceDialog {
  private readonly overlay: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly tabsEl: HTMLElement;
  private readonly body: HTMLElement;
  private id: string | null = null;
  private tab: TabId = 'config';
  private snapshot = '';
  private termOut: HTMLElement | null = null;
  private histPos = -1;
  private browserView: HTMLElement | null = null;
  private browserUrl: HTMLInputElement | null = null;
  private browserKey = '';
  private statusKey = '';
  private readonly box: HTMLElement;
  /** Gewählte Ansicht (frei oder angedockt); null = noch nie gewählt → Voreinstellung je nach Aufgabe */
  private chosenMode: DockMode | null = DeviceDialog.loadMode();
  /** Seite, an der das Fenster gerade angedockt ist (null = frei verschiebbar oder geschlossen) */
  private dockedAt: DockSide | null = null;
  private viewMenu: HTMLElement | null = null;
  private viewMenuAnchor: HTMLElement | null = null;
  /** Menü ⧉ ▾ (Andocken); im Präsentationsmodus ausgeblendet, dort gibt es nur das freie Fenster */
  private readonly viewBtn: HTMLButtonElement = h('button', { class: 'icon-btn view-btn', title: t('dialog.viewMenu'), onClick: (e: MouseEvent) => this.toggleViewMenu(e.currentTarget as HTMLElement) }, '⧉ ▾');
  private static readonly STORAGE_DOCK = 'packetviewer.dock.v1';

  constructor(
    private readonly app: App,
    root: HTMLElement,
  ) {
    this.titleEl = h('h2');
    this.tabsEl = h('nav', { class: 'tabs' });
    this.body = h('div', { class: 'dlg-body' });
    const head = h(
      'div',
      { class: 'dlg-head', title: t('common.dragToMove') },
      h('button', { class: 'icon-btn nav-btn', title: t('dialog.prevDevice'), onClick: () => this.step(-1) }, '‹'),
      h('button', { class: 'icon-btn nav-btn', title: t('dialog.nextDevice'), onClick: () => this.step(1) }, '›'),
      this.titleEl,
      this.viewBtn,
      h('button', { class: 'icon-btn', title: t('common.closeEsc'), onClick: () => this.close() }, '✕'),
    );
    this.box = h('div', { class: 'dialog', role: 'dialog' }, head, this.tabsEl, this.body);
    // Nicht-modal: Arbeitsfläche bleibt sichtbar und bedienbar, Fenster ist verschiebbar
    this.overlay = h('div', { class: 'overlay floating', hidden: true }, this.box);
    makeDraggable(this.box, head);
    root.append(this.overlay);
    // Größe ändert sich (Reiterwechsel, Fenstergröße) → Fenster bleibt vollständig sichtbar
    new ResizeObserver(() => this.keepInView()).observe(this.box);
    window.addEventListener('resize', () => this.keepInView());
  }

  isOpen(): boolean {
    return this.id !== null;
  }

  /** Offen und tatsächlich zu sehen (nicht in einer eingeklappten Spalte oder hinter dem anderen Reiter) */
  isVisible(): boolean {
    return this.id !== null && this.box.getClientRects().length > 0;
  }

  private get cfg(): DeviceConfig | null {
    return this.app.topo.devices.find((d) => d.id === this.id) ?? null;
  }

  /** Zum vorherigen/nächsten Gerät wechseln (Reihenfolge: von links oben nach rechts unten) – gleicher Reiter, falls vorhanden */
  private step(dir: 1 | -1): void {
    const list = [...this.app.topo.devices].sort((a, b) => a.y - b.y || a.x - b.x);
    if (!list.length) return;
    const i = list.findIndex((d) => d.id === this.id);
    const next = list[(i + dir + list.length) % list.length];
    const tab = this.tab;
    this.open(next.id);
    this.app.setSelection([next.id], false);
    if (tabsFor(next).includes(tab) && tab !== 'config') {
      this.tab = tab;
      this.renderAll();
    }
  }

  open(id: string): void {
    const wasOpen = this.id !== null;
    this.id = id;
    this.tab = 'config';
    // Präsentationsmodus: immer als großes freies Fenster über dem Netz (die Seitenleiste bleibt zu, das Netz springt nicht)
    const mode = this.app.present ? 'float' : this.mode();
    this.viewBtn.hidden = this.app.present;
    if (this.app.present) this.closeViewMenu();
    if (mode === 'float') {
      this.undock();
      const wasShown = !this.overlay.hidden;
      this.overlay.hidden = false;
      this.renderAll();
      // Nur beim ersten Öffnen neben das Gerät legen; ein offenes Fenster bleibt, wo es ist
      if (wasShown && wasOpen) this.keepInView();
      else this.placeNearDevice();
    } else {
      this.dock(mode === 'split' ? 'right' : mode);
      this.app.sides.right.setSplit(mode === 'split');
      // Rechts angedockt, aber Seitenleiste eingeklappt: wieder aufklappen, sonst bliebe das Gerät unsichtbar
      if (mode !== 'left' && !this.app.view.sidebar) this.app.setView({ sidebar: true });
      if (mode === 'left' && !this.app.view.taskPanel) this.app.setView({ taskPanel: true });
      this.renderAll();
    }
  }

  /** Offenes Gerät und Reiter (z. B. um es nach dem Neuladen beim Sprachwechsel wieder zu öffnen) */
  openState(): { id: string; tab: string } | null {
    return this.id ? { id: this.id, tab: this.tab } : null;
  }

  /** Gerät wieder öffnen, möglichst mit demselben Reiter */
  restore(id: string, tab: string): void {
    const cfg = this.app.topo.devices.find((d) => d.id === id);
    if (!cfg) return;
    this.open(id);
    if ((tabsFor(cfg) as string[]).includes(tab) && tab !== this.tab) {
      this.tab = tab as TabId;
      this.renderAll();
    }
  }

  // ---------- Ansicht: frei verschiebbar oder angedockt ----------

  private static loadMode(): DockMode | null {
    const v = storageGet(DeviceDialog.STORAGE_DOCK);
    return v === 'float' || v === 'left' || v === 'right' || v === 'split' ? v : null;
  }

  /** Aktuelle Ansicht; ohne eigene Wahl rechts geteilt (Simulation oben, Gerät unten, Checkliste links bleibt sichtbar) */
  private mode(): DockMode {
    return this.chosenMode ?? 'split';
  }

  /** Ansicht wechseln (Menü ⧉ ▾) und merken */
  setMode(mode: DockMode): void {
    this.chosenMode = mode;
    storageSet(DeviceDialog.STORAGE_DOCK, mode);
    if (this.id) this.open(this.id);
  }

  /** Voreinstellung wiederherstellen (rechts geteilt); ein offenes Gerät wechselt sofort dorthin */
  resetMode(): void {
    this.chosenMode = null;
    storageSet(DeviceDialog.STORAGE_DOCK, '');
    if (this.id) this.open(this.id);
  }

  /** Fenster an einer Seite andocken: legt sich über die Aufgaben- bzw. Simulationsleiste */
  private dock(side: DockSide): void {
    const other: DockSide = side === 'left' ? 'right' : 'left';
    this.app.sides[other].setDevice(null);
    this.overlay.hidden = true;
    this.box.classList.add('docked');
    const target = this.app.sides[side];
    if (this.box.parentElement !== target.slot) target.slot.append(this.box);
    this.dockedAt = side;
    target.setDevice(this.cfg?.name ?? '');
    target.showDevice();
  }

  /** Zurück ins frei verschiebbare Fenster (an der zuletzt benutzten Stelle) */
  private undock(): void {
    if (this.dockedAt) this.app.sides[this.dockedAt].setDevice(null);
    this.dockedAt = null;
    this.box.classList.remove('docked');
    if (this.box.parentElement !== this.overlay) this.overlay.append(this.box);
  }

  private toggleViewMenu(anchor: HTMLElement): void {
    if (this.viewMenu) {
      this.closeViewMenu();
      return;
    }
    const current = this.mode();
    const item = (mode: DockMode, label: string) =>
      h(
        'button',
        {
          class: 'check-item' + (mode === current ? ' on' : ''),
          onClick: () => {
            this.closeViewMenu();
            this.setMode(mode);
          },
        },
        h('span', { class: 'check-box' }, mode === current ? '✓' : ''),
        label,
      );
    const menu = h('div', { class: 'dropdown' }, item('left', t('dialog.dockLeft')), item('right', t('dialog.dockRight')), item('split', t('dialog.dockSplit')), item('float', t('dialog.dockFloat')));
    const r = anchor.getBoundingClientRect();
    document.body.append(menu);
    menu.style.left = `${Math.max(4, Math.min(r.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${r.bottom + 4}px`;
    this.viewMenu = menu;
    this.viewMenuAnchor = anchor;
    setTimeout(() => document.addEventListener('pointerdown', this.onOutside, true), 0);
  }

  private readonly onOutside = (e: PointerEvent): void => {
    // Klick auf den Knopf selbst: nicht hier schließen, das erledigt toggleViewMenu (sonst ginge das Menü sofort wieder auf)
    const target = e.target as Node;
    if (this.viewMenu && !this.viewMenu.contains(target) && !this.viewMenuAnchor?.contains(target)) this.closeViewMenu();
  };

  private closeViewMenu(): void {
    this.viewMenu?.remove();
    this.viewMenu = null;
    this.viewMenuAnchor = null;
    document.removeEventListener('pointerdown', this.onOutside, true);
  }

  /** Legt das Fenster neben das Gerät, damit es dieses nicht verdeckt – immer vollständig sichtbar. */
  private placeNearDevice(): void {
    if (this.dockedAt) return;
    const r = this.id ? this.app.canvas.deviceRect(this.id) : null;
    if (r) placeBeside(this.box, r);
    else if (this.box.style.position === 'fixed') this.keepInView();
  }

  /** Hält das (fest platzierte) Fenster vollständig im sichtbaren Bereich, z. B. nach Reiterwechsel. */
  private keepInView(): void {
    if (!this.dockedAt && !this.overlay.hidden && this.box.style.position === 'fixed') {
      const r = this.box.getBoundingClientRect();
      placeInView(this.box, r.left, r.top);
    }
  }

  close(): void {
    this.id = null;
    this.closeViewMenu();
    if (this.dockedAt) this.app.sides[this.dockedAt].setDevice(null);
    this.dockedAt = null;
    this.overlay.hidden = true;
    this.body.replaceChildren();
    this.termOut = null;
    this.browserView = null;
  }

  /** Wird bei jeder Änderung in der Simulation aufgerufen; aktualisiert nur dynamische Teile. */
  refresh(): void {
    if (!this.id) return;
    const cfg = this.cfg;
    if (!cfg) {
      this.close();
      return;
    }
    this.titleEl.textContent = `${cfg.name} (${DEVICE_LABELS[cfg.type]})`;
    if (this.dockedAt) this.app.sides[this.dockedAt].setDevice(cfg.name);
    switch (this.tab) {
      case 'config':
      case 'services': {
        const active = document.activeElement;
        const editing = !!active && this.body.contains(active) && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA');
        if (!editing && this.snap(cfg) !== this.snapshot) this.renderTab();
        break;
      }
      case 'cmd':
        this.updateTerminal();
        break;
      case 'browser':
        this.updateBrowser();
        break;
      case 'status':
        this.updateStatus();
        break;
    }
  }

  private renderAll(): void {
    const cfg = this.cfg;
    if (!cfg) return;
    const tabs = tabsFor(cfg);
    if (!tabs.includes(this.tab)) this.tab = tabs[0];
    this.titleEl.textContent = `${cfg.name} (${DEVICE_LABELS[cfg.type]})`;
    if (this.dockedAt) this.app.sides[this.dockedAt].setDevice(cfg.name);
    this.tabsEl.replaceChildren(
      ...tabs.map((tab) =>
        h(
          'button',
          {
            class: tab === this.tab ? 'active' : '',
            onClick: () => {
              this.tab = tab;
              this.renderAll();
            },
          },
          tabLabel(tab),
        ),
      ),
    );
    this.renderTab();
  }

  /** Fingerabdruck für die Änderungserkennung (Konfiguration + IPv6-Schalter des Netzes) */
  private snap(cfg: DeviceConfig | null): string {
    return JSON.stringify(cfg) + (this.app.topo.ipv6 ? '|v6' : '');
  }

  /** Nach eigenen Formular-Änderungen: speichern, ohne das Formular neu aufzubauen. */
  private commit(): void {
    if (!this.id) return;
    this.app.configChanged(this.id);
    this.snapshot = this.snap(this.cfg);
  }

  private renderTab(): void {
    const cfg = this.cfg;
    if (!cfg) return;
    this.snapshot = this.snap(cfg);
    this.termOut = null;
    this.browserView = null;
    this.body.dataset.tab = this.tab; // z. B. Eingabeaufforderung angedockt: füllt die Höhe
    let content: (HTMLElement | null)[] = [];
    switch (this.tab) {
      case 'config':
        content = this.configTab(cfg);
        break;
      case 'services':
        content = this.servicesTab(cfg);
        break;
      case 'cmd':
        content = this.terminalTab(cfg);
        break;
      case 'browser':
        content = this.browserTab(cfg);
        break;
      case 'status':
        this.statusKey = '';
        this.body.replaceChildren();
        this.updateStatus();
        return;
    }
    let nodes = content.filter((c): c is HTMLElement => c !== null);
    if ((this.tab === 'config' || this.tab === 'services') && this.app.isReadonly(cfg.id)) {
      nodes = [
        h('p', { class: 'hint' }, t('dialog.readonly')),
        h('fieldset', { class: 'locked', disabled: true }, ...nodes),
      ];
    }
    this.body.replaceChildren(...nodes);
    collapseHelp(this.body);
    if (this.tab === 'cmd') this.updateTerminal();
    if (this.tab === 'browser') this.updateBrowser();
  }


  // ---------- Konfiguration ----------

  private nameField(cfg: DeviceConfig): HTMLElement {
    return textField(t('dialog.deviceName'), cfg.name, (v) => {
      if (v) cfg.name = v;
      this.commit();
    });
  }

  private configTab(cfg: DeviceConfig): (HTMLElement | null)[] {
    switch (cfg.type) {
      case 'router':
        return this.routerConfig(cfg);
      case 'l3switch':
        return this.l3SwitchConfig(cfg);
      case 'switch':
        return [
          this.nameField(cfg),
          help(t('dialog.switchInfo')),
          checkField(t('dialog.stp'), cfg.stp !== false, (v) => {
            cfg.stp = v;
            this.commit();
          }),
          this.vlanFields(cfg),
        ];
      case 'internet':
        return this.internetConfig(cfg);
      case 'ap':
        return this.apConfig(cfg);
      case 'hub':
        return [
          this.nameField(cfg),
          help(t('dialog.hubInfo')),
        ];
      default:
        return this.hostConfig(cfg);
    }
  }

  /** Access Point: Name des Funknetzes (SSID) und Passwort */
  private apConfig(cfg: DeviceConfig): (HTMLElement | null)[] {
    const w = (cfg.wlan ??= { ssid: '', key: '' });
    return [
      this.nameField(cfg),
      help(t('dialog.apInfo')),
      h(
        'div',
        { class: 'grid2' },
        textField('SSID', w.ssid, (v) => ((w.ssid = v), this.commit())),
        textField(t('dialog.wlanKey'), w.key, (v) => ((w.key = v), this.commit()), { placeholder: t('dialog.wlanOpen') }),
      ),
      help(w.key ? t('dialog.wlanWpa2') : t('dialog.wlanOpenInfo')),
    ];
  }

  /** Endgerät: Verbindung per Kabel oder WLAN */
  private wlanFields(cfg: DeviceConfig): HTMLElement | null {
    if (!canUseWlan(cfg.type)) return null;
    const switchMode = (on: boolean) => {
      setWlanMode(this.app.topo, cfg, on);
      this.app.structureChanged();
      if (on) this.app.engine.updateWlan();
      this.snapshot = this.snap(cfg);
      this.renderTab();
    };
    const w = cfg.wlan;
    const st = w ? this.app.engine.wlan.stations.get(cfg.id) : undefined;
    return h(
      'fieldset',
      {},
      h('legend', {}, t('dialog.connection')),
      h(
        'div',
        { class: 'radio-row' },
        radio(`conn-${cfg.id}`, t('dialog.cable'), !w, () => switchMode(false)),
        radio(`conn-${cfg.id}`, 'WLAN', !!w, () => switchMode(true)),
      ),
      w
        ? h(
            'div',
            { class: 'grid2' },
            textField('SSID', w.ssid, (v) => ((w.ssid = v), this.commit(), this.renderTab())),
            textField(t('dialog.wlanKey'), w.key, (v) => ((w.key = v), this.commit(), this.renderTab()), { placeholder: t('dialog.wlanOpen') }),
          )
        : null,
      w
        ? h(
            'p',
            { class: st?.ap ? 'wlan-ok' : 'muted' },
            st?.ap ? t('dialog.wlanConnected', { ap: this.app.engine.name(st.ap) }) : st?.problem ? `✘ ${this.app.engine.wlanProblemText(st.problem)}` : '',
          )
        : null,
    );
  }

  private hostConfig(cfg: DeviceConfig): (HTMLElement | null)[] {
    const p = cfg.ports[0];
    const dis = cfg.dhcpClient;
    return [
      this.nameField(cfg),
      this.wlanFields(cfg),
      h('h3', {}, t('dialog.iface', { name: p.name })),
      h('p', { class: 'muted mono' }, t('dialog.mac', { mac: p.mac })),
      h(
        'div',
        { class: 'radio-row' },
        radio(`ipmode-${cfg.id}`, t('dialog.static'), !cfg.dhcpClient, () => {
          cfg.dhcpClient = false;
          this.commit();
          this.renderTab();
        }),
        radio(`ipmode-${cfg.id}`, 'DHCP', cfg.dhcpClient, () => {
          cfg.dhcpClient = true;
          this.commit();
          executeCommand(this.app, cfg.id, 'ipconfig /renew');
          this.renderTab();
        }),
        cfg.dhcpClient
          ? h('button', { onClick: () => executeCommand(this.app, cfg.id, 'ipconfig /renew') }, t('dialog.renew'))
          : null,
      ),
      h(
        'div',
        { class: 'grid2' },
        textField(t('dialog.ip'), p.ip, (v) => ((p.ip = v), this.commit()), { validate: isValidIp, disabled: dis }),
        textField(t('dialog.mask'), p.mask, (v) => ((p.mask = v), this.commit()), { validate: isValidMask, disabled: dis }),
        textField(t('dialog.gateway'), cfg.gateway, (v) => ((cfg.gateway = v), this.commit()), { validate: isValidIp, disabled: dis }),
        textField(t('dialog.dns'), cfg.dns, (v) => ((cfg.dns = v), this.commit()), { validate: isValidIp, disabled: dis }),
      ),
      dis ? h('p', { class: 'muted' }, t('dialog.viaDhcp')) : null,
      this.ipv6HostFields(cfg),
      cfg.type === 'server' ? null : this.vpnClientFields(cfg),
    ];
  }

  /** VPN am Endgerät: eingerichtete Verbindung (Gateway, Benutzer, Passwort) mit Verbinden/Trennen */
  private vpnClientFields(cfg: DeviceConfig): HTMLElement {
    const prof = cfg.vpnProfile;
    const dev = this.app.engine.device(cfg.id);
    const client = dev instanceof HostDevice ? dev.vpnClient : null;
    const set = (k: 'gateway' | 'user' | 'password') => (x: string) => {
      if (cfg.vpnProfile) cfg.vpnProfile[k] = k === 'password' ? x : x.trim();
      this.commit();
    };
    // Verbinden/Trennen läuft über das Terminal – dort stehen die Meldungen wie unter Windows
    const run = (cmd: string) => {
      executeCommand(this.app, cfg.id, cmd, () => this.renderTab());
      this.renderTab();
    };
    const up = client?.state === 'up';
    const busy = !!client?.active && !up;
    return h(
      'fieldset',
      {},
      h('legend', {}, 'VPN'),
      checkField(t('dialog.vpnClientOn'), !!prof, (x) => {
        if (x) cfg.vpnProfile = { gateway: '', user: '', password: '' };
        else delete cfg.vpnProfile;
        this.commit();
        this.renderTab();
      }),
      prof
        ? h(
            'div',
            {},
            h(
              'div',
              { class: 'grid2' },
              textField(t('dialog.vpnGateway'), prof.gateway, set('gateway'), { validate: isValidIp }),
              textField(t('dialog.raUser'), prof.user, set('user')),
              textField(t('dialog.raPassword'), prof.password, set('password')),
            ),
            h(
              'div',
              { class: 'task-actions' },
              up
                ? h('button', { onClick: () => run('vpn disconnect') }, t('dialog.vpnDisconnect'))
                : h('button', { class: 'primary', disabled: busy || !isValidIp(prof.gateway), onClick: () => run('vpn connect') }, busy ? t('dialog.vpnConnecting') : t('dialog.vpnConnect')),
              h('span', { class: 'muted' }, up ? t('dialog.vpnUp', { ip: client!.virtIp }) : client?.state === 'failed' ? client.error : ''),
            ),
          )
        : null,
    );
  }

  /** IPv6 für Endgeräte/Server – nur sichtbar, wenn IPv6 im Netz eingeschaltet ist */
  private ipv6HostFields(cfg: DeviceConfig): HTMLElement | null {
    if (!this.app.topo.ipv6) return null;
    const p = cfg.ports[0];
    const slaac = (cfg.ip6Mode ?? 'slaac') === 'slaac';
    return h(
      'fieldset',
      {},
      h('legend', {}, 'IPv6'),
      h(
        'div',
        { class: 'radio-row' },
        radio(`ip6mode-${cfg.id}`, t('dialog.static'), !slaac, () => {
          // Wie im echten Betriebssystem: Die automatisch bezogene Adresse (SLAAC/DHCPv6), das Gateway
          // und der DNS-Server verschwinden; die statischen Felder sind leer. Link-Local bleibt.
          cfg.ip6Mode = 'static';
          delete p.ip6;
          delete p.prefix6;
          delete cfg.gateway6;
          delete cfg.dns6;
          this.commit();
          this.renderTab();
        }),
        radio(`ip6mode-${cfg.id}`, t('dialog.automatic'), slaac, () => {
          cfg.ip6Mode = 'slaac';
          delete p.ip6;
          delete cfg.gateway6;
          delete cfg.dns6;
          this.commit();
          this.app.requestSlaac(cfg.id);
          this.renderTab();
        }),
        slaac ? h('button', { onClick: () => this.app.requestSlaac(cfg.id), title: t('dialog.rsTitle') }, t('dialog.rs')) : null,
      ),
      h('p', { class: 'muted mono' }, `Link-Local: ${linkLocal(p.mac)}`),
      slaac
        ? h(
            'p',
            { class: 'muted mono' },
            p.ip6
              ? t('dialog.v6Addr', { addr: `${p.ip6}/${p.prefix6 ?? 64}`, gw: cfg.gateway6 ?? '–' }) + (cfg.dns6 ? t('dialog.v6Dns', { dns: cfg.dns6 }) : '')
              : t('dialog.v6None'),
          )
        : h(
            'div',
            { class: 'grid2' },
            textField(t('dialog.ip6'), p.ip6 ?? '', (v) => ((p.ip6 = v), this.commit()), { validate: isValidIp6 }),
            textField(t('dialog.prefixLen'), String(p.prefix6 ?? 64), (v) => ((p.prefix6 = Math.max(0, Math.min(128, parseInt(v, 10) || 64))), this.commit()), {
              validate: (v) => isValidPrefixLen(Number(v)),
            }),
            textField(t('dialog.gateway6'), cfg.gateway6 ?? '', (v) => ((cfg.gateway6 = v), this.commit()), {
              validate: isValidIp6,
            }),
            textField(t('dialog.dns6'), cfg.dns6 ?? '', (v) => ((cfg.dns6 = v), this.commit()), { validate: isValidIp6 }),
          ),
    );
  }

  /** IPv6 am Router: Adresse, Präfix und Router Advertisements je Schnittstelle, statische IPv6-Routen */
  private ipv6RouterFields(cfg: DeviceConfig): HTMLElement | null {
    if (!this.app.topo.ipv6) return null;
    const rows = l3Ifaces(cfg).flatMap((p) => {
      const ra = select(
        [
          ['off', t('dialog.raOff')],
          ['slaac', 'SLAAC'],
          ['slaac-dhcp6', t('dialog.raSlaacDhcp')],
          ['dhcp6', t('dialog.raDhcp')],
        ],
        p.ra ? p.raMode ?? 'slaac' : 'off',
        (v) => {
          p.ra = v !== 'off';
          if (v === 'off' || v === 'slaac') delete p.raMode;
          else p.raMode = v as 'slaac-dhcp6' | 'dhcp6';
          this.commit();
        },
      );
      const pre = inlineInput(String(p.prefix6 ?? 64), (v) => ((p.prefix6 = Math.max(0, Math.min(128, parseInt(v, 10) || 64))), this.commit()), (v) =>
        isValidPrefixLen(Number(v)),
      );
      pre.classList.add('narrow');
      pre.title = t('dialog.colPrefix');
      const addr = inlineInput(p.ip6 ?? '', (v) => ((p.ip6 = v), this.commit()), isValidIp6);
      addr.placeholder = t('dialog.ip6');
      // Je Schnittstelle ein kleines Raster: oben Name, Adresse (volle Breite) und Präfix,
      // darunter RA und Link-Local. Ist das Fenster breit genug, rückt RA in die erste Zeile (style.css).
      return [
        h(
          'div',
          { class: 'v6-if' },
          h('b', { class: 'v6-name' }, p.name),
          h('span', { class: 'v6-addr' }, addr),
          h('span', { class: 'v6-pre' }, '/', pre),
          h('label', { class: 'v6-ra' }, h('span', { class: 'muted' }, 'RA'), ra),
          h('span', { class: 'v6-ll muted mono small' }, `Link-Local: ${linkLocal(p.mac)}`),
        ),
      ];
    });
    return h(
      'fieldset',
      {},
      h('legend', {}, 'IPv6'),
      help(t('dialog.ra6Info')),
      h('div', { class: 'v6-grid' }, ...rows),
      textArea(
        t('dialog.routes6'),
        (cfg.routes6 ?? []).map((r) => `${r.prefix}/${r.len} ${r.nextHop}`).join('\n'),
        3,
        (v) => {
          cfg.routes6 = v
            .split('\n')
            .map((l) => l.trim().split(/\s+/).filter((x) => x.toLowerCase() !== 'via'))
            .filter((t) => t.length >= 2)
            .map(([pfx, hop]) => {
              const [a, l] = pfx.split('/');
              return { prefix: a, len: Number(l ?? 64), nextHop: hop };
            });
          this.commit();
        },
        '2001:db8:2::/64 2001:db8:ff::2',
      ),
      this.pool6Fields((cfg.dhcp6Pool ??= defaultPool6()), t('dialog.dhcp6RouterNote')),
    );
  }

  /** DHCPv6-Bereich: Präfix, Start (Hex) und Anzahl, DNS-Server */
  private pool6Fields(pool: Dhcp6PoolConfig, note: string): HTMLElement {
    return h(
      'fieldset',
      {},
      h('legend', {}, t('dialog.dhcp6Server')),
      checkField(t('dialog.active'), pool.enabled, (v) => {
        pool.enabled = v;
        this.commit();
        this.renderTab();
      }),
      pool.enabled
        ? h(
            'div',
            { class: 'grid2' },
            textField(t('dialog.prefix'), pool.prefix, (v) => ((pool.prefix = v), this.commit()), { validate: isValidIp6 }),
            textField(t('dialog.prefixLen'), String(pool.len), (v) => ((pool.len = Math.max(0, Math.min(128, parseInt(v, 10) || 64))), this.commit()), {
              validate: (v) => isValidPrefixLen(Number(v)),
            }),
            textField(t('dialog.firstHex'), pool.start, (v) => ((pool.start = v), this.commit()), {
              validate: (v) => /^[0-9a-fA-F]{1,4}$/.test(v),
            }),
            textField(t('dialog.count'), String(pool.count), (v) => ((pool.count = Math.max(1, Math.min(1000, parseInt(v, 10) || 1))), this.commit()), {
              validate: (v) => /^\d+$/.test(v),
            }),
            textField(t('dialog.dns6'), pool.dns, (v) => ((pool.dns = v), this.commit()), { validate: isValidIp6 }),
          )
        : null,
      pool.enabled ? help(note) : null,
    );
  }

  // ---------- Aufklappbare Abschnitte ----------

  private static readonly STORAGE_SECTIONS = 'packetviewer.sections.v1';
  /** Geöffnete Abschnitte (bleiben über Gerätewechsel und Neuladen erhalten) */
  private openSections: Set<string> = (() => {
    try {
      const raw = storageGet(DeviceDialog.STORAGE_SECTIONS);
      return new Set<string>(raw ? (JSON.parse(raw) as string[]) : ['router.ifaces']);
    } catch {
      return new Set<string>(['router.ifaces']);
    }
  })();

  /** Alle Abschnitte einklappen (z. B. beim Start einer neuen Aufgabe) */
  collapseAll(): void {
    this.openSections.clear();
    storageSet(DeviceDialog.STORAGE_SECTIONS, JSON.stringify([]));
  }

  /** Aufklappbarer Abschnitt mit Kurzinfo in der Kopfzeile (z. B. „an“, „2 Routen“) */
  private section(id: string, title: string, info: string, ...children: (HTMLElement | null)[]): HTMLElement {
    const el = h(
      'details',
      { class: 'section' },
      h('summary', {}, h('span', { class: 'section-title' }, title), info ? h('span', { class: 'section-info' }, info) : null),
      h('div', { class: 'section-body' }, ...children),
    ) as HTMLDetailsElement;
    el.open = this.openSections.has(id);
    el.addEventListener('toggle', () => {
      if (el.open) this.openSections.add(id);
      else this.openSections.delete(id);
      storageSet(DeviceDialog.STORAGE_SECTIONS, JSON.stringify([...this.openSections]));
    });
    return el;
  }

  /** RIP am Router: an/aus, dazu kurze Erklärung */
  private ripFields(cfg: DeviceConfig): HTMLElement {
    const on = !!cfg.rip?.enabled;
    return h(
      'div',
      { class: 'rip-fields' },
      h('h4', {}, t('dialog.ripTitle')),
      checkField(t('dialog.ripOn'), on, (v) => {
        cfg.rip = { ...cfg.rip, enabled: v };
        this.commit();
        this.renderTab();
      }),
      help(on ? t('dialog.ripInfoOn') : t('dialog.ripInfo')),
      // Default-Route weitergeben: nur sichtbar, wenn RIP an ist
      on
        ? checkField(t('dialog.ripDefault'), !!cfg.rip?.defaultOriginate, (v) => {
            cfg.rip = { enabled: true, defaultOriginate: v };
            this.commit();
            this.renderTab();
          })
        : null,
      on && cfg.rip?.defaultOriginate && !defaultRouteOf(cfg) ? h('p', { class: 'muted' }, t('dialog.ripDefaultNoGw')) : null,
    );
  }

  private routerConfig(cfg: DeviceConfig): (HTMLElement | null)[] {
    cfg.routes ??= [];
    cfg.dhcpPool ??= { enabled: false, start: '', count: 50, mask: '255.255.255.0', gateway: '', dns: '' };
    // Physische Schnittstellen (Subinterfaces stehen in einem eigenen Abschnitt)
    const rows = cfg.ports
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => p.parent === undefined)
      .map(({ p, i }) =>
        ifRow(
          p.name,
          inlineInput(p.ip, (v) => ((p.ip = v), this.commit()), isValidIp, t('dialog.ip')),
          inlineInput(p.mask, (v) => ((p.mask = v), this.commit()), isValidMask),
          i >= ROUTER_BASE_PORTS ? this.removePortButton(cfg, i) : null,
          h('span', { class: 'muted small' }, i === 2 ? t('dialog.outside') : t('dialog.inside'), ' · ', h('span', { class: 'mono' }, `MAC ${p.mac}`)),
        ),
      );
    const canAddPort = cfg.ports.filter(isPhysical).length < MAX_ROUTER_PORTS;
    const addPort = () => {
      addRouterPort(cfg);
      this.commit();
      this.renderTab();
    };
    const on = t('sim.common.on');
    const off = t('sim.common.off');
    const join = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' · ');
    const configured = cfg.ports.filter((p) => p.ip).length;
    const staticN = (cfg.routes ?? []).length;
    const fw = cfg.firewall;
    return [
      this.nameField(cfg),
      this.section(
        'router.ifaces',
        t('dialog.interfaces'),
        t('dialog.secIfaces', { n: configured, total: cfg.ports.length }),
        ifGrid(t('dialog.colPort'), t('dialog.ip'), t('dialog.mask'), rows),
        canAddPort ? h('div', { class: 'task-actions' }, h('button', { title: t('dialog.addPortTitle'), onClick: addPort }, t('dialog.addPort'))) : null,
        this.subinterfaceFields(cfg),
      ),
      this.app.topo.ipv6
        ? this.section('router.ipv6', 'IPv6', join(cfg.ports.some((p) => p.ip6) && t('dialog.secV6Addr'), cfg.dhcp6Pool?.enabled && 'DHCPv6'), this.ipv6RouterFields(cfg))
        : null,
      this.section(
        'router.routing',
        t('dialog.routing'),
        join(staticN ? t('dialog.secStatic', { n: staticN }) : t('dialog.secNoStatic'), cfg.rip?.enabled && 'RIP'),
        textArea(
          t('dialog.routes'),
          (cfg.routes ?? []).map((r) => `${r.network} ${r.mask} ${r.nextHop}`).join('\n'),
          3,
          (v) => {
            cfg.routes = parseRoutes(v);
            this.commit();
          },
          t('dialog.routesPh'),
        ),
        help(t('dialog.routesDefaultHint')),
        this.ripFields(cfg),
      ),
      this.section(
        'router.nat',
        'NAT',
        cfg.nat ? join(on, !!cfg.portForwards?.length && t('dialog.secFwd', { n: cfg.portForwards.length })) : off,
        checkField(t('dialog.nat'), !!cfg.nat, (v) => {
          cfg.nat = v;
          this.commit();
          this.renderTab();
        }),
        cfg.nat ? this.portForwardFields(cfg) : null,
      ),
      this.section(
        'router.dhcp',
        'DHCP',
        join(cfg.dhcpPool.enabled && t('dialog.secDhcpServer'), cfg.ports.some((p) => p.relay) && t('dialog.secRelay')) || off,
        this.poolFields(cfg.dhcpPool, t('dialog.routerPoolNote')),
        this.relayFields(cfg),
      ),
      this.section('router.firewall', t('dialog.firewall'), fw?.enabled ? t('dialog.secRules', { n: fw.rules.length }) : off, this.firewallFields(cfg)),
      this.section('router.vpn', 'VPN (IPsec)', this.vpnInfo(cfg, on, off), this.vpnFields(cfg), this.remoteAccessFields(cfg)),
    ];
  }

  /** Layer-3-Switch: Switch-Ports (VLANs, Trunks, geroutete Ports), VLAN-Schnittstellen, Routing, DHCP */
  private l3SwitchConfig(cfg: DeviceConfig): (HTMLElement | null)[] {
    cfg.routes ??= [];
    cfg.dhcpPool ??= { enabled: false, start: '', count: 50, mask: '255.255.255.0', gateway: '', dns: '' };
    const off = t('sim.common.off');
    const join = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' · ');
    const svis = cfg.ports.filter((p) => p.svi);
    const vlans = new Set(cfg.ports.filter((p) => isPhysical(p) && p.mode !== 'trunk' && p.mode !== 'routed').map((p) => p.vlan ?? 1));
    const trunks = cfg.ports.filter((p) => p.mode === 'trunk').length;
    const routed = cfg.ports.filter((p) => p.mode === 'routed').length;
    const staticN = (cfg.routes ?? []).length;
    return [
      this.nameField(cfg),
      help(t('dialog.l3switchInfo')),
      this.section(
        'l3switch.ports',
        t('dialog.switchPorts'),
        join(t('dialog.secVlans', { list: [...vlans].sort((a, b) => a - b).join(', ') }), trunks > 0 && t('dialog.secTrunks', { n: trunks }), routed > 0 && t('dialog.secRouted', { n: routed }), cfg.stp === false && t('dialog.secStpOff')),
        checkField(t('dialog.stp'), cfg.stp !== false, (v) => {
          cfg.stp = v;
          this.commit();
        }),
        this.vlanFields(cfg),
      ),
      this.section(
        'l3switch.svis',
        t('dialog.svis'),
        svis.length ? svis.map((p) => `${p.name}${p.ip ? ` ${p.ip}` : ''}`).join(' · ') : t('dialog.secNoSvi'),
        this.sviFields(cfg),
      ),
      this.app.topo.ipv6
        ? this.section('l3switch.ipv6', 'IPv6', join(cfg.ports.some((p) => p.ip6) && t('dialog.secV6Addr'), cfg.dhcp6Pool?.enabled && 'DHCPv6'), this.ipv6RouterFields(cfg))
        : null,
      this.section(
        'l3switch.routing',
        t('dialog.routing'),
        join(staticN ? t('dialog.secStatic', { n: staticN }) : t('dialog.secNoStatic'), cfg.rip?.enabled && 'RIP'),
        textArea(
          t('dialog.routes'),
          (cfg.routes ?? []).map((r) => `${r.network} ${r.mask} ${r.nextHop}`).join('\n'),
          3,
          (v) => {
            cfg.routes = parseRoutes(v);
            this.commit();
          },
          t('dialog.routesPh'),
        ),
        help(t('dialog.routesDefaultHint')),
        this.ripFields(cfg),
      ),
      this.section(
        'l3switch.dhcp',
        'DHCP',
        join(cfg.dhcpPool.enabled && t('dialog.secDhcpServer'), cfg.ports.some((p) => p.relay) && t('dialog.secRelay')) || off,
        this.poolFields(cfg.dhcpPool, t('dialog.routerPoolNote')),
        this.relayFields(cfg),
      ),
    ];
  }

  /** Layer-3-Switch: VLAN-Schnittstellen (SVIs) – je VLAN ein Gateway */
  private sviFields(cfg: DeviceConfig): HTMLElement {
    const redraw = () => {
      this.commit();
      this.renderTab();
    };
    const rows = cfg.ports
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => p.svi)
      .map(({ p, i }) => {
        const vlanIn = inlineInput(
          String(p.vlan ?? ''),
          (v) => {
            const n = parseInt(v, 10);
            if (!isValidVlan(n) || cfg.ports.some((x) => x !== p && x.svi && x.vlan === n)) return this.renderTab();
            p.vlan = n;
            p.name = sviName(n);
            redraw();
          },
          (v) => isValidVlan(Number(v)),
        );
        vlanIn.classList.add('narrow');
        return ifRow(
          p.name,
          inlineInput(p.ip, (v) => ((p.ip = v), this.commit()), isValidIp, t('dialog.ip')),
          inlineInput(p.mask, (v) => ((p.mask = v), this.commit()), isValidMask),
          h('button', { class: 'icon-btn', title: t('dialog.deleteSvi'), onClick: () => (cfg.ports.splice(i, 1), redraw()) }, '🗑'),
          h('span', { class: 'if-sub-fields' }, h('label', {}, h('span', { class: 'muted' }, 'VLAN'), vlanIn), h('span', { class: 'muted small mono' }, `MAC ${p.mac}`)),
        );
      });
    const add = () => {
      // Vorschlag: erstes VLAN an den Ports, das noch keine Schnittstelle hat, sonst 10, 20, …
      const used = new Set(cfg.ports.filter((p) => p.svi).map((p) => p.vlan));
      const atPorts = cfg.ports.filter((p) => isPhysical(p) && (p.mode ?? 'access') === 'access').map((p) => p.vlan ?? 1);
      let vlan = atPorts.find((v) => v !== 1 && !used.has(v)) ?? 10;
      while (used.has(vlan)) vlan += 10;
      cfg.ports.push({ name: sviName(vlan), mac: randomMac(), ip: '', mask: '255.255.255.0', svi: true, vlan });
      redraw();
    };
    return h(
      'fieldset',
      {},
      h('legend', {}, t('dialog.svis')),
      help(t('dialog.sviInfo')),
      rows.length
        ? ifGrid(t('dialog.colName'), t('dialog.colGwAddr'), t('dialog.colMask'), rows)
        : null,
      h('div', { class: 'task-actions' }, h('button', { onClick: add }, t('dialog.addSvi'))),
    );
  }

  /** VPN Site-to-Site: Gegenstelle, Netze, Pre-Shared Key */
  private vpnFields(cfg: DeviceConfig): HTMLElement {
    const v = (cfg.vpn ??= defaultVpn());
    const redraw = () => {
      this.commit();
      this.renderTab();
    };
    const set = (k: 'peer' | 'localNet' | 'remoteNet' | 'psk') => (x: string) => {
      v[k] = x.trim();
      this.commit();
    };
    return h(
      'fieldset',
      {},
      h('legend', {}, 'Site-to-Site'),
      checkField(t('dialog.active'), v.enabled, (x) => {
        v.enabled = x;
        // Beim Einschalten das eigene Netz vorschlagen (erste LAN-Schnittstelle)
        if (x && !v.localNet) v.localNet = lanNet(cfg);
        redraw();
      }),
      v.enabled
        ? h(
            'div',
            {},
            help(t('dialog.vpnInfo')),
            h(
              'div',
              { class: 'grid2' },
              textField(t('dialog.vpnPeer'), v.peer, set('peer'), { validate: isValidIp }),
              textField(t('dialog.vpnPsk'), v.psk, set('psk'), { placeholder: t('dialog.vpnPskHint') }),
              textField(t('dialog.vpnLocal'), v.localNet, set('localNet'), { validate: isValidNet }),
              textField(t('dialog.vpnRemote'), v.remoteNet, set('remoteNet'), { validate: isValidNet }),
            ),
          )
        : null,
    );
  }

  /** Kurzinfo im Abschnittskopf: Site-to-Site und/oder Einwahl */
  private vpnInfo(cfg: DeviceConfig, on: string, off: string): string {
    const parts: string[] = [];
    if (cfg.vpn?.enabled) parts.push(cfg.vpn.peer ? `→ ${cfg.vpn.peer}` : 'Site-to-Site');
    if (cfg.remoteAccess?.enabled) parts.push(t('dialog.raShort'));
    return parts.length ? `${on} · ${parts.join(' · ')}` : off;
  }

  /** VPN-Einwahl (End-to-Site): Adresspool, erreichbares Netz, Benutzer */
  private remoteAccessFields(cfg: DeviceConfig): HTMLElement {
    const ra = (cfg.remoteAccess ??= defaultRemoteAccess());
    const redraw = () => {
      this.commit();
      this.renderTab();
    };
    const users = ra.users;
    const rows = users.map((u, i) =>
      h(
        'tr',
        {},
        h('td', {}, inlineInput(u.user, (x) => ((u.user = x.trim()), this.commit()), (x) => x.trim() !== '')),
        h('td', {}, inlineInput(u.password, (x) => ((u.password = x), this.commit()), undefined, t('dialog.raPassword'))),
        h('td', {}, h('button', { class: 'mini-btn', title: t('dialog.raDelete'), onClick: () => (users.splice(i, 1), redraw()) }, '✕')),
      ),
    );
    return h(
      'fieldset',
      {},
      h('legend', {}, t('dialog.raTitle')),
      checkField(t('dialog.active'), ra.enabled, (x) => {
        ra.enabled = x;
        if (x && !ra.nets) ra.nets = lanNet(cfg);
        redraw();
      }),
      ra.enabled
        ? h(
            'div',
            {},
            help(t('dialog.raInfo', { wan: cfg.ports[2]?.ip || 'WAN' })),
            h(
              'div',
              { class: 'grid2' },
              textField(t('dialog.raPool'), ra.pool, (x) => ((ra.pool = x.trim()), this.commit()), { validate: isValidNet }),
              textField(t('dialog.raNets'), ra.nets, (x) => ((ra.nets = x.trim()), this.commit()), { validate: isValidNet }),
            ),
            h(
              'table',
              { class: 'tbl form' },
              h('thead', {}, h('tr', {}, h('th', {}, t('dialog.raUser')), h('th', {}, t('dialog.raPassword')), h('th', {}, ''))),
              h('tbody', {}, ...rows),
            ),
            h('div', { class: 'task-actions' }, h('button', { onClick: () => (users.push({ user: '', password: '' }), redraw()) }, t('dialog.raAdd'))),
          )
        : null,
    );
  }

  /** Destination NAT: Portweiterleitungen von der WAN-Adresse zu inneren Servern */
  private portForwardFields(cfg: DeviceConfig): HTMLElement {
    const list = (cfg.portForwards ??= []);
    const redraw = () => {
      this.commit();
      this.renderTab();
    };
    const portInput = (v: number, set: (n: number) => void) => {
      const el = inlineInput(String(v), (x) => (set(Number(x)), this.commit()), (x) => x.trim() !== '' && isValidPortSpec(x));
      el.classList.add('narrow');
      return el;
    };
    const wan = cfg.ports[2]?.ip || 'WAN';
    const rows = list.map((f, i) =>
      h(
        'tr',
        {},
        h('td', {}, select([['tcp', 'TCP'], ['udp', 'UDP']], f.proto, (v) => ((f.proto = v === 'udp' ? 'udp' : 'tcp'), this.commit()))),
        h('td', { class: 'nowrap' }, h('span', { class: 'mono muted small' }, `${wan}:`), portInput(f.port, (n) => (f.port = n))),
        h('td', { class: 'muted' }, '→'),
        h('td', {}, inlineInput(f.insideIp, (v) => ((f.insideIp = v.trim()), this.commit()), isValidIp)),
        h('td', {}, portInput(f.insidePort, (n) => (f.insidePort = n))),
        h('td', {}, h('button', { class: 'mini-btn', title: t('dialog.fwdDelete'), onClick: () => (list.splice(i, 1), redraw()) }, '✕')),
      ),
    );
    return h(
      'fieldset',
      {},
      h('legend', {}, t('dialog.fwdTitle')),
      help(t('dialog.fwdInfo', { wan })),
      list.length
        ? h(
            'table',
            { class: 'tbl form fwd-table' },
            h('thead', {}, h('tr', {}, h('th', {}, t('dialog.colProto')), h('th', {}, t('dialog.fwdPublic')), h('th', {}, ''), h('th', {}, t('dialog.fwdInsideIp')), h('th', {}, t('dialog.fwdInsidePort')), h('th', {}, ''))),
            h('tbody', {}, ...rows),
          )
        : null,
      h('div', { class: 'task-actions' }, h('button', { onClick: () => (list.push({ proto: 'tcp', port: 80, insideIp: '', insidePort: 80 }), redraw()) }, t('dialog.fwdAdd'))),
    );
  }

  /** Firewall: Regeltabelle (von oben nach unten), Standardaktion, stateful */
  private firewallFields(cfg: DeviceConfig): HTMLElement {
    const fw = (cfg.firewall ??= defaultFirewall());
    const redraw = () => {
      this.commit();
      this.renderTab();
    };
    const ifaces: [string, string][] = [['any', t('dialog.all')], ...cfg.ports.map((p): [string, string] => [p.name, p.name])];
    const rows = fw.rules.map((r, i) => {
      const port = inlineInput(r.port, (v) => ((r.port = v.trim()), this.commit()), isValidPortSpec, t('dialog.all'));
      port.classList.add('narrow');
      port.disabled = r.proto === 'icmp';
      return h(
        'tr',
        {},
        h('td', { class: 'muted' }, String(i + 1)),
        h('td', {}, select([['allow', t('dialog.allow')], ['deny', t('dialog.deny')]], r.action, (v) => ((r.action = v as FirewallAction), redraw()))),
        h('td', {}, select([['any', t('dialog.all')], ['icmp', 'ICMP'], ['tcp', 'TCP'], ['udp', 'UDP']], r.proto, (v) => ((r.proto = v as FirewallProto), redraw()))),
        h('td', {}, inlineInput(r.src, (v) => ((r.src = v.trim() || 'any'), this.commit()), isValidAddrSpec, 'any')),
        h('td', {}, inlineInput(r.dst, (v) => ((r.dst = v.trim() || 'any'), this.commit()), isValidAddrSpec, 'any')),
        h('td', {}, port),
        h('td', {}, select(ifaces, r.iface || 'any', (v) => ((r.iface = v), this.commit()))),
        h(
          'td',
          { class: 'nowrap' },
          h('button', { class: 'mini-btn', title: t('dialog.up'), disabled: i === 0, onClick: () => (fw.rules.splice(i - 1, 0, ...fw.rules.splice(i, 1)), redraw()) }, '↑'),
          h('button', { class: 'mini-btn', title: t('dialog.down'), disabled: i === fw.rules.length - 1, onClick: () => (fw.rules.splice(i + 1, 0, ...fw.rules.splice(i, 1)), redraw()) }, '↓'),
          h('button', { class: 'mini-btn', title: t('dialog.deleteRule'), onClick: () => (fw.rules.splice(i, 1), redraw()) }, '✕'),
        ),
      );
    });
    return h(
      'fieldset',
      {},
      h('legend', {}, t('dialog.firewall')),
      checkField(t('dialog.active'), fw.enabled, (v) => {
        fw.enabled = v;
        redraw();
      }),
      fw.enabled
        ? h(
            'div',
            {},
            help(t('dialog.fwInfo')),
            h(
              'table',
              { class: 'tbl form fw-rules' },
              h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, t('dialog.colAction')), h('th', {}, t('dialog.colProto')), h('th', {}, t('dialog.colSrc')), h('th', {}, t('dialog.colDst')), h('th', {}, t('dialog.colPort')), h('th', {}, t('dialog.colIn')), h('th', {}, ''))),
              h('tbody', {}, ...rows),
            ),
            h('div', { class: 'task-actions' }, h('button', { onClick: () => (fw.rules.push(newFirewallRule()), redraw()) }, t('dialog.addRule'))),
            h(
              'div',
              { class: 'grid2' },
              h(
                'label',
                { class: 'field' },
                h('span', {}, t('dialog.noMatch')),
                select([['allow', t('dialog.allow')], ['deny', t('dialog.deny')]], fw.defaultAction, (v) => ((fw.defaultAction = v as FirewallAction), this.commit())),
              ),
            ),
            checkField(t('dialog.stateful'), fw.stateful, (v) => {
              fw.stateful = v;
              this.commit();
            }),
          )
        : null,
    );
  }

  /** Switch: VLAN pro Port (Access) bzw. Trunk mit erlaubten VLANs und Native VLAN */
  private vlanFields(cfg: DeviceConfig): HTMLElement {
    const linked = (i: number) => this.app.topo.links.some((l) => (l.a.device === cfg.id && l.a.port === i) || (l.b.device === cfg.id && l.b.port === i));
    const l3 = cfg.type === 'l3switch';
    const rows = cfg.ports.flatMap((p, i) => {
      if (!isPhysical(p)) return [];
      const trunk = p.mode === 'trunk';
      const routed = p.mode === 'routed';
      const vlanIn = inlineInput(String(p.vlan ?? 1), (v) => ((p.vlan = Math.max(1, Math.min(4094, parseInt(v, 10) || 1))), this.commit()), (v) => isValidVlan(Number(v)));
      const allowedIn = inlineInput(p.allowed ?? '', (v) => ((p.allowed = v), this.commit()), (v) => !!parseVlanList(v) || /^(all|alle)?$/i.test(v.trim()), t('dialog.all'));
      const nativeIn = inlineInput(String(p.native ?? 1), (v) => ((p.native = Math.max(1, Math.min(4094, parseInt(v, 10) || 1))), this.commit()), (v) => isValidVlan(Number(v)));
      vlanIn.classList.add('narrow');
      nativeIn.classList.add('narrow');
      allowedIn.classList.add('allowed');
      const mode = select(
        [
          ['access', 'Access'],
          ['trunk', t('devices.trunk')],
          ...(l3 ? ([['routed', t('dialog.routedPort')]] as [string, string][]) : []),
        ],
        p.mode ?? 'access',
        (v) => {
          p.mode = v === 'trunk' ? 'trunk' : v === 'routed' ? 'routed' : 'access';
          // Switch-Ports haben keine IP; eine geroutete Schnittstelle bekommt eine
          if (p.mode === 'routed') p.mask ||= '255.255.255.0';
          else {
            p.ip = '';
            p.mask = '';
            delete p.relay;
            delete p.helper;
          }
          this.commit();
          this.renderTab();
        },
      );
      if (routed) {
        const ip = inlineInput(p.ip, (v) => ((p.ip = v), this.commit()), isValidIp, t('dialog.ip'));
        const mask = inlineInput(p.mask, (v) => ((p.mask = v), this.commit()), isValidMask);
        // IP und Maske in einer eigenen Zeile darunter: So bleiben beide Felder auch im angedockten Fenster lesbar
        const cls = linked(i) ? '' : 'unlinked';
        return [
          h('tr', { class: `${cls} routed-head` }, h('td', {}, h('b', {}, p.name)), h('td', { colspan: 4 }, mode)),
          h('tr', { class: `${cls} routed-row` }, h('td', {}), h('td', { colspan: 4 }, h('div', { class: 'routed-ip' }, ip, mask))),
        ];
      }
      return h(
        'tr',
        { class: linked(i) ? '' : 'unlinked' },
        h('td', {}, h('b', {}, p.name)),
        h('td', {}, mode),
        h('td', {}, trunk ? h('span', { class: 'muted' }, '–') : vlanIn),
        h('td', {}, trunk ? allowedIn : h('span', { class: 'muted' }, '–')),
        h('td', {}, trunk ? nativeIn : h('span', { class: 'muted' }, '–')),
      );
    });
    return h(
      'fieldset',
      {},
      h('legend', {}, 'VLANs (802.1Q)'),
      help(l3 ? t('dialog.l3VlanInfo') : t('dialog.vlanInfo')),
      h(
        'table',
        { class: 'tbl form vlan-table' },
        h('thead', {}, h('tr', {}, h('th', {}, t('dialog.colPort')), h('th', {}, t('dialog.colMode')), h('th', {}, 'VLAN'), h('th', {}, t('dialog.colAllowed')), h('th', {}, 'Native'))),
        h('tbody', {}, ...rows),
      ),
    );
  }

  /**
   * Router: Knopf zum Entfernen einer zusätzlichen Schnittstelle. Gesperrt, solange ein Kabel steckt oder
   * Subinterfaces an ihr hängen.
   */
  private removePortButton(cfg: DeviceConfig, i: number): HTMLElement {
    const cabled = !!linkAt(this.app.topo, { device: cfg.id, port: i });
    const parent = cfg.ports.some((p) => p.parent === i);
    return h(
      'button',
      {
        class: 'icon-btn',
        disabled: cabled || parent,
        title: cabled ? t('dialog.deletePortCabled') : parent ? t('dialog.deletePortSubifs') : t('dialog.deletePort'),
        onClick: () => {
          removePortAt(this.app.topo, cfg, i);
          this.commit();
          this.renderTab();
        },
      },
      '🗑',
    );
  }

  /** Router: Subinterfaces für Router-on-a-Stick (z. B. Gi0/0.10 für VLAN 10) */
  private subinterfaceFields(cfg: DeviceConfig): HTMLElement {
    const physical = cfg.ports.map((p, i) => ({ p, i })).filter(({ p, i }) => p.parent === undefined && i !== 2);
    const subs = cfg.ports.map((p, i) => ({ p, i })).filter(({ p }) => p.parent !== undefined);
    const rename = (p: PortConfig) => {
      p.name = `${cfg.ports[p.parent ?? 0]?.name}.${p.vlan}`;
    };
    const rows = subs.map(({ p, i }) => {
      const parentSel = select(
            physical.map(({ p: pp, i: pi }): [string, string] => [String(pi), pp.name]),
            String(p.parent),
            (v) => {
              p.parent = Number(v);
              p.mac = cfg.ports[p.parent].mac;
              rename(p);
              this.commit();
              this.renderTab();
            },
          );
      const vlanIn = inlineInput(String(p.vlan ?? ''), (v) => {
            p.vlan = Math.max(1, Math.min(4094, parseInt(v, 10) || 1));
            rename(p);
            this.commit();
            this.renderTab();
          }, (v) => isValidVlan(Number(v)));
      vlanIn.classList.add('narrow');
      return ifRow(
        p.name,
        inlineInput(p.ip, (v) => ((p.ip = v), this.commit()), isValidIp, t('dialog.ip')),
        inlineInput(p.mask, (v) => ((p.mask = v), this.commit()), isValidMask),
          h(
            'button',
            {
              class: 'icon-btn',
              title: t('dialog.deleteSubif'),
              onClick: () => {
                removePortAt(this.app.topo, cfg, i);
                this.commit();
                this.renderTab();
              },
            },
            '🗑',
          ),
        h('span', { class: 'if-sub-fields' }, h('label', {}, h('span', { class: 'muted' }, t('dialog.colPort')), parentSel), h('label', {}, h('span', { class: 'muted' }, 'VLAN'), vlanIn)),
      );
    });
    const add = () => {
      const parent = physical[0]?.i ?? 0;
      const used = new Set(subs.map(({ p }) => p.vlan));
      let vlan = 10;
      while (used.has(vlan)) vlan += 10;
      const p: PortConfig = { name: '', mac: cfg.ports[parent].mac, ip: '', mask: '255.255.255.0', parent, vlan };
      rename(p);
      cfg.ports.push(p);
      this.commit();
      this.renderTab();
    };
    return h(
      'fieldset',
      {},
      h('legend', {}, t('dialog.subifs')),
      help(t('dialog.subifInfo')),
      subs.length ? ifGrid(t('dialog.colName'), t('dialog.colGwAddr'), t('dialog.colMask'), rows) : null,
      h('div', { class: 'task-actions' }, h('button', { onClick: add }, t('dialog.addSubif'))),
    );
  }

  /** DHCP-Relay (ip helper-address) pro Schnittstelle – standardmäßig aus. */
  private relayFields(cfg: DeviceConfig): HTMLElement {
    const rows = l3Ifaces(cfg).map((p) => {
      const ip = inlineInput(p.helper ?? '', (v) => ((p.helper = v), this.commit()), isValidIp, t('dialog.dhcpServerIp'));
      ip.disabled = !p.relay;
      const on = h('input', { type: 'checkbox', checked: !!p.relay });
      on.addEventListener('change', () => {
        p.relay = on.checked;
        ip.disabled = !on.checked;
        this.commit();
      });
      return h('tr', {}, h('td', {}, h('b', {}, p.name)), h('td', {}, h('label', { class: 'check' }, on, t('dialog.activeSuffix'))), h('td', {}, ip));
    });
    return h(
      'fieldset',
      {},
      h('legend', {}, t('dialog.relay')),
      help(t('dialog.relayInfo')),
      h('table', { class: 'tbl form' }, h('thead', {}, h('tr', {}, h('th', {}, t('dialog.colIface')), h('th', {}, t('dialog.colRelay')), h('th', {}, t('dialog.colDhcpServer')))), h('tbody', {}, ...rows)),
    );
  }

  private internetConfig(cfg: DeviceConfig): (HTMLElement | null)[] {
    const p = cfg.ports[0];
    cfg.services ??= {
      dhcp: { enabled: false, start: '', count: 0, mask: '', gateway: '', dns: '' },
      dns: { enabled: true, records: [] },
      http: { enabled: true, page: '' },
    };
    const services = cfg.services;
    return [
      this.nameField(cfg),
      help(t('dialog.internetInfo')),
      h(
        'div',
        { class: 'grid2' },
        textField(t('dialog.providerIp'), p.ip, (v) => ((p.ip = v), this.commit()), { validate: isValidIp }),
        textField(t('dialog.mask'), p.mask, (v) => ((p.mask = v), this.commit()), { validate: isValidMask }),
      ),
      help(t('dialog.publicDns', { dns: PUBLIC_DNS, gw: p.ip || t('dialog.gatewayIp') })),
      textArea(
        t('dialog.publicServers'),
        services.dns.records.map(recordLine).join('\n'),
        5,
        (v) => {
          services.dns.records = parseRecords(v);
          this.commit();
        },
        'www.example.com 93.184.216.34',
      ),
    ];
  }

  private poolFields(pool: DhcpPoolConfig, note: string, opts: { legend?: string; named?: boolean; onRemove?: () => void } = {}): HTMLElement {
    return h(
      'fieldset',
      {},
      h(
        'legend',
        {},
        opts.legend ?? t('dialog.dhcpServer'),
        opts.onRemove ? h('button', { class: 'mini-btn', title: t('dialog.removeRange'), onClick: opts.onRemove, style: 'margin-left:8px' }, t('dialog.remove')) : null,
      ),
      checkField(t('dialog.active'), pool.enabled, (v) => {
        pool.enabled = v;
        this.commit();
      }),
      opts.named
        ? textField(t('dialog.rangeName'), pool.name ?? '', (v) => ((pool.name = v), this.commit()))
        : null,
      h(
        'div',
        { class: 'grid2' },
        textField(t('dialog.start'), pool.start, (v) => ((pool.start = v), this.commit()), { validate: isValidIp }),
        textField(t('dialog.count'), String(pool.count), (v) => {
          pool.count = Math.max(1, Math.min(1000, parseInt(v, 10) || 1));
          this.commit();
        }, { validate: (v) => /^\d+$/.test(v) }),
        textField(t('dialog.mask'), pool.mask, (v) => ((pool.mask = v), this.commit()), { validate: isValidMask }),
        textField(t('dialog.gateway'), pool.gateway, (v) => ((pool.gateway = v), this.commit()), { validate: isValidIp }),
        textField(t('dialog.dns'), pool.dns, (v) => ((pool.dns = v), this.commit()), { validate: isValidIp }),
        textField(
          t('dialog.leaseTime'),
          pool.leaseTime ? String(pool.leaseTime) : '',
          (v) => {
            const n = parseInt(v, 10);
            if (n >= MIN_LEASE) pool.leaseTime = n;
            else delete pool.leaseTime;
            this.commit();
          },
          { validate: (v) => /^\d+$/.test(v) && Number(v) >= MIN_LEASE, placeholder: String(DEFAULT_LEASE) },
        ),
      ),
      help(note),
      help(t('dialog.leaseHint', { min: MIN_LEASE })),
    );
  }

  // ---------- Dienste (Server) ----------

  private servicesTab(cfg: DeviceConfig): (HTMLElement | null)[] {
    const s = cfg.services;
    if (!s) return [h('p', {}, t('dialog.noServices'))];
    s.dhcpExtra ??= [];
    const extra = s.dhcpExtra;
    const addPool = () => {
      extra.push({ name: t('dialog.rangeN', { n: extra.length + 2 }), enabled: true, start: '', count: 50, mask: '255.255.255.0', gateway: '', dns: this.cfg?.ports[0]?.ip ?? '' });
      this.commit();
      this.renderTab();
    };
    // Aufklappbare Abschnitte wie beim Router, Kurzinfo in der Kopfzeile
    const on = t('sim.common.on');
    const off = t('sim.common.off');
    const ranges = [s.dhcp, ...extra].filter((p) => p.enabled).length + (this.app.topo.ipv6 && s.dhcp6?.enabled ? 1 : 0);
    return [
      this.section(
        'server.dhcp',
        'DHCP',
        ranges ? t('dialog.secRanges', { n: ranges }) : off,
        help(t('dialog.servicesInfo')),
        ...this.dhcpServiceFields(s, extra, addPool),
      ),
      this.section(
        'server.dns',
        t('dialog.dns'),
        s.dns.enabled ? t('dialog.secRecords', { n: s.dns.records.length }) : off,
        checkField(t('dialog.active'), s.dns.enabled, (v) => {
          s.dns.enabled = v;
          this.commit();
          this.renderTab();
        }),
        textArea(
          this.app.topo.ipv6 ? t('dialog.dnsRecords6') : t('dialog.dnsRecords'),
          s.dns.records.map(recordLine).join('\n'),
          4,
          (v) => {
            s.dns.records = parseRecords(v);
            this.commit();
            this.renderTab();
          },
          'intranet.lan 192.168.1.50',
        ),
        help(t('dialog.dnsNsHint')),
        h(
          'label',
          { class: 'field' },
          h('span', {}, t('dialog.dnsMode')),
          select(
            [
              ['forward', t('dialog.dnsModeForward')],
              ['iterative', t('dialog.dnsModeIterative')],
            ],
            s.dns.mode ?? 'forward',
            (v) => {
              if (v === 'iterative') s.dns.mode = 'iterative';
              else delete s.dns.mode;
              this.commit();
              this.renderTab();
            },
          ),
        ),
        ...(s.dns.mode === 'iterative'
          ? [
              textField(t('dialog.dnsRootHint'), s.dns.rootHint ?? '', (v) => ((s.dns.rootHint = v), this.commit()), {
                validate: (v) => isValidIp(v) || isValidIp6(v),
                placeholder: '198.51.100.10',
              }),
              help(t('dialog.dnsIterative')),
            ]
          : [help(t('dialog.dnsForward'))])),
      this.section(
        'server.web',
        t('dialog.webServer'),
        s.http.enabled ? on : off,
        checkField(t('dialog.active'), s.http.enabled, (v) => {
          s.http.enabled = v;
          this.commit();
          this.renderTab();
        }),
        textArea(t('dialog.homePage'), s.http.page, 8, (v) => {
          s.http.page = v;
          this.commit();
        }),
        textArea(
          t('dialog.files', { max: MAX_FILE_SIZE }),
          (s.http.files ?? []).map(fileLine).join('\n'),
          3,
          (v) => {
            const files = parseFiles(v);
            if (files.length) s.http.files = files;
            else delete s.http.files;
            this.commit();
          },
          'bericht.pdf 5000',
        ),
        help(t('dialog.filesInfo', { ip: cfg.ports[0]?.ip || '192.168.1.20' }))),
    ];
  }

  /** DHCP-Bereiche des Servers (Bereich 1, weitere Bereiche, DHCPv6) */
  private dhcpServiceFields(s: NonNullable<DeviceConfig['services']>, extra: DhcpPoolConfig[], addPool: () => void): (HTMLElement | null)[] {
    return [
      this.poolFields(s.dhcp, t('dialog.range1Note'), { legend: t('dialog.dhcpRangeN', { n: 1 }), named: true }),
      ...extra.map((p, i) =>
        this.poolFields(p, t('dialog.rangeOtherNote'), {
          legend: t('dialog.dhcpRangeN', { n: i + 2 }),
          named: true,
          onRemove: () => {
            extra.splice(i, 1);
            this.commit();
            this.renderTab();
          },
        }),
      ),
      h('div', { class: 'task-actions' }, h('button', { onClick: addPool }, t('dialog.addRange'))),
      this.app.topo.ipv6 ? this.pool6Fields((s.dhcp6 ??= defaultPool6()), t('dialog.dhcp6ServerNote')) : null,
    ];
  }

  // ---------- Eingabeaufforderung ----------

  private terminalTab(cfg: DeviceConfig): (HTMLElement | null)[] {
    this.termOut = h('pre', { class: 'term-out' });
    this.histPos = -1;
    const input = h('input', {
      class: 'term-in',
      type: 'text',
      spellcheck: 'false',
      autocomplete: 'off',
    });
    input.addEventListener('keydown', (e) => {
      const term = this.app.terminal(cfg.id);
      if (e.key === 'Enter') {
        if (term.busy) return;
        executeCommand(this.app, cfg.id, input.value);
        input.value = '';
        this.histPos = -1;
        this.updateTerminal();
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const hist = term.history;
        if (!hist.length) return;
        e.preventDefault();
        if (e.key === 'ArrowUp') {
          this.histPos = this.histPos < 0 ? hist.length - 1 : Math.max(0, this.histPos - 1);
        } else {
          if (this.histPos < 0) return;
          this.histPos++;
          if (this.histPos >= hist.length) {
            this.histPos = -1;
            input.value = '';
            return;
          }
        }
        input.value = hist[this.histPos];
      }
    });
    // Wie in einer echten Konsole: Prompt direkt unter der Ausgabe, während eines Befehls keine Eingabezeile
    this.termLine = h('div', { class: 'term-line' }, h('span', { class: 'term-prompt' }, promptFor(this.app, cfg.id)), input);
    this.termIn = input;
    this.termBox = h('div', { class: 'terminal', tabindex: '0' }, this.termOut, this.termLine);
    this.termBox.addEventListener('click', () => {
      if (window.getSelection()?.toString()) return; // Text markieren/kopieren erlauben
      if (!this.app.terminal(cfg.id).busy) input.focus();
      else this.termBox?.focus();
    });
    // Strg+C bricht einen laufenden Befehl ab (auch wenn die Eingabezeile gerade versteckt ist)
    this.termBox.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.key.toLowerCase() === 'c' && this.app.terminal(cfg.id).busy) {
        e.preventDefault();
        abortCommand(this.app, cfg.id);
        this.updateTerminal();
      }
    });
    requestAnimationFrame(() => input.focus());
    return [this.termBox];
  }

  private termBox: HTMLElement | null = null;
  private termLine: HTMLElement | null = null;
  private termIn: HTMLInputElement | null = null;
  private termWasBusy = false;

  private updateTerminal(): void {
    if (!this.termOut || !this.id) return;
    const t = this.app.terminal(this.id);
    const text = t.lines.join('\n');
    const changed = this.termOut.textContent !== text;
    if (changed) this.termOut.textContent = text;
    if (this.termLine) this.termLine.hidden = t.busy;
    // Befehl läuft: Fokus auf die Konsole (für Strg+C); fertig: Eingabezeile wieder fokussieren
    if (t.busy && !this.termWasBusy) this.termBox?.focus();
    if (!t.busy && this.termWasBusy) this.termIn?.focus();
    this.termWasBusy = t.busy;
    if (changed && this.termBox) this.termBox.scrollTop = this.termBox.scrollHeight;
  }

  // ---------- Browser ----------

  private browserTab(cfg: DeviceConfig): (HTMLElement | null)[] {
    const st = this.app.browser(cfg.id);
    const url = h('input', { type: 'text', class: 'url', value: st.url, spellcheck: 'false' });
    const go = () => this.app.browse(cfg.id, url.value);
    url.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') go();
    });
    this.browserUrl = url;
    this.browserView = h('div', { class: 'browser-view' });
    this.browserKey = '';
    return [h('div', { class: 'url-bar' }, h('span', { class: 'muted' }, 'http://'), url, h('button', { onClick: go }, t('dialog.open'))), this.browserView];
  }

  private updateBrowser(): void {
    if (!this.browserView || !this.id) return;
    const st = this.app.browser(this.id);
    // Im pausierten Simulationsmodus läuft kein Paket los: beim Laden darauf hinweisen
    const paused = this.app.mode === 'simulation' && !this.app.playing;
    const key = `${st.loading}|${st.loading && paused}|${st.error ?? ''}|${st.status ?? ''}|${st.html ?? ''}|${st.file ? JSON.stringify(st.file) : ''}`;
    if (key === this.browserKey) return;
    this.browserKey = key;
    // Nach einem Klick auf einen Link steht die neue Adresse in der Adresszeile
    if (this.browserUrl && document.activeElement !== this.browserUrl) this.browserUrl.value = st.url;
    const id = this.id;
    const home = () => h('button', { class: 'mini-btn', onClick: () => this.app.browse(id, siteRoot(st.url)) }, t('dialog.backToPage'));
    if (st.loading) {
      this.browserView.replaceChildren(h('p', { class: 'muted' }, t('dialog.loading')), ...(paused ? [h('p', { class: 'hint-paused' }, t('dialog.simPaused'))] : []));
    } else if (st.error) {
      this.browserView.replaceChildren(h('div', { class: 'error' }, st.error));
    } else if (st.file) {
      const f = st.file;
      this.browserView.replaceChildren(
        h('div', { class: 'muted' }, t('dialog.httpFrom', { status: st.status ?? '', ip: st.ip ?? '' })),
        h('div', { class: 'download-done' }, h('b', {}, t('dialog.downloadDone', { file: f.name })), h('br'), t('dialog.downloadInfo', { size: f.size, n: f.segments })),
        home(),
      );
    } else if (st.html !== undefined) {
      // Ohne Skripte, aber gleicher Ursprung: So lassen sich Klicks auf Links abfangen und im simulierten Browser öffnen
      const frame = h('iframe', { sandbox: 'allow-same-origin', title: t('dialog.webPage') });
      frame.addEventListener('load', () => {
        frame.contentDocument?.addEventListener('click', (e) => {
          const a = (e.target as Element | null)?.closest?.('a');
          if (!a) return;
          e.preventDefault();
          const next = resolveLink(st.url, a.getAttribute('href') ?? '');
          if (next) this.app.browse(id, next);
        });
      });
      frame.srcdoc = st.html;
      this.browserView.replaceChildren(h('div', { class: 'muted' }, t('dialog.httpFrom', { status: st.status ?? '', ip: st.ip ?? '' })), frame);
    } else {
      this.browserView.replaceChildren();
    }
  }

  // ---------- Status ----------

  private updateStatus(): void {
    if (!this.id) return;
    const dev = this.app.engine.device(this.id);
    const tables = dev?.status() ?? [];
    const key = JSON.stringify(tables);
    if (key === this.statusKey) return;
    this.statusKey = key;
    this.body.replaceChildren(
      ...tables.map(renderTable),
    );
  }
}

/**
 * Schnittstellen als Raster statt Tabelle: oben Name, IP und Maske (die Felder teilen sich die Breite),
 * darunter klein weitere Angaben (MAC, VLAN …). So bleiben die Felder auch im angedockten Fenster lesbar.
 */
function ifRow(name: string, ip: HTMLElement, mask: HTMLElement, del: HTMLElement | null, sub: HTMLElement | null): HTMLElement {
  return h(
    'div',
    { class: 'if-row' },
    h('b', { class: 'if-name' }, name),
    h('span', { class: 'if-ip' }, ip),
    h('span', { class: 'if-mask' }, mask),
    h('span', { class: 'if-del' }, del),
    sub ? h('span', { class: 'if-sub' }, sub) : null,
  );
}

function ifGrid(nameHead: string, ipHead: string, maskHead: string, rows: HTMLElement[]): HTMLElement {
  return h(
    'div',
    { class: 'if-grid' },
    h('div', { class: 'if-row if-head' }, h('span', { class: 'if-name' }, nameHead), h('span', { class: 'if-ip' }, ipHead), h('span', { class: 'if-mask' }, maskHead)),
    ...rows,
  );
}

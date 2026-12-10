// Gerätedialog mit Reitern: Konfiguration, Dienste, Eingabeaufforderung, Browser, Status.
import type { App } from './app';
import { h, makeDraggable, placeInView } from './dom';
import { abortCommand, executeCommand } from './terminal';
import {
  DEVICE_LABELS,
  defaultFirewall,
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
} from '../model/topology';
import { isValidIp, isValidMask, prefixToMask } from '../net/addr';
import { isValidIp6, isValidPrefixLen, linkLocal } from '../net/ipv6';
import type { StatusTable } from '../sim/device';
import { PUBLIC_DNS } from '../sim/devices/internet';
import { isValidAddrSpec, isValidPortSpec } from '../sim/firewall';

type TabId = 'config' | 'services' | 'cmd' | 'browser' | 'status';

const TAB_LABELS: Record<TabId, string> = {
  config: 'Konfiguration',
  services: 'Dienste',
  cmd: 'Eingabeaufforderung',
  browser: 'Browser',
  status: 'Status',
};

function tabsFor(cfg: DeviceConfig): TabId[] {
  switch (cfg.type) {
    case 'server':
      return ['config', 'services', 'cmd', 'browser', 'status'];
    case 'pc':
    case 'laptop':
    case 'phone':
      return ['config', 'cmd', 'browser', 'status'];
    default:
      return ['config', 'status'];
  }
}

// ---------- Formular-Helfer ----------

interface FieldOpts {
  validate?: (v: string) => boolean;
  placeholder?: string;
  disabled?: boolean;
}

function textField(label: string, value: string, onCommit: (v: string) => void, opts: FieldOpts = {}): HTMLElement {
  const input = h('input', { type: 'text', value, placeholder: opts.placeholder, disabled: opts.disabled, spellcheck: 'false' });
  const check = () => {
    const v = input.value.trim();
    input.classList.toggle('invalid', !!opts.validate && v !== '' && !opts.validate(v));
  };
  input.addEventListener('input', check);
  input.addEventListener('change', () => {
    check();
    onCommit(input.value.trim());
  });
  check();
  return h('label', { class: 'field' }, h('span', {}, label), input);
}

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

function select(options: [string, string][], value: string, onChange: (v: string) => void): HTMLSelectElement {
  const s = h('select', {}, ...options.map(([v, l]) => h('option', { value: v }, l)));
  s.value = value;
  s.addEventListener('change', () => onChange(s.value));
  return s;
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
      const t = l.split(/\s+/).filter((x) => x.toLowerCase() !== 'via');
      let [network = '', mask = '', nextHop = ''] = t;
      if (network.includes('/')) {
        const [n, p] = network.split('/');
        nextHop = mask;
        mask = prefixToMask(Number(p));
        network = n;
      }
      return { network, mask, nextHop };
    });
}

function parseRecords(text: string): DnsRecord[] {
  return text
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter((t) => t.length >= 2 && t[0])
    .map(([name, ip]) => ({ name, ip }));
}

function renderTable(t: StatusTable): HTMLElement {
  return h(
    'section',
    {},
    h('h3', {}, t.title),
    t.rows.length
      ? h(
          'table',
          { class: 'tbl' },
          h('thead', {}, h('tr', {}, ...t.head.map((c) => h('th', {}, c)))),
          h('tbody', {}, ...t.rows.map((r) => h('tr', {}, ...r.map((c) => h('td', { class: 'mono' }, c))))),
        )
      : h('p', { class: 'muted' }, '(leer)'),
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
  private browserKey = '';
  private statusKey = '';
  private readonly box: HTMLElement;

  constructor(
    private readonly app: App,
    root: HTMLElement,
  ) {
    this.titleEl = h('h2');
    this.tabsEl = h('nav', { class: 'tabs' });
    this.body = h('div', { class: 'dlg-body' });
    const head = h(
      'div',
      { class: 'dlg-head', title: 'Zum Verschieben ziehen' },
      this.titleEl,
      h('button', { class: 'icon-btn', title: 'Schließen (Esc)', onClick: () => this.close() }, '✕'),
    );
    this.box = h('div', { class: 'dialog', role: 'dialog' }, head, this.tabsEl, this.body);
    // Nicht-modal wie in Packet Tracer: Arbeitsfläche bleibt sichtbar und bedienbar, Fenster ist verschiebbar
    this.overlay = h('div', { class: 'overlay floating', hidden: true }, this.box);
    makeDraggable(this.box, head);
    root.append(this.overlay);
  }

  isOpen(): boolean {
    return this.id !== null;
  }

  private get cfg(): DeviceConfig | null {
    return this.app.topo.devices.find((d) => d.id === this.id) ?? null;
  }

  open(id: string): void {
    this.id = id;
    this.tab = 'config';
    this.overlay.hidden = false;
    this.renderAll();
    // Wurde das Fenster verschoben, bleibt es dort – aber immer im sichtbaren Bereich
    if (this.box.style.position === 'fixed') placeInView(this.box, this.box.offsetLeft, this.box.offsetTop);
  }

  close(): void {
    this.id = null;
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
    this.tabsEl.replaceChildren(
      ...tabs.map((t) =>
        h(
          'button',
          {
            class: t === this.tab ? 'active' : '',
            onClick: () => {
              this.tab = t;
              this.renderAll();
            },
          },
          TAB_LABELS[t],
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
        h('p', { class: 'hint' }, '🔒 Dieses Gerät ist in der Aufgabe schreibgeschützt. Du kannst seine Konfiguration ansehen, aber nicht ändern.'),
        h('fieldset', { class: 'locked', disabled: true }, ...nodes),
      ];
    }
    this.body.replaceChildren(...nodes);
    if (this.tab === 'cmd') this.updateTerminal();
    if (this.tab === 'browser') this.updateBrowser();
  }


  // ---------- Konfiguration ----------

  private nameField(cfg: DeviceConfig): HTMLElement {
    return textField('Gerätename', cfg.name, (v) => {
      if (v) cfg.name = v;
      this.commit();
    });
  }

  private configTab(cfg: DeviceConfig): (HTMLElement | null)[] {
    switch (cfg.type) {
      case 'router':
        return this.routerConfig(cfg);
      case 'switch': {
        const prio = select(
          Array.from({ length: 16 }, (_, i): [string, string] => [String(i * 4096), String(i * 4096) + (i * 4096 === 32768 ? ' (Standard)' : i === 0 ? ' (wird sicher Root)' : '')]),
          String(cfg.stpPriority ?? 32768),
          (v) => {
            cfg.stpPriority = Number(v);
            this.commit();
          },
        );
        return [
          this.nameField(cfg),
          h('p', { class: 'muted' }, 'Der Switch arbeitet auf Schicht 2 und braucht keine IP-Konfiguration. Er lernt automatisch, an welchem Port welche MAC-Adresse hängt (siehe Reiter „Status“).'),
          this.vlanFields(cfg),
          h(
            'fieldset',
            {},
            h('legend', {}, 'Spanning Tree (STP)'),
            checkField('STP aktiv (verhindert Schleifen zwischen Switches)', cfg.stp !== false, (v) => {
              cfg.stp = v;
              this.commit();
            }),
            h('label', { class: 'field' }, h('span', {}, 'Bridge-Priorität (kleiner = wird eher Root-Bridge)'), prio),
            h(
              'p',
              { class: 'muted' },
              'Die Switches wählen den mit der kleinsten Bridge-ID (Priorität, dann MAC) zur Root-Bridge. Redundante Verbindungen werden blockiert ' +
                '(orange LED) und springen bei einem Ausfall ein. LEDs: grün = Forwarding, gelb = Learning, orange = Blocking. ' +
                'Ohne STP kreisen Broadcasts endlos (Broadcast-Sturm).',
            ),
          ),
        ];
      }
      case 'internet':
        return this.internetConfig(cfg);
      case 'hub':
        return [
          this.nameField(cfg),
          h(
            'p',
            { class: 'muted' },
            'Ein Hub hat nichts zu konfigurieren: Er arbeitet nur auf Schicht 1 und gibt jedes Signal an alle anderen Ports weiter – auch Unicast-Frames. ' +
              'Alle angeschlossenen Geräte bekommen alles mit (eine Kollisionsdomäne). Vergleiche im Simulationsmodus mit einem Switch, der gezielt weiterleitet.',
          ),
        ];
      default:
        return this.hostConfig(cfg);
    }
  }

  private hostConfig(cfg: DeviceConfig): (HTMLElement | null)[] {
    const p = cfg.ports[0];
    const dis = cfg.dhcpClient;
    return [
      this.nameField(cfg),
      h('h3', {}, `Schnittstelle ${p.name}`),
      h('p', { class: 'muted mono' }, `MAC-Adresse: ${p.mac}`),
      h(
        'div',
        { class: 'radio-row' },
        radio(`ipmode-${cfg.id}`, 'Statisch', !cfg.dhcpClient, () => {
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
          ? h('button', { onClick: () => executeCommand(this.app, cfg.id, 'ipconfig /renew') }, 'Adresse neu anfordern')
          : null,
      ),
      h(
        'div',
        { class: 'grid2' },
        textField('IP-Adresse', p.ip, (v) => ((p.ip = v), this.commit()), { validate: isValidIp, disabled: dis, placeholder: 'z. B. 192.168.1.20' }),
        textField('Subnetzmaske', p.mask, (v) => ((p.mask = v), this.commit()), { validate: isValidMask, disabled: dis, placeholder: '255.255.255.0' }),
        textField('Standard-Gateway', cfg.gateway, (v) => ((cfg.gateway = v), this.commit()), { validate: isValidIp, disabled: dis, placeholder: 'z. B. 192.168.1.1' }),
        textField('DNS-Server', cfg.dns, (v) => ((cfg.dns = v), this.commit()), { validate: isValidIp, disabled: dis, placeholder: 'z. B. 192.168.1.10' }),
      ),
      dis ? h('p', { class: 'muted' }, 'Die Werte werden per DHCP bezogen.') : null,
      this.ipv6HostFields(cfg),
    ];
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
        radio(`ip6mode-${cfg.id}`, 'Automatisch', slaac, () => {
          cfg.ip6Mode = 'slaac';
          delete p.ip6;
          delete cfg.gateway6;
          delete cfg.dns6;
          this.commit();
          this.app.requestSlaac(cfg.id);
          this.renderTab();
        }),
        radio(`ip6mode-${cfg.id}`, 'Statisch', !slaac, () => {
          cfg.ip6Mode = 'static';
          this.commit();
          this.renderTab();
        }),
        slaac ? h('button', { onClick: () => this.app.requestSlaac(cfg.id), title: 'Router Solicitation senden' }, 'Router anfragen') : null,
      ),
      h('p', { class: 'muted mono' }, `Link-Local: ${linkLocal(p.mac)}`),
      slaac
        ? h(
            'p',
            { class: 'muted mono' },
            p.ip6
              ? `Adresse: ${p.ip6}/${p.prefix6 ?? 64}  ·  Gateway: ${cfg.gateway6 ?? '–'}${cfg.dns6 ? `  ·  DNS: ${cfg.dns6}` : ''}`
              : 'Noch keine Adresse – es ist kein Router Advertisement angekommen.',
          )
        : h(
            'div',
            { class: 'grid2' },
            textField('IPv6-Adresse', p.ip6 ?? '', (v) => ((p.ip6 = v), this.commit()), { validate: isValidIp6, placeholder: 'z. B. 2001:db8:1::10' }),
            textField('Präfixlänge', String(p.prefix6 ?? 64), (v) => ((p.prefix6 = Math.max(0, Math.min(128, parseInt(v, 10) || 64))), this.commit()), {
              validate: (v) => isValidPrefixLen(Number(v)),
            }),
            textField('Standard-Gateway (IPv6)', cfg.gateway6 ?? '', (v) => ((cfg.gateway6 = v), this.commit()), {
              validate: isValidIp6,
              placeholder: 'z. B. 2001:db8:1::1 oder fe80::…',
            }),
            textField('DNS-Server (IPv6)', cfg.dns6 ?? '', (v) => ((cfg.dns6 = v), this.commit()), { validate: isValidIp6, placeholder: 'z. B. 2001:db8:1::10' }),
          ),
    );
  }

  /** IPv6 am Router: Adresse, Präfix und Router Advertisements je Schnittstelle, statische IPv6-Routen */
  private ipv6RouterFields(cfg: DeviceConfig): HTMLElement | null {
    if (!this.app.topo.ipv6) return null;
    const rows = cfg.ports.map((p) => {
      const ra = select(
        [
          ['off', 'aus'],
          ['slaac', 'SLAAC'],
          ['slaac-dhcp6', 'SLAAC + DNS per DHCPv6'],
          ['dhcp6', 'DHCPv6 (Adresse)'],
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
      return h(
        'tr',
        {},
        h('td', {}, h('b', {}, p.name), h('div', { class: 'muted mono small' }, linkLocal(p.mac))),
        h('td', {}, inlineInput(p.ip6 ?? '', (v) => ((p.ip6 = v), this.commit()), isValidIp6, '2001:db8:1::1')),
        h('td', {}, pre),
        h('td', {}, ra),
      );
    });
    return h(
      'fieldset',
      {},
      h('legend', {}, 'IPv6'),
      h(
        'p',
        { class: 'muted' },
        'Router Advertisements (RA) teilen den Endgeräten das Präfix mit. SLAAC: Die Geräte bilden ihre Adresse selbst. DHCPv6: Das RA verweist auf einen DHCPv6-Server (M-/O-Flag). Die Link-Local-Adresse (fe80::) entsteht automatisch aus der MAC.',
      ),
      h(
        'table',
        { class: 'tbl form' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Schnittstelle / Link-Local'), h('th', {}, 'IPv6-Adresse'), h('th', {}, 'Präfix'), h('th', {}, 'RA'))),
        h('tbody', {}, ...rows),
      ),
      textArea(
        'Statische IPv6-Routen – eine pro Zeile: Präfix/Länge NextHop  (Default-Route: ::/0 NextHop)',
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
      this.pool6Fields((cfg.dhcp6Pool ??= defaultPool6()), 'DHCPv6-Server des Routers – bedient die Schnittstelle, in deren Netz das Präfix liegt.'),
    );
  }

  /** DHCPv6-Bereich: Präfix, Start (Hex) und Anzahl, DNS-Server */
  private pool6Fields(pool: Dhcp6PoolConfig, note: string): HTMLElement {
    return h(
      'fieldset',
      {},
      h('legend', {}, 'DHCPv6-Server'),
      checkField('aktiv', pool.enabled, (v) => {
        pool.enabled = v;
        this.commit();
        this.renderTab();
      }),
      pool.enabled
        ? h(
            'div',
            { class: 'grid2' },
            textField('Präfix', pool.prefix, (v) => ((pool.prefix = v), this.commit()), { validate: isValidIp6, placeholder: '2001:db8:1::' }),
            textField('Präfixlänge', String(pool.len), (v) => ((pool.len = Math.max(0, Math.min(128, parseInt(v, 10) || 64))), this.commit()), {
              validate: (v) => isValidPrefixLen(Number(v)),
            }),
            textField('Erste Adresse (Hex, hinter dem Präfix)', pool.start, (v) => ((pool.start = v), this.commit()), {
              validate: (v) => /^[0-9a-fA-F]{1,4}$/.test(v),
              placeholder: '100',
            }),
            textField('Anzahl Adressen', String(pool.count), (v) => ((pool.count = Math.max(1, Math.min(1000, parseInt(v, 10) || 1))), this.commit()), {
              validate: (v) => /^\d+$/.test(v),
            }),
            textField('DNS-Server (IPv6)', pool.dns, (v) => ((pool.dns = v), this.commit()), { validate: isValidIp6, placeholder: '2001:db8:1::10' }),
          )
        : null,
      pool.enabled ? h('p', { class: 'muted' }, note) : null,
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
        h(
          'tr',
          {},
          h('td', {}, h('b', {}, p.name), i === 2 ? h('div', { class: 'muted' }, 'außen / Internet') : h('div', { class: 'muted' }, 'innen / LAN')),
          h('td', {}, inlineInput(p.ip, (v) => ((p.ip = v), this.commit()), isValidIp, 'IP-Adresse')),
          h('td', {}, inlineInput(p.mask, (v) => ((p.mask = v), this.commit()), isValidMask, '255.255.255.0')),
          h('td', { class: 'mono muted small' }, p.mac),
        ),
      );
    return [
      this.nameField(cfg),
      h('h3', {}, 'Schnittstellen'),
      h(
        'table',
        { class: 'tbl form' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Port'), h('th', {}, 'IP-Adresse'), h('th', {}, 'Subnetzmaske'), h('th', {}, 'MAC'))),
        h('tbody', {}, ...rows),
      ),
      this.subinterfaceFields(cfg),
      this.ipv6RouterFields(cfg),
      h('h3', {}, 'Routing'),
      textField('Default-Route (Next Hop, z. B. Gateway des Providers)', cfg.gateway, (v) => ((cfg.gateway = v), this.commit()), {
        validate: isValidIp,
        placeholder: 'z. B. 203.0.113.1',
      }),
      textArea(
        'Statische Routen – eine pro Zeile: Netz Maske NextHop  (oder Netz/Präfix NextHop)',
        (cfg.routes ?? []).map((r) => `${r.network} ${r.mask} ${r.nextHop}`).join('\n'),
        3,
        (v) => {
          cfg.routes = parseRoutes(v);
          this.commit();
        },
        '192.168.2.0 255.255.255.0 10.0.0.2',
      ),
      h('h3', {}, 'NAT'),
      checkField('NAT (PAT) aktivieren: innere Adressen werden beim Weg ins Internet durch die WAN-Adresse ersetzt', !!cfg.nat, (v) => {
        cfg.nat = v;
        this.commit();
      }),
      this.poolFields(
        cfg.dhcpPool,
        'Der Router vergibt Adressen an der Schnittstelle, in deren Netz die Start-Adresse liegt.',
      ),
      this.relayFields(cfg),
      this.firewallFields(cfg),
    ];
  }

  /** Firewall: Regeltabelle (von oben nach unten), Standardaktion, stateful */
  private firewallFields(cfg: DeviceConfig): HTMLElement {
    const fw = (cfg.firewall ??= defaultFirewall());
    const redraw = () => {
      this.commit();
      this.renderTab();
    };
    const ifaces: [string, string][] = [['any', 'alle'], ...cfg.ports.map((p): [string, string] => [p.name, p.name])];
    const rows = fw.rules.map((r, i) => {
      const port = inlineInput(r.port, (v) => ((r.port = v.trim()), this.commit()), isValidPortSpec, 'alle');
      port.classList.add('narrow');
      port.disabled = r.proto === 'icmp';
      return h(
        'tr',
        {},
        h('td', { class: 'muted' }, String(i + 1)),
        h('td', {}, select([['allow', 'erlauben'], ['deny', 'sperren']], r.action, (v) => ((r.action = v as FirewallAction), redraw()))),
        h('td', {}, select([['any', 'alle'], ['icmp', 'ICMP'], ['tcp', 'TCP'], ['udp', 'UDP']], r.proto, (v) => ((r.proto = v as FirewallProto), redraw()))),
        h('td', {}, inlineInput(r.src, (v) => ((r.src = v.trim() || 'any'), this.commit()), isValidAddrSpec, 'any')),
        h('td', {}, inlineInput(r.dst, (v) => ((r.dst = v.trim() || 'any'), this.commit()), isValidAddrSpec, 'any')),
        h('td', {}, port),
        h('td', {}, select(ifaces, r.iface || 'any', (v) => ((r.iface = v), this.commit()))),
        h(
          'td',
          { class: 'nowrap' },
          h('button', { class: 'mini-btn', title: 'nach oben', disabled: i === 0, onClick: () => (fw.rules.splice(i - 1, 0, ...fw.rules.splice(i, 1)), redraw()) }, '↑'),
          h('button', { class: 'mini-btn', title: 'nach unten', disabled: i === fw.rules.length - 1, onClick: () => (fw.rules.splice(i + 1, 0, ...fw.rules.splice(i, 1)), redraw()) }, '↓'),
          h('button', { class: 'mini-btn', title: 'Regel löschen', onClick: () => (fw.rules.splice(i, 1), redraw()) }, '✕'),
        ),
      );
    });
    return h(
      'fieldset',
      {},
      h('legend', {}, 'Firewall (IPv4)'),
      checkField('aktiv', fw.enabled, (v) => {
        fw.enabled = v;
        redraw();
      }),
      fw.enabled
        ? h(
            'div',
            {},
            h('p', { class: 'muted' }, 'Geprüft wird jedes Paket, das am Router ankommt. Die Regeln gelten von oben nach unten – die erste passende entscheidet. Adressen: any, eine IP oder ein Netz wie 192.168.1.0/24. Port = Zielport.'),
            h(
              'table',
              { class: 'tbl form fw-rules' },
              h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Aktion'), h('th', {}, 'Protokoll'), h('th', {}, 'Quelle'), h('th', {}, 'Ziel'), h('th', {}, 'Port'), h('th', {}, 'Eingang'), h('th', {}, ''))),
              h('tbody', {}, ...rows),
            ),
            h('div', { class: 'task-actions' }, h('button', { onClick: () => (fw.rules.push(newFirewallRule()), redraw()) }, '+ Regel')),
            h(
              'div',
              { class: 'grid2' },
              h(
                'label',
                { class: 'field' },
                h('span', {}, 'Wenn keine Regel passt'),
                select([['allow', 'erlauben'], ['deny', 'sperren']], fw.defaultAction, (v) => ((fw.defaultAction = v as FirewallAction), this.commit())),
              ),
            ),
            checkField('Antworten auf erlaubte Verbindungen immer durchlassen (stateful)', fw.stateful, (v) => {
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
    const rows = cfg.ports.map((p, i) => {
      const trunk = p.mode === 'trunk';
      const vlanIn = inlineInput(String(p.vlan ?? 1), (v) => ((p.vlan = Math.max(1, Math.min(4094, parseInt(v, 10) || 1))), this.commit()), (v) => isValidVlan(Number(v)));
      const allowedIn = inlineInput(p.allowed ?? '', (v) => ((p.allowed = v), this.commit()), (v) => !!parseVlanList(v) || /^(all|alle)?$/i.test(v.trim()), 'alle');
      const nativeIn = inlineInput(String(p.native ?? 1), (v) => ((p.native = Math.max(1, Math.min(4094, parseInt(v, 10) || 1))), this.commit()), (v) => isValidVlan(Number(v)));
      vlanIn.classList.add('narrow');
      nativeIn.classList.add('narrow');
      const mode = select(
        [
          ['access', 'Access'],
          ['trunk', 'Trunk'],
        ],
        trunk ? 'trunk' : 'access',
        (v) => {
          p.mode = v === 'trunk' ? 'trunk' : 'access';
          this.commit();
          this.renderTab();
        },
      );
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
      h(
        'p',
        { class: 'muted' },
        'Access-Port: gehört zu genau einem VLAN, Frames sind ungetaggt (für Endgeräte). Trunk: transportiert mehrere VLANs mit 802.1Q-Tag ' +
          '(zwischen Switches oder zum Router mit Subinterfaces). Frames im Native VLAN laufen ungetaggt. Frames werden nur innerhalb desselben VLANs weitergeleitet.',
      ),
      h(
        'table',
        { class: 'tbl form vlan-table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Port'), h('th', {}, 'Modus'), h('th', {}, 'VLAN'), h('th', {}, 'Erlaubte VLANs'), h('th', {}, 'Native'))),
        h('tbody', {}, ...rows),
      ),
    );
  }

  /** Router: Subinterfaces für Router-on-a-Stick (z. B. Gi0/0.10 für VLAN 10) */
  private subinterfaceFields(cfg: DeviceConfig): HTMLElement {
    const physical = cfg.ports.map((p, i) => ({ p, i })).filter(({ p, i }) => p.parent === undefined && i !== 2);
    const subs = cfg.ports.map((p, i) => ({ p, i })).filter(({ p }) => p.parent !== undefined);
    const rename = (p: PortConfig) => {
      p.name = `${cfg.ports[p.parent ?? 0]?.name}.${p.vlan}`;
    };
    const rows = subs.map(({ p, i }) =>
      h(
        'tr',
        {},
        h(
          'td',
          {},
          select(
            physical.map(({ p: pp, i: pi }): [string, string] => [String(pi), pp.name]),
            String(p.parent),
            (v) => {
              p.parent = Number(v);
              p.mac = cfg.ports[p.parent].mac;
              rename(p);
              this.commit();
              this.renderTab();
            },
          ),
        ),
        h(
          'td',
          {},
          inlineInput(String(p.vlan ?? ''), (v) => {
            p.vlan = Math.max(1, Math.min(4094, parseInt(v, 10) || 1));
            rename(p);
            this.commit();
            this.renderTab();
          }, (v) => isValidVlan(Number(v))),
        ),
        h('td', {}, h('b', {}, p.name)),
        h('td', {}, inlineInput(p.ip, (v) => ((p.ip = v), this.commit()), isValidIp, 'IP-Adresse')),
        h('td', {}, inlineInput(p.mask, (v) => ((p.mask = v), this.commit()), isValidMask, '255.255.255.0')),
        h(
          'td',
          {},
          h(
            'button',
            {
              class: 'icon-btn',
              title: 'Subinterface löschen',
              onClick: () => {
                cfg.ports.splice(i, 1);
                this.commit();
                this.renderTab();
              },
            },
            '🗑',
          ),
        ),
      ),
    );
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
      h('legend', {}, 'Subinterfaces (Router-on-a-Stick)'),
      h(
        'p',
        { class: 'muted' },
        'Für Routing zwischen VLANs über ein einziges Kabel: Pro VLAN ein Subinterface mit eigener IP (Gateway für dieses VLAN). ' +
          'Der Switch-Port zum Router muss ein Trunk sein. Der Router sendet und empfängt dann Frames mit 802.1Q-Tag.',
      ),
      subs.length
        ? h(
            'table',
            { class: 'tbl form' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Port'), h('th', {}, 'VLAN'), h('th', {}, 'Name'), h('th', {}, 'IP-Adresse'), h('th', {}, 'Maske'), h('th', {}, ''))),
            h('tbody', {}, ...rows),
          )
        : null,
      h('div', { class: 'task-actions' }, h('button', { onClick: add }, '+ Subinterface')),
    );
  }

  /** DHCP-Relay (ip helper-address) pro Schnittstelle – standardmäßig aus. */
  private relayFields(cfg: DeviceConfig): HTMLElement {
    const rows = cfg.ports.map((p) => {
      const ip = inlineInput(p.helper ?? '', (v) => ((p.helper = v), this.commit()), isValidIp, 'IP des DHCP-Servers');
      ip.disabled = !p.relay;
      const on = h('input', { type: 'checkbox', checked: !!p.relay });
      on.addEventListener('change', () => {
        p.relay = on.checked;
        ip.disabled = !on.checked;
        this.commit();
      });
      return h('tr', {}, h('td', {}, h('b', {}, p.name)), h('td', {}, h('label', { class: 'check' }, on, ' aktiv')), h('td', {}, ip));
    });
    return h(
      'fieldset',
      {},
      h('legend', {}, 'DHCP-Relay (ip helper-address)'),
      h(
        'p',
        { class: 'muted' },
        'DHCP-Anfragen sind Broadcasts und werden vom Router nicht in andere Netze weitergeleitet. Steht der DHCP-Server in einem anderen Netz, ' +
          'muss an der Schnittstelle zum Client-Netz das Relay eingeschaltet werden. Der Router schickt die Anfrage dann als Unicast an den Server ' +
          'und trägt seine eigene Adresse als GIADDR ein – daran erkennt der Server, aus welchem Netz er eine Adresse vergeben muss.',
      ),
      h('table', { class: 'tbl form' }, h('thead', {}, h('tr', {}, h('th', {}, 'Schnittstelle'), h('th', {}, 'Relay'), h('th', {}, 'DHCP-Server'))), h('tbody', {}, ...rows)),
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
      h('p', { class: 'muted' }, 'Die Internet-Wolke spielt den Provider: Sie ist das Gateway für den WAN-Port des Routers und stellt öffentliche Server bereit. Private Adressen (z. B. 192.168.x.x) werden nicht geroutet – dafür braucht der Router NAT.'),
      h(
        'div',
        { class: 'grid2' },
        textField('IP-Adresse (Provider-Gateway)', p.ip, (v) => ((p.ip = v), this.commit()), { validate: isValidIp }),
        textField('Subnetzmaske', p.mask, (v) => ((p.mask = v), this.commit()), { validate: isValidMask }),
      ),
      h('p', { class: 'muted' }, `Öffentlicher DNS-Server: ${PUBLIC_DNS} (und ${p.ip || 'Gateway-IP'}). Jede Adresse unten beantwortet Ping und liefert eine Webseite.`),
      textArea(
        'Öffentliche Server – eine pro Zeile: Name IP-Adresse',
        services.dns.records.map((r) => `${r.name} ${r.ip}`).join('\n'),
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
        opts.legend ?? 'DHCP-Server',
        opts.onRemove ? h('button', { class: 'mini-btn', title: 'Bereich entfernen', onClick: opts.onRemove, style: 'margin-left:8px' }, '✕ entfernen') : null,
      ),
      checkField('aktiv', pool.enabled, (v) => {
        pool.enabled = v;
        this.commit();
      }),
      opts.named
        ? textField('Name des Bereichs', pool.name ?? '', (v) => ((pool.name = v), this.commit()), { placeholder: 'z. B. Verwaltung, Klassenzimmer' })
        : null,
      h(
        'div',
        { class: 'grid2' },
        textField('Start-Adresse', pool.start, (v) => ((pool.start = v), this.commit()), { validate: isValidIp, placeholder: '192.168.1.100' }),
        textField('Anzahl Adressen', String(pool.count), (v) => {
          pool.count = Math.max(1, Math.min(1000, parseInt(v, 10) || 1));
          this.commit();
        }, { validate: (v) => /^\d+$/.test(v) }),
        textField('Subnetzmaske', pool.mask, (v) => ((pool.mask = v), this.commit()), { validate: isValidMask }),
        textField('Standard-Gateway', pool.gateway, (v) => ((pool.gateway = v), this.commit()), { validate: isValidIp }),
        textField('DNS-Server', pool.dns, (v) => ((pool.dns = v), this.commit()), { validate: isValidIp }),
      ),
      h('p', { class: 'muted' }, note),
    );
  }

  // ---------- Dienste (Server) ----------

  private servicesTab(cfg: DeviceConfig): (HTMLElement | null)[] {
    const s = cfg.services;
    if (!s) return [h('p', {}, 'Keine Dienste verfügbar.')];
    s.dhcpExtra ??= [];
    const extra = s.dhcpExtra;
    const addPool = () => {
      extra.push({ name: `Bereich ${extra.length + 2}`, enabled: true, start: '', count: 50, mask: '255.255.255.0', gateway: '', dns: this.cfg?.ports[0]?.ip ?? '' });
      this.commit();
      this.renderTab();
    };
    return [
      h(
        'p',
        { class: 'muted' },
        'Ein DHCP-Server kann mehrere Bereiche (Pools) haben – je einen pro Netz. Er wählt den Bereich, dessen Start-Adresse im Netz des Clients liegt: ' +
          'ohne Relay das eigene Netz, bei Anfragen über ein DHCP-Relay das Netz der Relay-Adresse (GIADDR). Achtung: Nicht im selben Netz wie der DHCP-Server des Routers betreiben.',
      ),
      this.poolFields(s.dhcp, 'Bereich 1 – meist das Netz, in dem der Server selbst steht.', { legend: 'DHCP-Bereich 1', named: true }),
      ...extra.map((p, i) =>
        this.poolFields(p, 'Für ein anderes Netz: Gateway = Router-Adresse in diesem Netz; am Router dort das DHCP-Relay auf diesen Server einschalten.', {
          legend: `DHCP-Bereich ${i + 2}`,
          named: true,
          onRemove: () => {
            extra.splice(i, 1);
            this.commit();
            this.renderTab();
          },
        }),
      ),
      h('div', { class: 'task-actions' }, h('button', { onClick: addPool }, '+ Weiterer DHCP-Bereich')),
      this.app.topo.ipv6 ? this.pool6Fields((s.dhcp6 ??= defaultPool6()), 'Clients fragen per DHCPv6, wenn das Router Advertisement das M-Flag (Adresse) oder O-Flag (nur DNS) setzt.') : null,
      h(
        'fieldset',
        {},
        h('legend', {}, 'DNS-Server'),
        checkField('aktiv', s.dns.enabled, (v) => {
          s.dns.enabled = v;
          this.commit();
        }),
        textArea(
          this.app.topo.ipv6
            ? 'Einträge – eine pro Zeile: Name Adresse (IPv4 = A-Record, IPv6 = AAAA-Record)'
            : 'Einträge (A-Records) – eine pro Zeile: Name IP-Adresse',
          s.dns.records.map((r) => `${r.name} ${r.ip}`).join('\n'),
          4,
          (v) => {
            s.dns.records = parseRecords(v);
            this.commit();
          },
          'www.schule.lan 192.168.1.10',
        ),
        h('p', { class: 'muted' }, 'Unbekannte Namen leitet der Server an den DNS-Server weiter, der in seiner eigenen IP-Konfiguration eingetragen ist (z. B. 8.8.8.8).'),
      ),
      h(
        'fieldset',
        {},
        h('legend', {}, 'Webserver (HTTP, Port 80)'),
        checkField('aktiv', s.http.enabled, (v) => {
          s.http.enabled = v;
          this.commit();
        }),
        textArea('Inhalt der Startseite (HTML)', s.http.page, 8, (v) => {
          s.http.page = v;
          this.commit();
        }),
      ),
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
    this.termLine = h('div', { class: 'term-line' }, h('span', { class: 'term-prompt' }, 'C:\\>'), input);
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
    const url = h('input', { type: 'text', class: 'url', value: st.url, placeholder: 'z. B. www.example.com', spellcheck: 'false' });
    const go = () => this.app.browse(cfg.id, url.value);
    url.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') go();
    });
    this.browserView = h('div', { class: 'browser-view' });
    this.browserKey = '';
    return [h('div', { class: 'url-bar' }, h('span', { class: 'muted' }, 'http://'), url, h('button', { onClick: go }, 'Öffnen')), this.browserView];
  }

  private updateBrowser(): void {
    if (!this.browserView || !this.id) return;
    const st = this.app.browser(this.id);
    const key = `${st.loading}|${st.error ?? ''}|${st.status ?? ''}|${st.html ?? ''}`;
    if (key === this.browserKey) return;
    this.browserKey = key;
    if (st.loading) {
      this.browserView.replaceChildren(h('p', { class: 'muted' }, 'Seite wird geladen … (DNS → TCP-Verbindung → HTTP-Anfrage)'));
    } else if (st.error) {
      this.browserView.replaceChildren(h('div', { class: 'error' }, st.error));
    } else if (st.html !== undefined) {
      const frame = h('iframe', { sandbox: '', title: 'Webseite' });
      frame.srcdoc = st.html;
      this.browserView.replaceChildren(h('div', { class: 'muted' }, `HTTP ${st.status ?? ''} von ${st.ip ?? ''}`), frame);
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

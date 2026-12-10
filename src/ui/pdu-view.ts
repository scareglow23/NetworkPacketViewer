// PDU-Informationen (ähnlich Packet Tracer): Header als Felddiagramme, OSI-Ablauf (Kapselung/Entkapselung), Änderung am Hop.
import type { App } from './app';
import { h } from './dom';
import type { Endpoint } from '../sim/engine';
import type { Frame, IpPacket, TcpSegment, UdpDatagram } from '../net/packets';
import { isNdp, shortBridge, summarize } from '../net/packets';
import type { LogEntry } from '../sim/engine';
import { encapsulation, hopChanges, inbound, LAYER_NAMES, previousHop, segmentsAfter, type SenderRole } from './osi';
import { L3Device } from '../sim/l3';
import { DEVICE_LABELS } from '../model/topology';

interface Cell {
  label: string;
  value: string;
  bits: number;
}

interface Header {
  title: string;
  /** Breite einer Zeile in Bit (32 bei IP-Headern) */
  width: number;
  rows: Cell[][];
  content?: string;
}

const c = (label: string, value: string | number, bits: number): Cell => ({ label, value: String(value), bits });
const hex = (n: number, digits: number) => '0x' + n.toString(16).toUpperCase().padStart(digits, '0');

// ---------- Längen (vereinfacht, aber plausibel) ----------

function appText(f: Frame): string {
  const p = f.payload;
  if ((p.kind !== 'IPv4' && p.kind !== 'IPv6') || p.payload.kind !== 'TCP' || !p.payload.http) return '';
  const m = p.payload.http;
  if (m.method) return `${m.method} ${m.path ?? '/'} HTTP/1.1\r\nHost: ${m.host ?? ''}\r\nUser-Agent: PacketViewer\r\n\r\n`;
  const body = m.body ?? '';
  return `HTTP/1.1 ${m.status ?? 200} ${m.status === 404 ? 'Not Found' : 'OK'}\r\nContent-Type: text/html\r\nContent-Length: ${body.length}\r\n\r\n${body}`;
}

function l4Length(p: IpPacket, f: Frame): number {
  const l4 = p.payload;
  if (l4.kind === 'ICMP') return 8 + 32;
  if (l4.kind === 'ICMPv6') return l4.type === 'echo-request' || l4.type === 'echo-reply' ? 8 + 32 : l4.type === 'ra' ? 16 + 32 + 8 : 24 + 8;
  if (l4.kind === 'TCP') return 20 + appText(f).length;
  const m = l4.payload;
  if (m.kind === 'DHCP') return 8 + 300;
  if (m.kind === 'DHCPv6') return 8 + 4 + 18 + (m.address ? 28 : 0) + (m.dns ? 20 : 0);
  return 8 + 12 + m.name.length + 6 + (m.response && m.answer ? 16 : 0);
}

// ---------- Header-Diagramme ----------

function ethernetHeader(f: Frame): Header {
  return {
    title: 'Ethernet II',
    width: 0,
    rows: [
      [
        c('Präambel', '101010…1011', 64),
        c('Ziel-MAC', f.dst, 48),
        c('Quell-MAC', f.src, 48),
        ...(f.vlan !== undefined ? [c('802.1Q-Tag', `0x8100 · VLAN ${f.vlan}`, 32)] : []),
        c('Typ', f.payload.kind === 'ARP' ? '0x0806' : f.payload.kind === 'IPv6' ? '0x86DD' : '0x0800', 16),
        c('Daten', 'variabel', 56),
        c('FCS', '0x00000000', 32),
      ],
    ],
  };
}

function headers(f: Frame): Header[] {
  const out: Header[] = [ethernetHeader(f)];
  const p = f.payload;
  if (p.kind === 'ARP') {
    out.push({
      title: 'ARP',
      width: 32,
      rows: [
        [c('Hardware-Typ', '0x0001', 16), c('Protokoll-Typ', '0x0800', 16)],
        [c('HLEN', 6, 8), c('PLEN', 4, 8), c('Opcode', p.op === 'request' ? '0x0001 (Anfrage)' : '0x0002 (Antwort)', 16)],
        [c('Quell-MAC', p.senderMac, 32)],
        [c('Quell-IP', p.senderIp, 32)],
        [c('Ziel-MAC', p.targetMac, 32)],
        [c('Ziel-IP', p.targetIp, 32)],
      ],
    });
    return out;
  }
  if (p.kind === 'BPDU') {
    out.push({
      title: 'STP – Configuration BPDU (IEEE 802.1D)',
      width: 32,
      rows: [
        [c('Protokoll-ID', '0x0000', 16), c('Version', 0, 8), c('BPDU-Typ', '0x00 (Config)', 8)],
        [c('Flags', '0x00', 8), c('Root-ID (Priorität/MAC)', shortBridge(p.root), 24)],
        [c('Root-Pfadkosten', p.cost, 32)],
        [c('Bridge-ID (Absender)', shortBridge(p.bridge), 32)],
        [c('Port-ID', `${p.portName} (#${p.port + 1})`, 16), c('Message Age', 0, 16)],
        [c('Max Age', '20 s', 16), c('Hello Time', '2 s', 16)],
        [c('Forward Delay', '15 s', 16), c('', '', 16)],
      ],
      content:
        'Mit BPDUs wählen die Switches eine Root-Bridge (kleinste Bridge-ID) und bestimmen pro Port die Rolle: ' +
        'Root-Port (bester Weg zur Root), Designated-Port (bester Port im Segment) oder Alternate (blockiert, verhindert Schleifen).',
    });
    return out;
  }
  const l4 = p.payload;
  const protoNum =
    l4.kind === 'ICMP' ? '0x01 (ICMP)' : l4.kind === 'ICMPv6' ? '58 (ICMPv6)' : l4.kind === 'TCP' ? '6 (TCP)' : '17 (UDP)';
  if (p.kind === 'IPv6') {
    out.push({
      title: 'IPv6',
      width: 32,
      rows: [
        [c('Ver', 6, 4), c('Traffic Class', '0x00', 8), c('Flow Label', '0x00000', 20)],
        [c('Payload Length', l4Length(p, f), 16), c('Next Header', protoNum, 8), c('Hop Limit', p.hopLimit, 8)],
        [c('Quelladresse (128 Bit)', p.src, 32)],
        [c('Zieladresse (128 Bit)', p.dst, 32)],
      ],
    });
  } else {
    out.push({
      title: 'IPv4',
      width: 32,
      rows: [
        [c('Ver', 4, 4), c('IHL', 5, 4), c('DSCP', '0x00', 8), c('Gesamtlänge', 20 + l4Length(p, f), 16)],
        [c('Identifikation', '0x0000', 16), c('Flags', '0b010', 3), c('Fragment-Offset', 0, 13)],
        [c('TTL', p.ttl, 8), c('Protokoll', protoNum, 8), c('Prüfsumme', '0x0000', 16)],
        [c('Quell-IP', p.src, 32)],
        [c('Ziel-IP', p.dst, 32)],
        [c('Optionen', '–', 24), c('Padding', 0, 8)],
      ],
    });
  }
  if (l4.kind === 'ICMPv6') {
    const icmpType: Record<string, number> = { 'echo-request': 128, 'echo-reply': 129, rs: 133, ra: 134, ns: 135, na: 136, 'time-exceeded': 3, unreachable: 1 };
    const rows: Cell[][] = [[c('Typ', `${icmpType[l4.type]} (${summarize({ ...f, vlan: undefined }).split(':')[0]})`, 8), c('Code', 0, 8), c('Prüfsumme', '0x0000', 16)]];
    if (l4.id !== undefined) rows.push([c('Identifier', l4.id, 16), c('Sequenznummer', l4.seq ?? 0, 16)]);
    if (l4.type === 'ra') rows.push([c('Hop Limit', 64, 8), c('Flags', `M=${l4.managed ? 1 : 0} O=${l4.other ? 1 : 0}`, 8), c('Router Lifetime', '1800 s', 16)]);
    if (l4.target) rows.push([c('Target Address', l4.target, 32)]);
    if (l4.prefix) rows.push([c('Option: Prefix Information', `${l4.prefix}/${l4.prefixLen} (autonom → SLAAC)`, 32)]);
    if (l4.mac) rows.push([c(l4.type === 'na' ? 'Option: Target Link-Layer Address' : 'Option: Source Link-Layer Address', l4.mac, 32)]);
    out.push({
      title: isNdp(l4) ? 'ICMPv6 – Neighbor Discovery (NDP)' : 'ICMPv6',
      width: 32,
      rows,
      content: l4.original
        ? `Fehlermeldung zu einem Paket an ${l4.original.dst}`
        : l4.type === 'ra'
          ? `M-Flag ${l4.managed ? 'gesetzt: Adresse per DHCPv6 holen' : 'nicht gesetzt: Adresse per SLAAC bilden'} · O-Flag ${l4.other ? 'gesetzt: DNS per DHCPv6 holen' : 'nicht gesetzt'}`
          : l4.type.startsWith('echo')
            ? '32 Byte Testdaten'
            : undefined,
    });
  } else if (l4.kind === 'ICMP') {
    const type = { 'echo-request': 8, 'echo-reply': 0, 'time-exceeded': 11, unreachable: 3 }[l4.type];
    out.push({
      title: 'ICMP',
      width: 32,
      rows: [
        [c('Typ', `${type}`, 8), c('Code', 0, 8), c('Prüfsumme', '0x0000', 16)],
        [c('Identifier', l4.id, 16), c('Sequenznummer', l4.seq, 16)],
      ],
      content: l4.original
        ? `Fehlermeldung zu einem Paket an ${l4.original.dst} (ID ${l4.original.id}, Sequenz ${l4.original.seq})`
        : '32 Byte Testdaten: abcdefghijklmnopqrstuvwabcdefghi',
    });
  } else if (l4.kind === 'UDP') {
    out.push(udpHeader(l4, p, f));
    const m = l4.payload;
    if (m.kind === 'DHCP') {
      const server = m.op === 'OFFER' || m.op === 'ACK';
      out.push({
        title: 'DHCP',
        width: 32,
        rows: [
          [c('OP', server ? '2 (Antwort)' : '1 (Anfrage)', 8), c('HTYPE', 1, 8), c('HLEN', 6, 8), c('HOPS', m.hops ?? 0, 8)],
          [c('Transaktions-ID (XID)', hex(m.xid, 8), 32)],
          [c('SECS', 0, 16), c('FLAGS', '0x8000 (Broadcast)', 16)],
          [c('CIADDR (Client-IP)', '0.0.0.0', 32)],
          [c('YIADDR (Deine IP)', m.yourIp ?? '0.0.0.0', 32)],
          [c('SIADDR (Server-IP)', m.serverIp ?? '0.0.0.0', 32)],
          [c('GIADDR (Relay)', m.relayIp ?? '0.0.0.0', 32)],
          [c('CHADDR (Client-MAC)', m.clientMac, 32)],
        ],
        content: [
          'Optionen:',
          `  53 Nachrichtentyp: ${m.op}`,
          m.serverIp ? `  54 DHCP-Server: ${m.serverIp}` : '',
          m.mask ? `   1 Subnetzmaske: ${m.mask}` : '',
          m.gateway ? `   3 Router (Gateway): ${m.gateway}` : '',
          m.dns ? `   6 DNS-Server: ${m.dns}` : '',
          server ? '  51 Lease-Dauer: 86400 s' : '',
        ]
          .filter(Boolean)
          .join('\n'),
      });
    } else if (m.kind === 'DHCPv6') {
      const types: Record<string, number> = { SOLICIT: 1, ADVERTISE: 2, REQUEST: 3, REPLY: 7, 'INFORMATION-REQUEST': 11 };
      out.push({
        title: 'DHCPv6',
        width: 32,
        rows: [[c('Msg-Type', `${types[m.op]} (${m.op})`, 8), c('Transaction-ID', hex(m.xid & 0xffffff, 6), 24)]],
        content: [
          'Optionen:',
          `   1 Client Identifier (DUID-LL): ${m.clientMac}`,
          m.serverId ? `   2 Server Identifier: ${m.serverId}` : '',
          m.address ? `   3 IA_NA – Adresse: ${m.address}/${m.prefixLen ?? 64}` : m.op === 'SOLICIT' || m.op === 'REQUEST' ? '   3 IA_NA – Adresse wird angefragt' : '',
          m.dns ? `  23 DNS Recursive Name Server: ${m.dns}` : '',
          m.op === 'INFORMATION-REQUEST' ? '   6 Option Request: DNS-Server (stateless DHCPv6)' : '',
        ]
          .filter(Boolean)
          .join('\n'),
      });
    } else {
      const t = m.qtype ?? 'A';
      out.push({
        title: 'DNS',
        width: 32,
        rows: [
          [c('ID', hex(m.id, 4), 16), c('Flags', m.response ? '0x8180 (Antwort)' : '0x0100 (Anfrage)', 16)],
          [c('Fragen', 1, 16), c('Antworten', m.response && m.answer ? 1 : 0, 16)],
          [c('Autorität', 0, 16), c('Zusätzlich', 0, 16)],
        ],
        content: [
          `Frage:   ${m.name}  Typ ${t}  Klasse IN`,
          m.response ? (m.answer ? `Antwort: ${m.name}  ${t}  ${m.answer}  (TTL 86400)` : 'Antwort: – (kein Eintrag dieses Typs, NXDOMAIN)') : '',
        ]
          .filter(Boolean)
          .join('\n'),
      });
    }
  } else {
    out.push(tcpHeader(l4));
    const text = appText(f);
    if (text) out.push({ title: 'HTTP', width: 0, rows: [], content: text.replace(/\r\n/g, '\n') });
  }
  return out;
}

function udpHeader(u: UdpDatagram, p: IpPacket, f: Frame): Header {
  return {
    title: 'UDP',
    width: 32,
    rows: [
      [c('Quellport', u.srcPort, 16), c('Zielport', u.dstPort, 16)],
      [c('Länge', l4Length(p, f), 16), c('Prüfsumme', '0x0000', 16)],
    ],
  };
}

function tcpHeader(t: TcpSegment): Header {
  return {
    title: 'TCP',
    width: 32,
    rows: [
      [c('Quellport', t.srcPort, 16), c('Zielport', t.dstPort, 16)],
      [c('Sequenznummer', t.seq, 32)],
      [c('Bestätigungsnummer', t.ack, 32)],
      [c('Offset', 5, 4), c('Res.', 0, 6), c('Flags', t.flags.join(' '), 6), c('Fenster', 65535, 16)],
      [c('Prüfsumme', '0x0000', 16), c('Urgent-Pointer', 0, 16)],
    ],
  };
}

// ---------- OSI-Sicht ----------

// ---------- Fenster ----------

export interface PduInfo {
  frame: Frame;
  title: string;
  link?: { from: Endpoint; to: Endpoint };
  /** Zeitpunkt, zu dem der Frame losgeschickt wurde (für den Vergleich mit dem vorigen Hop) */
  sentAt?: number;
  /** unterwegs (Kapselung beim Absender) oder angekommen (Entkapselung beim Empfänger) */
  phase?: 'sending' | 'arrived';
  /** Absender, falls kein Link bekannt ist (z. B. Paket wartet auf ARP) */
  sender?: string;
}

type PduTab = 'headers' | 'osi' | 'hop';

/** Markierung der Teile, um die es im aktuellen Schritt geht */
type SegMark = 'new' | 'strip' | 'inspect' | 'use' | '';
const MARK_TEXT: Record<Exclude<SegMark, '' | 'new'>, string> = {
  strip: '↑ wird entfernt',
  inspect: 'wird geprüft',
  use: 'wird verarbeitet',
};

/** Pause zwischen zwei Schritten der Ablauf-Animation */
const STEP_MS = 1300;

/** Schwebendes, verschiebbares Popup (nicht modal) – die Simulation bleibt bedienbar. */
export class PduWindow {
  private readonly pop: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly tabsEl: HTMLElement;
  private readonly body: HTMLElement;
  private info: PduInfo | null = null;
  private tab: PduTab = 'osi';
  /** OSI-Ablauf: Anzahl der aufgedeckten Schritte */
  private shown = 0;
  private timer = 0;
  private dragOffset: { x: number; y: number } | null = null;

  constructor(
    private readonly app: App,
    root: HTMLElement,
  ) {
    this.titleEl = h('div', { class: 'pop-title' });
    this.tabsEl = h('nav', { class: 'tabs' });
    this.body = h('div', { class: 'pop-body' });
    const head = h(
      'div',
      { class: 'pop-head', title: 'Zum Verschieben ziehen' },
      this.titleEl,
      h('button', { class: 'icon-btn', title: 'Schließen (Esc)', onClick: () => this.close() }, '✕'),
    );
    this.pop = h('div', { class: 'pdu-pop', role: 'dialog', hidden: true }, head, this.tabsEl, this.body);
    root.append(this.pop);

    // Verschieben an der Titelleiste
    head.addEventListener('pointerdown', (e) => {
      if ((e.target as Element).closest('button')) return;
      const r = this.pop.getBoundingClientRect();
      this.dragOffset = { x: e.clientX - r.left, y: e.clientY - r.top };
      head.setPointerCapture(e.pointerId);
    });
    head.addEventListener('pointermove', (e) => {
      if (!this.dragOffset) return;
      this.place(e.clientX - this.dragOffset.x, e.clientY - this.dragOffset.y);
    });
    const stop = () => {
      this.dragOffset = null;
    };
    head.addEventListener('pointerup', stop);
    head.addEventListener('pointercancel', stop);
  }

  isOpen(): boolean {
    return this.info !== null;
  }

  /** Öffnet das Popup; mit `at` neben dieser Bildschirmposition (z. B. dem angeklickten Paket). */
  open(info: PduInfo, at?: { x: number; y: number }): void {
    const wasOpen = this.isOpen();
    const fresh = this.info?.frame !== info.frame || this.info?.phase !== info.phase;
    this.info = info;
    this.pop.hidden = false;
    if (fresh) this.restart();
    else this.render();
    if (at) this.place(at.x + 18, at.y - 40);
    else if (!wasOpen) this.place(window.innerWidth / 2 - this.pop.offsetWidth / 2, 80);
  }

  /** Von der Simulation aufgerufen: Ist das angezeigte Paket gerade angekommen? → Entkapselung zeigen */
  delivered(due: { frame: Frame; from: Endpoint; to: Endpoint; sentAt: number }[]): void {
    const info = this.info;
    if (!info || info.phase === 'arrived') return;
    const d = due.find((x) => x.frame === info.frame);
    if (!d) return;
    this.open({
      frame: d.frame,
      title: `${this.deviceName(d.from.device)} → ${this.deviceName(d.to.device)} (angekommen)`,
      link: { from: d.from, to: d.to },
      sentAt: d.sentAt,
      phase: 'arrived',
    });
  }

  close(): void {
    this.stopTimer();
    this.info = null;
    this.pop.hidden = true;
  }

  /** Positioniert das Popup und hält es im sichtbaren Bereich. */
  private place(x: number, y: number): void {
    const w = this.pop.offsetWidth;
    const hgt = this.pop.offsetHeight;
    const nx = Math.max(4, Math.min(window.innerWidth - w - 4, x));
    const ny = Math.max(4, Math.min(window.innerHeight - Math.min(hgt, 120) - 4, y));
    this.pop.style.left = `${nx}px`;
    this.pop.style.top = `${ny}px`;
  }

  private deviceName(id: string): string {
    return this.app.topo.devices.find((d) => d.id === id)?.name ?? '?';
  }

  private prevHop(info: PduInfo): LogEntry | null {
    if (!info.link || info.sentAt === undefined) return null;
    return previousHop(this.app.engine.log, info.frame, info.link, info.sentAt);
  }

  // ---------- Ablauf-Animation ----------

  private stopTimer(): void {
    if (this.timer) window.clearInterval(this.timer);
    this.timer = 0;
  }

  /** Ablauf von vorne: leer beginnen und automatisch Schritt für Schritt aufbauen */
  private restart(): void {
    this.stopTimer();
    this.shown = 0;
    this.render();
    if (this.tab === 'osi') this.play();
  }

  private play(): void {
    this.stopTimer();
    if (this.shown >= this.totalSteps()) this.shown = 0;
    this.timer = window.setInterval(() => {
      if (!this.info || this.tab !== 'osi' || this.shown >= this.totalSteps()) {
        this.stopTimer();
        this.render();
        return;
      }
      this.shown++;
      if (this.shown >= this.totalSteps()) this.stopTimer();
      this.render();
    }, STEP_MS);
    this.render();
  }

  private totalSteps(): number {
    const info = this.info;
    if (!info) return 0;
    return info.phase === 'arrived' ? this.decapStages(info).stages.length : this.encapSteps(info).length;
  }

  // ---------- Darstellung ----------

  private render(): void {
    const info = this.info;
    if (!info) return;
    this.titleEl.textContent = `PDU – ${info.title}`;
    const prev = this.prevHop(info);
    const arrived = info.phase === 'arrived';
    const tabs: [PduTab, string][] = [
      ['osi', arrived ? 'OSI: Entkapselung' : 'OSI: Kapselung'],
      ['headers', 'Header & Inhalt'],
      ...(prev ? ([['hop', 'Änderung am Hop']] as [PduTab, string][]) : []),
    ];
    if (!tabs.some(([id]) => id === this.tab)) this.tab = 'osi';
    this.tabsEl.replaceChildren(
      ...tabs.map(([id, label]) =>
        h(
          'button',
          {
            class: id === this.tab ? 'active' : '',
            onClick: () => {
              if (this.tab === id) return;
              this.tab = id;
              if (id === 'osi') this.restart();
              else {
                this.stopTimer();
                this.render();
              }
            },
          },
          label,
        ),
      ),
    );
    const content =
      this.tab === 'headers' ? this.renderHeaders(info.frame) : this.tab === 'osi' ? (arrived ? this.renderDecap(info) : this.renderEncap(info, prev)) : this.renderHop(info, prev);
    this.body.replaceChildren(...content.filter((x): x is HTMLElement => x !== null));
  }

  private renderHeaders(f: Frame): HTMLElement[] {
    return [
      h('p', { class: 'muted' }, summarize(f)),
      ...headers(f).map((hd) =>
        h(
          'section',
          { class: 'pdu-header' },
          h('h3', {}, hd.title, hd.width ? h('span', { class: 'muted' }, `  ·  Zeilen à ${hd.width} Bit`) : null),
          hd.rows.length
            ? h(
                'div',
                { class: 'pdu-grid' },
                ...hd.rows.map((row) =>
                  h(
                    'div',
                    { class: 'pdu-row' },
                    ...row.map((cell) =>
                      h(
                        'div',
                        { class: 'pdu-cell', style: `flex: ${cell.bits} 1 0`, title: `${cell.label}: ${cell.bits} Bit` },
                        h('span', { class: 'pdu-label' }, cell.label),
                        h('span', { class: 'pdu-value' }, cell.value),
                      ),
                    ),
                  ),
                ),
              )
            : null,
          hd.content ? h('pre', { class: 'pdu-content' }, hd.content) : null,
        ),
      ),
      h('p', { class: 'muted' }, 'Prüfsummen und einige Längen sind in der Simulation vereinfacht.'),
    ];
  }

  /** Steuerung: Neu starten, Abspielen/Pause, Schritt, Alles */
  private controls(total: number): HTMLElement {
    const running = this.timer !== 0;
    return h(
      'div',
      { class: 'encap-controls' },
      h('button', { title: 'Von vorne abspielen', onClick: () => this.restart() }, '⏮ Neu'),
      h(
        'button',
        {
          onClick: () => {
            if (running) {
              this.stopTimer();
              this.render();
            } else this.play();
          },
        },
        running ? '⏸ Pause' : '▶ Abspielen',
      ),
      h(
        'button',
        {
          disabled: this.shown >= total,
          onClick: () => {
            this.stopTimer();
            this.shown++;
            this.render();
          },
        },
        '⏭ Schritt',
      ),
      h(
        'button',
        {
          disabled: this.shown >= total,
          onClick: () => {
            this.stopTimer();
            this.shown = total;
            this.render();
          },
        },
        'Alles',
      ),
      h('span', { class: 'muted encap-progress' }, `Schritt ${this.shown} von ${total}`),
    );
  }

  /** Gemeinsames Raster: eine Zeile je Schicht (oben 7, unten 1), Spalten = Teile auf dem Kabel */
  private staircase(
    steps: ReturnType<typeof encapsulation>,
    visible: (i: number) => boolean,
    mark: (i: number) => SegMark,
    rowClass: (i: number) => string = () => '',
  ): HTMLElement {
    const last = steps.length - 1;
    const order = segmentsAfter(steps, last);
    const grid = h('div', { class: 'encap-grid', style: `grid-template-columns: 150px repeat(${Math.max(1, order.length)}, auto)` });
    steps.forEach((st, i) => {
      const row = i + 1;
      const vis = visible(i);
      grid.append(
        h(
          'div',
          { class: `encap-label l${st.layer}${vis ? '' : ' pending'} ${rowClass(i)}`, style: `grid-row: ${row}; grid-column: 1` },
          h('b', {}, String(st.layer)),
          ` ${LAYER_NAMES[st.layer]}`,
          h('span', { class: 'encap-pdu' }, vis ? st.pdu : ''),
        ),
      );
      if (!vis) {
        grid.append(h('div', { class: 'encap-empty', style: `grid-row: ${row}; grid-column: 2 / span ${order.length}` }));
        return;
      }
      if (st.layer === 1) {
        grid.append(h('div', { class: 'encap-seg l1 bits', style: `grid-row: ${row}; grid-column: 2 / span ${order.length}` }, '10101010 … 10101011 | 0110 1001 0011 1100 0101 …'));
        return;
      }
      const m = mark(i);
      for (const sg of segmentsAfter(steps, i)) {
        const own = st.add.includes(sg) && !sg.kept;
        grid.append(
          h(
            'div',
            { class: `encap-seg l${sg.layer}${own && m ? ` ${m}` : ''}${sg.kept ? ' kept' : ''}`, style: `grid-row: ${row}; grid-column: ${order.indexOf(sg) + 2}`, title: sg.detail },
            h('span', { class: 'encap-seg-label' }, sg.label),
            h('span', { class: 'encap-seg-detail' }, sg.detail),
            own && m && m !== 'new' ? h('span', { class: 'encap-seg-action' }, MARK_TEXT[m]) : null,
          ),
        );
      }
    });
    return grid;
  }

  private senderRole(info: PduInfo, prev: LogEntry | null): SenderRole {
    const id = info.link?.from.device ?? info.sender;
    const cfg = this.app.topo.devices.find((d) => d.id === id);
    if (cfg?.type === 'switch') return 'switch';
    if (prev) return 'router';
    // Paket wartet am Router (ARP) oder Vorgänger nicht mehr im Protokoll: fremde Quell-IP = weitergeleitet
    const p = info.frame.payload;
    const dev = id ? this.app.engine.device(id) : undefined;
    if ((cfg?.type === 'router' || cfg?.type === 'internet') && dev instanceof L3Device && (p.kind === 'IPv4' || p.kind === 'IPv6')) {
      const own = p.kind === 'IPv4' ? dev.isLocalIp(p.src) : dev.isLocalIp6(p.src);
      if (!own) return 'router';
    }
    return 'origin';
  }

  private encapSteps(info: PduInfo): ReturnType<typeof encapsulation> {
    return encapsulation(info.frame, this.senderRole(info, this.prevHop(info)));
  }

  // ---------- Kapselung beim Absender (oben → unten) ----------

  private renderEncap(info: PduInfo, prev: LogEntry | null): (HTMLElement | null)[] {
    const role = this.senderRole(info, prev);
    const steps = encapsulation(info.frame, role);
    const total = steps.length;
    const shown = Math.min(this.shown, total);
    const who = this.deviceName(info.link?.from.device ?? info.sender ?? '');
    const intro =
      role === 'switch'
        ? `${who} ist ein Switch: Er gibt den Frame nur weiter.`
        : role === 'router'
          ? `${who} leitet das Paket weiter: Der Inhalt bleibt, ab Schicht 3 wird neu verpackt.`
          : `${who} erzeugt das Paket – Kapselung von oben nach unten.`;
    const current = shown > 0 ? steps[shown - 1] : null;
    return [
      h('p', {}, intro),
      this.controls(total),
      this.staircase(
        steps,
        (i) => i < shown,
        (i) => (i === shown - 1 ? 'new' : ''),
      ),
      current
        ? h('div', { class: `encap-note l${current.layer}` }, h('b', {}, `Schicht ${current.layer} – ${current.pdu}: `), current.note)
        : h('div', { class: 'encap-note l1' }, 'Noch ist nichts da. Gleich beginnt die oberste beteiligte Schicht …'),
      shown >= total ? h('div', { class: 'verdict up' }, 'Fertig verpackt – der Frame geht als Bits auf das Kabel.') : null,
    ];
  }

  // ---------- Entkapselung beim Empfänger (unten → oben) ----------

  private decapStages(info: PduInfo) {
    const steps = encapsulation(info.frame, 'origin');
    const link = info.link;
    const ins = link ? inbound(this.app.topo, this.app.engine, info.frame, link.to) : [];
    const final = ins[ins.length - 1];
    const stop = final?.layer ?? 1;
    // Stufen von unten nach oben: Index in steps, nur bis zur Schicht, auf der entschieden wird
    const stages = steps
      .map((s, i) => ({ layer: s.layer, i }))
      .filter((s) => s.layer <= stop)
      .sort((a, b) => a.layer - b.layer);
    // Texte je Stufe: Schichten ohne eigene Zeile wandern zur nächstniedrigeren Stufe
    const texts = new Map<number, typeof ins>();
    for (const st of ins) {
      const target = [...stages].reverse().find((s) => s.layer <= st.layer) ?? stages[0];
      if (!target) continue;
      texts.set(target.i, [...(texts.get(target.i) ?? []), st]);
    }
    return { steps, stages, texts, final, stop };
  }

  private renderDecap(info: PduInfo): (HTMLElement | null)[] {
    if (!info.link) return [h('p', {}, 'Der Empfänger ist nicht bekannt.')];
    const { steps, stages, texts, final, stop } = this.decapStages(info);
    const total = stages.length;
    const shown = Math.min(this.shown, total);
    const visibleIdx = new Set(stages.slice(0, shown).map((s) => s.i));
    const currentIdx = shown > 0 ? stages[shown - 1].i : -1;
    const done = shown >= total;
    const verdict = final?.verdict ?? 'deliver';
    const to = this.app.topo.devices.find((d) => d.id === info.link?.to.device);
    const curTexts = currentIdx >= 0 ? (texts.get(currentIdx) ?? []) : [];
    const badge =
      verdict === 'drop'
        ? `Verworfen auf Schicht ${stop}`
        : verdict === 'forward'
          ? `Weitergeleitet – ausgepackt bis Schicht ${stop}, darüber bleibt alles eingepackt`
          : `Angekommen und verarbeitet (Schicht ${stop})`;
    return [
      h('p', {}, `${to ? `${to.name} (${DEVICE_LABELS[to.type]})` : 'Der Empfänger'} packt aus – Entkapselung von unten nach oben.`),
      this.controls(total),
      this.staircase(
        steps,
        (i) => visibleIdx.has(i),
        (i) => (i !== currentIdx ? '' : steps[i].layer < stop ? 'strip' : verdict === 'deliver' ? 'use' : 'inspect'),
        (i) => (done && steps[i].layer > stop ? 'sealed' : ''),
      ),
      currentIdx >= 0
        ? h(
            'div',
            { class: `encap-note l${steps[currentIdx].layer}` },
            h('b', {}, `Schicht ${steps[currentIdx].layer} – ${LAYER_NAMES[steps[currentIdx].layer]}: `),
            ...curTexts.map((t) => h('div', {}, t.text)),
          )
        : h('div', { class: 'encap-note l1' }, 'Die Bits kommen gleich am Port an …'),
      done ? h('div', { class: `verdict ${verdict}` }, badge) : null,
    ];
  }

  // ---------- Vergleich mit dem vorigen Hop ----------

  private renderHop(info: PduInfo, prev: LogEntry | null): HTMLElement[] {
    if (!prev?.frame || !prev.link || !info.link) return [];
    const sender = this.app.topo.devices.find((d) => d.id === info.link?.from.device);
    const changes = hopChanges(prev.frame, info.frame, sender?.type ?? '');
    const any = changes.some((c) => c.changed);
    const before = `${this.deviceName(prev.link.from.device)} → ${this.deviceName(prev.link.to.device)}`;
    const now = `${this.deviceName(info.link.from.device)} → ${this.deviceName(info.link.to.device)}`;
    const summary =
      sender?.type === 'switch'
        ? any
          ? 'Der Switch gibt den Frame weiter – nur das VLAN-Tag ändert sich.'
          : 'Der Switch hat den Frame völlig unverändert weitergegeben.'
        : 'Merke: Die MAC-Adressen gelten nur für eine Teilstrecke und werden an jedem Router neu gesetzt. Die IP-Adressen bleiben von Ende zu Ende gleich – außer bei NAT.';
    return [
      h('p', {}, `Vergleich: Was hat ${sender?.name ?? 'das Zwischengerät'} am Paket geändert?`),
      h(
        'table',
        { class: 'tbl hop-diff' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Feld'), h('th', {}, `vorher (${before})`), h('th', {}, `jetzt (${now})`))),
        h(
          'tbody',
          {},
          ...changes.flatMap((c) => [
            h(
              'tr',
              { class: c.changed ? 'changed' : '' },
              h('td', {}, h('span', { class: `layer-badge l${c.layer}` }, String(c.layer)), ` ${c.field}`),
              h('td', { class: 'mono' }, c.before),
              h('td', { class: 'mono' }, c.after),
            ),
            ...(c.why ? [h('tr', { class: 'why' }, h('td', { colspan: '3' }, `↳ ${c.why}`))] : []),
          ]),
        ),
      ),
      h('p', { class: 'muted' }, summary),
    ];
  }
}

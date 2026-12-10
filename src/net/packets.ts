// Vereinfachte Paketformate (Ethernet, ARP, IPv4, ICMP, UDP, DHCP, DNS, TCP, HTTP)
// sowie Beschreibungen für Ereignisliste und Paket-Detailansicht.
import { BROADCAST_MAC } from './addr';

export interface ArpPacket {
  kind: 'ARP';
  op: 'request' | 'reply';
  senderMac: string;
  senderIp: string;
  targetMac: string;
  targetIp: string;
}

export type IcmpType = 'echo-request' | 'echo-reply' | 'time-exceeded' | 'unreachable';

export interface IcmpMessage {
  kind: 'ICMP';
  type: IcmpType;
  id: number;
  seq: number;
  /** Bei Fehlermeldungen: Angaben zum ursprünglichen Paket */
  original?: { dst: string; id: number; seq: number };
}

export type DhcpOp = 'DISCOVER' | 'OFFER' | 'REQUEST' | 'ACK' | 'DECLINE';

export interface DhcpMessage {
  kind: 'DHCP';
  op: DhcpOp;
  xid: number;
  clientMac: string;
  yourIp?: string;
  serverIp?: string;
  mask?: string;
  gateway?: string;
  dns?: string;
  /** GIADDR: Adresse des DHCP-Relays (Router-Schnittstelle im Netz des Clients) */
  relayIp?: string;
  hops?: number;
}

export interface DnsMessage {
  kind: 'DNS';
  id: number;
  name: string;
  response: boolean;
  answer?: string | null;
}

export interface UdpDatagram {
  kind: 'UDP';
  srcPort: number;
  dstPort: number;
  payload: DhcpMessage | DnsMessage;
}

export type TcpFlag = 'SYN' | 'ACK' | 'PSH' | 'FIN' | 'RST';

export interface HttpMessage {
  kind: 'HTTP';
  method?: 'GET';
  host?: string;
  path?: string;
  status?: number;
  body?: string;
}

export interface TcpSegment {
  kind: 'TCP';
  srcPort: number;
  dstPort: number;
  flags: TcpFlag[];
  seq: number;
  ack: number;
  http?: HttpMessage;
}

export interface Ipv4Packet {
  kind: 'IPv4';
  src: string;
  dst: string;
  ttl: number;
  payload: IcmpMessage | UdpDatagram | TcpSegment;
}

// ---------- IPv6 ----------

export type Icmp6Type = 'echo-request' | 'echo-reply' | 'ns' | 'na' | 'rs' | 'ra' | 'time-exceeded' | 'unreachable';

export interface Icmp6Message {
  kind: 'ICMPv6';
  type: Icmp6Type;
  id?: number;
  seq?: number;
  /** NS/NA: gesuchte bzw. gemeldete Adresse */
  target?: string;
  /** NS/NA/RS/RA: Link-Layer-Adresse des Absenders (Option) */
  mac?: string;
  /** RA: Präfix für SLAAC */
  prefix?: string;
  prefixLen?: number;
  /** Fehlermeldungen: ursprüngliches Paket */
  original?: { dst: string; id: number; seq: number };
}

export interface Ipv6Packet {
  kind: 'IPv6';
  src: string;
  dst: string;
  hopLimit: number;
  payload: Icmp6Message;
}

/** Spanning-Tree-BPDU (IEEE 802.1D, vereinfacht) */
export interface BpduPacket {
  kind: 'BPDU';
  /** Bridge-ID der Root-Bridge (Priorität.MAC) */
  root: string;
  /** Pfadkosten des Absenders zur Root */
  cost: number;
  /** Bridge-ID des Absenders */
  bridge: string;
  /** Port-Index des Absenders */
  port: number;
  portName: string;
}

export const STP_MAC = '01:80:C2:00:00:00';

export interface Frame {
  src: string;
  dst: string;
  /** 802.1Q-Tag (VLAN-ID) – nur auf Trunk-Verbindungen vorhanden */
  vlan?: number;
  payload: ArpPacket | Ipv4Packet | BpduPacket | Ipv6Packet;
}

export type Proto = 'ARP' | 'STP' | 'ICMP' | 'DHCP' | 'DNS' | 'TCP' | 'HTTP' | 'ICMPv6' | 'NDP';
export const PROTOS: Proto[] = ['ARP', 'STP', 'ICMP', 'DHCP', 'DNS', 'TCP', 'HTTP', 'ICMPv6', 'NDP'];
/** Protokolle, die nur bei eingeschaltetem IPv6 vorkommen (Filter nur dann anzeigen) */
export const IPV6_PROTOS: Proto[] = ['ICMPv6', 'NDP'];

export const PROTO_COLORS: Record<Proto, string> = {
  ICMPv6: '#a61e4d',
  NDP: '#7048e8',
  STP: '#3d5afe',
  ARP: '#d4a20a',
  ICMP: '#d63384',
  DHCP: '#f07b16',
  DNS: '#0aa2c0',
  TCP: '#6c757d',
  HTTP: '#198754',
};

/** Kurzform einer Bridge-ID "32768.00:1A:…" → "32768/00:1A:…" */
export function shortBridge(id: string): string {
  const [prio, mac] = id.split('.');
  return `${Number(prio)}/${mac ?? ''}`;
}

/** Farbe eines Frames (Protokollfarbe – Anfrage und Antwort gleich) */
export function frameColor(f: Frame): string {
  return PROTO_COLORS[protoOf(f)];
}

/** Ist der Frame eine Antwort (Echo-Antwort, ARP-Antwort, DHCP OFFER/ACK, DNS-/HTTP-Antwort, TCP SYN/ACK)? */
export function isReply(f: Frame): boolean {
  const p = f.payload;
  if (p.kind === 'ARP') return p.op === 'reply';
  if (p.kind === 'BPDU') return false;
  if (p.kind === 'IPv6') return p.payload.type === 'echo-reply' || p.payload.type === 'na' || p.payload.type === 'ra';
  const l4 = p.payload;
  if (l4.kind === 'ICMP') return l4.type !== 'echo-request';
  if (l4.kind === 'UDP') {
    const m = l4.payload;
    return m.kind === 'DHCP' ? m.op === 'OFFER' || m.op === 'ACK' : m.response;
  }
  if (l4.http) return l4.http.status !== undefined;
  return l4.flags.includes('SYN') && l4.flags.includes('ACK');
}

export function protoOf(f: Frame): Proto {
  const p = f.payload;
  if (p.kind === 'ARP') return 'ARP';
  if (p.kind === 'BPDU') return 'STP';
  if (p.kind === 'IPv6') return ['ns', 'na', 'rs', 'ra'].includes(p.payload.type) ? 'NDP' : 'ICMPv6';
  const l4 = p.payload;
  if (l4.kind === 'ICMP') return 'ICMP';
  if (l4.kind === 'UDP') return l4.payload.kind;
  return l4.http ? 'HTTP' : 'TCP';
}

const ICMP_LABEL: Record<IcmpType, string> = {
  'echo-request': 'Echo-Anfrage',
  'echo-reply': 'Echo-Antwort',
  'time-exceeded': 'TTL abgelaufen',
  unreachable: 'Ziel nicht erreichbar',
};

export function summarize(f: Frame): string {
  const s = summarizePayload(f);
  return f.vlan !== undefined ? `${s} · 802.1Q VLAN ${f.vlan}` : s;
}

const ICMP6_LABEL: Record<Icmp6Type, string> = {
  'echo-request': 'Echo-Anfrage',
  'echo-reply': 'Echo-Antwort',
  ns: 'Neighbor Solicitation',
  na: 'Neighbor Advertisement',
  rs: 'Router Solicitation',
  ra: 'Router Advertisement',
  'time-exceeded': 'Hop Limit abgelaufen',
  unreachable: 'Ziel nicht erreichbar',
};

function summarizePayload(f: Frame): string {
  const p = f.payload;
  if (p.kind === 'IPv6') {
    const m = p.payload;
    switch (m.type) {
      case 'ns':
        return p.src === '::' ? `NDP NS (DAD): Ist ${m.target} schon vergeben?` : `NDP Neighbor Solicitation: Wer hat ${m.target}?`;
      case 'na':
        return `NDP Neighbor Advertisement: ${m.target} ist ${m.mac}`;
      case 'rs':
        return 'NDP Router Solicitation: Gibt es hier einen Router?';
      case 'ra':
        return `NDP Router Advertisement: Präfix ${m.prefix ?? '?'}/${m.prefixLen ?? '?'}`;
      default:
        return `ICMPv6 ${ICMP6_LABEL[m.type]} ${p.src} → ${p.dst}`;
    }
  }
  if (p.kind === 'BPDU') return `STP-BPDU: Root ${shortBridge(p.root)}, Kosten ${p.cost} (von ${shortBridge(p.bridge)} ${p.portName})`;
  if (p.kind === 'ARP') {
    if (p.op === 'request' && p.senderIp === '0.0.0.0') return `ARP-Probe: Ist ${p.targetIp} schon vergeben?`;
    return p.op === 'request'
      ? `ARP-Anfrage: Wer hat ${p.targetIp}? (fragt ${p.senderIp})`
      : `ARP-Antwort: ${p.senderIp} ist ${p.senderMac}`;
  }
  const l4 = p.payload;
  if (l4.kind === 'ICMP') return `ICMP ${ICMP_LABEL[l4.type]} ${p.src} → ${p.dst}`;
  if (l4.kind === 'UDP') {
    const m = l4.payload;
    if (m.kind === 'DHCP') return `DHCP ${m.op}${m.yourIp ? ' ' + m.yourIp : ''}${m.relayIp ? ` (über Relay ${m.relayIp})` : ''}`;
    return m.response ? `DNS-Antwort: ${m.name} = ${m.answer ?? 'nicht gefunden'}` : `DNS-Anfrage: ${m.name}`;
  }
  if (l4.http?.method) return `HTTP GET http://${l4.http.host ?? ''}${l4.http.path ?? '/'}`;
  if (l4.http?.status !== undefined) return `HTTP-Antwort ${l4.http.status}`;
  return `TCP [${l4.flags.join(',')}] ${p.src}:${l4.srcPort} → ${p.dst}:${l4.dstPort}`;
}

export interface Layer {
  title: string;
  fields: [string, string][];
}

export function layers(f: Frame): Layer[] {
  const p = f.payload;
  const out: Layer[] = [
    {
      title: 'Schicht 2 – Ethernet',
      fields: [
        ['Ziel-MAC', f.dst === BROADCAST_MAC ? `${f.dst} (Broadcast)` : f.dst === STP_MAC ? `${f.dst} (STP-Multicast)` : f.dst],
        ['Quell-MAC', f.src],
        ...(f.vlan !== undefined ? ([['802.1Q-Tag', `VLAN ${f.vlan} (TPID 0x8100)`]] as [string, string][]) : []),
        ['Typ', p.kind === 'ARP' ? 'ARP (0x0806)' : p.kind === 'BPDU' ? 'IEEE 802.3 / LLC (STP)' : p.kind === 'IPv6' ? 'IPv6 (0x86DD)' : 'IPv4 (0x0800)'],
      ],
    },
  ];
  if (p.kind === 'IPv6') {
    const m = p.payload;
    out.push({
      title: 'Schicht 3 – IPv6',
      fields: [
        ['Quell-IP', p.src],
        ['Ziel-IP', p.dst],
        ['Hop Limit', String(p.hopLimit)],
        ['Next Header', '58 (ICMPv6)'],
      ],
    });
    const fields: [string, string][] = [['Typ', ICMP6_LABEL[m.type]]];
    if (m.id !== undefined) fields.push(['ID', String(m.id)], ['Sequenz', String(m.seq ?? 0)]);
    if (m.target) fields.push(['Zieladresse (Target)', m.target]);
    if (m.mac) fields.push(['Link-Layer-Adresse', m.mac]);
    if (m.prefix) fields.push(['Präfix', `${m.prefix}/${m.prefixLen}`]);
    if (m.original) fields.push(['Ursprüngliches Ziel', m.original.dst]);
    out.push({ title: ['ns', 'na', 'rs', 'ra'].includes(m.type) ? 'ICMPv6 – NDP' : 'ICMPv6', fields });
    return out;
  }
  if (p.kind === 'BPDU') {
    out.push({
      title: 'STP – Bridge Protocol Data Unit',
      fields: [
        ['Root-Bridge-ID', shortBridge(p.root)],
        ['Root-Pfadkosten', String(p.cost)],
        ['Bridge-ID (Absender)', shortBridge(p.bridge)],
        ['Port (Absender)', p.portName],
      ],
    });
    return out;
  }
  if (p.kind === 'ARP') {
    out.push({
      title: 'ARP',
      fields: [
        ['Operation', p.op === 'request' ? 'Anfrage (1)' : 'Antwort (2)'],
        ['Sender-MAC', p.senderMac],
        ['Sender-IP', p.senderIp],
        ['Ziel-MAC', p.targetMac],
        ['Ziel-IP', p.targetIp],
      ],
    });
    return out;
  }
  const l4 = p.payload;
  const protoName = l4.kind === 'ICMP' ? 'ICMP (1)' : l4.kind === 'TCP' ? 'TCP (6)' : 'UDP (17)';
  out.push({
    title: 'Schicht 3 – IPv4',
    fields: [
      ['Quell-IP', p.src],
      ['Ziel-IP', p.dst],
      ['TTL', String(p.ttl)],
      ['Protokoll', protoName],
    ],
  });
  if (l4.kind === 'ICMP') {
    const fields: [string, string][] = [
      ['Typ', ICMP_LABEL[l4.type]],
      ['ID', String(l4.id)],
      ['Sequenz', String(l4.seq)],
    ];
    if (l4.original) fields.push(['Ursprüngliches Ziel', l4.original.dst]);
    out.push({ title: 'ICMP', fields });
  } else if (l4.kind === 'UDP') {
    out.push({
      title: 'Schicht 4 – UDP',
      fields: [
        ['Quellport', String(l4.srcPort)],
        ['Zielport', String(l4.dstPort)],
      ],
    });
    const m = l4.payload;
    if (m.kind === 'DHCP') {
      const fields: [string, string][] = [
        ['Nachricht', m.op],
        ['Transaktions-ID', '0x' + m.xid.toString(16)],
        ['Client-MAC', m.clientMac],
      ];
      if (m.relayIp) fields.push(['Relay-Agent (GIADDR)', m.relayIp], ['Hops', String(m.hops ?? 0)]);
      if (m.yourIp) fields.push(['Angebotene IP', m.yourIp]);
      if (m.serverIp) fields.push(['DHCP-Server', m.serverIp]);
      if (m.mask) fields.push(['Subnetzmaske', m.mask]);
      if (m.gateway) fields.push(['Gateway', m.gateway]);
      if (m.dns) fields.push(['DNS-Server', m.dns]);
      out.push({ title: 'Schicht 7 – DHCP', fields });
    } else {
      const fields: [string, string][] = [
        ['Art', m.response ? 'Antwort' : 'Anfrage'],
        ['ID', String(m.id)],
        ['Name', m.name],
      ];
      if (m.response) fields.push(['Adresse (A)', m.answer ?? 'nicht gefunden']);
      out.push({ title: 'Schicht 7 – DNS', fields });
    }
  } else {
    out.push({
      title: 'Schicht 4 – TCP',
      fields: [
        ['Quellport', String(l4.srcPort)],
        ['Zielport', String(l4.dstPort)],
        ['Flags', l4.flags.join(', ')],
        ['Sequenznummer', String(l4.seq)],
        ['Bestätigungsnummer', String(l4.ack)],
      ],
    });
    if (l4.http) {
      const h = l4.http;
      const fields: [string, string][] = [];
      if (h.method) {
        fields.push(['Anfrage', `${h.method} ${h.path ?? '/'} HTTP/1.1`], ['Host', h.host ?? '']);
      } else {
        fields.push(['Status', String(h.status ?? '')]);
        const body = h.body ?? '';
        fields.push(['Inhalt', body.length > 160 ? body.slice(0, 160) + ' …' : body]);
      }
      out.push({ title: 'Schicht 7 – HTTP', fields });
    }
  }
  return out;
}

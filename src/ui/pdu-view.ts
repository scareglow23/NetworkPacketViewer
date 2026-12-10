// PDU-Informationen (ähnlich Packet Tracer): Header als Felddiagramme, Inhalte und OSI-Sicht beim Empfänger.
import type { App } from './app';
import { h } from './dom';
import type { Endpoint } from '../sim/engine';
import type { Frame, IpPacket, TcpSegment, UdpDatagram } from '../net/packets';
import { isNdp, shortBridge, summarize } from '../net/packets';
import { BROADCAST_IP, BROADCAST_MAC } from '../net/addr';
import { L3Device } from '../sim/l3';
import { isMulticast6 } from '../net/ipv6';
import { SwitchDevice } from '../sim/devices/switch';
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

interface OsiRow {
  layer: number;
  name: string;
  pdu: string;
  text: string;
}

function osiRows(f: Frame, fromPort: string, toPort: string): OsiRow[] {
  const p = f.payload;
  const rows: OsiRow[] = [];
  let app = '';
  let l4 = '';
  let l3 = '';
  if (p.kind === 'IPv4' || p.kind === 'IPv6') {
    const x = p.payload;
    l3 =
      p.kind === 'IPv6'
        ? `IPv6 ${p.src} → ${p.dst}, Hop Limit ${p.hopLimit}${x.kind === 'ICMPv6' ? ` · ${summarize({ ...f, vlan: undefined })}` : ''}`
        : `IPv4 ${p.src} → ${p.dst}, TTL ${p.ttl}${x.kind === 'ICMP' ? ' · ICMP' : ''}`;
    if (x.kind === 'UDP') {
      l4 = `UDP Port ${x.srcPort} → ${x.dstPort}`;
      const m = x.payload;
      app =
        m.kind === 'DHCP'
          ? `DHCP ${m.op}`
          : m.kind === 'DHCPv6'
            ? `DHCPv6 ${m.op}`
            : `DNS ${m.response ? 'Antwort' : 'Anfrage'} (${m.qtype ?? 'A'}) „${m.name}“`;
    } else if (x.kind === 'TCP') {
      l4 = `TCP Port ${x.srcPort} → ${x.dstPort} [${x.flags.join(', ')}]`;
      if (x.http) app = x.http.method ? `HTTP GET ${x.http.path ?? '/'}` : `HTTP ${x.http.status}`;
    }
  }
  rows.push({ layer: 7, name: 'Anwendung', pdu: 'Daten', text: app || '–' });
  rows.push({ layer: 6, name: 'Darstellung', pdu: 'Daten', text: '–' });
  rows.push({ layer: 5, name: 'Sitzung', pdu: 'Daten', text: '–' });
  rows.push({ layer: 4, name: 'Transport', pdu: 'Segment', text: l4 || '–' });
  rows.push({ layer: 3, name: 'Vermittlung', pdu: 'Paket', text: l3 || (p.kind === 'ARP' ? '(ARP verbindet Schicht 2 und 3)' : '–') });
  rows.push({
    layer: 2,
    name: 'Sicherung',
    pdu: 'Frame',
    text: `${p.kind === 'BPDU' ? '802.3/LLC' : 'Ethernet II'} ${f.src} → ${f.dst}${p.kind === 'ARP' ? ` · ARP ${p.op === 'request' ? 'Anfrage' : 'Antwort'}` : ''}${p.kind === 'BPDU' ? ` · STP-BPDU (Root ${shortBridge(p.root)}, Kosten ${p.cost})` : ''}`,
  });
  rows.push({ layer: 1, name: 'Bitübertragung', pdu: 'Bits', text: `Kabel: ${fromPort} → ${toPort}` });
  return rows;
}

/** Was macht der Empfänger mit dem Frame? (eingehende Verarbeitung, von Schicht 1 nach oben) */
function inbound(app: App, f: Frame, to: Endpoint): string[] {
  const cfg = app.topo.devices.find((d) => d.id === to.device);
  const dev = app.engine.device(to.device);
  if (!cfg) return ['Das Gerät existiert nicht mehr.'];
  const port = cfg.ports[to.port];
  const steps: string[] = [`Schicht 1: Das Signal kommt an Port ${port?.name ?? '?'} an.`];
  if (f.payload.kind === 'BPDU') {
    if (cfg.type !== 'switch') {
      steps.push('Schicht 2: STP-BPDUs sind nur für Switches bestimmt → wird ignoriert.');
      return steps;
    }
    const b = f.payload;
    steps.push(
      `STP: Der Switch vergleicht die BPDU (Root ${shortBridge(b.root)}, Kosten ${b.cost}) mit seinem bisher besten Wissen.`,
      'STP: Ist die Root-ID kleiner, wird sie übernommen. Der Port mit dem günstigsten Weg zur Root wird Root-Port; ' +
        'in jedem Segment wird der Port mit der besten BPDU Designated-Port, alle anderen Switch-Ports werden blockiert.',
      'BPDUs werden nicht weitergeleitet – jeder Switch erzeugt eigene BPDUs mit seinen Werten.',
    );
    return steps;
  }
  if (cfg.type === 'switch') {
    const sw = dev instanceof SwitchDevice ? dev : null;
    if (sw && port) {
      const v = sw.isTrunk(to.port) ? (f.vlan ?? sw.nativeVlan(to.port)) : sw.accessVlan(to.port);
      steps.push(
        sw.isTrunk(to.port)
          ? `VLAN: ${port.name} ist ein Trunk → der Frame gehört zu VLAN ${v}${f.vlan === undefined ? ' (ungetaggt = Native VLAN)' : ' (802.1Q-Tag)'}.`
          : `VLAN: ${port.name} ist Access-Port in VLAN ${v} → der Frame gehört zu VLAN ${v}. Er wird nur an Ports dieses VLANs (und passende Trunks) weitergegeben.`,
      );
    }
    steps.push(`Schicht 2: Die Quell-MAC ${f.src} wird mit Port ${port?.name} in die MAC-Adresstabelle eingetragen.`);
    if (f.dst === BROADCAST_MAC) steps.push('Schicht 2: Die Ziel-MAC ist ein Broadcast → der Frame wird an alle anderen Ports geflutet.');
    else steps.push(`Schicht 2: Die Ziel-MAC ${f.dst} wird in der MAC-Tabelle gesucht → gezielt weiterleiten, falls bekannt, sonst an alle anderen Ports fluten.`);
    steps.push('Ein Switch schaut nicht in die höheren Schichten.');
    return steps;
  }
  if (!port) return steps;
  if (f.dst !== port.mac && f.dst !== BROADCAST_MAC) {
    steps.push(`Schicht 2: Die Ziel-MAC ${f.dst} ist nicht meine (${port.mac}) → der Frame wird verworfen.`);
    return steps;
  }
  steps.push(`Schicht 2: Die Ziel-MAC ${f.dst === BROADCAST_MAC ? 'ist ein Broadcast' : 'passt'} → der Inhalt wird an die nächste Schicht übergeben.`);
  const p = f.payload;
  if (p.kind === 'ARP') {
    if (p.senderIp === '0.0.0.0') {
      steps.push(
        port.ip && p.targetIp === port.ip
          ? `ARP-Probe: Jemand prüft, ob ${p.targetIp} frei ist – das ist meine Adresse → ich antworte, der Prüfende erkennt den Konflikt.`
          : `ARP-Probe: Jemand prüft (z. B. nach DHCP), ob ${p.targetIp} frei ist – nicht meine Adresse → ignorieren.`,
      );
      return steps;
    }
    if (port.ip && p.targetIp === port.ip && p.senderIp !== p.targetIp) {
      steps.push(`ARP: Die Anfrage gilt meiner IP ${port.ip} → ${p.senderIp} = ${p.senderMac} wird in die ARP-Tabelle eingetragen.`);
      if (p.op === 'request') steps.push(`ARP: Eine Antwort mit meiner MAC ${port.mac} wird direkt an ${p.senderMac} gesendet.`);
    } else if (p.senderIp === p.targetIp) {
      steps.push(`ARP: Gratuitous ARP – ${p.senderIp} gibt seine Adresse bekannt. Ein vorhandener Eintrag wird aktualisiert.`);
    } else {
      steps.push(`ARP: Gesucht wird ${p.targetIp}, nicht meine Adresse → die Anfrage wird ignoriert.`);
    }
    return steps;
  }
  if (p.kind === 'IPv6') {
    const m = p.payload;
    const mine = dev instanceof L3Device && dev.isLocalIp6(p.dst);
    if (!mine) {
      if (cfg.type === 'router' && !isMulticast6(p.dst)) {
        steps.push(`Schicht 3: Die Ziel-IP ${p.dst} gehört nicht dem Router → IPv6-Routingtabelle, Hop Limit um 1 verringern, weiterleiten.`);
      } else {
        steps.push(`Schicht 3: Die Ziel-IP ${p.dst} ist nicht meine (bzw. Multicast-Gruppe nicht abonniert) → verwerfen.`);
      }
      return steps;
    }
    steps.push(
      `Schicht 3: Die Ziel-IP ${p.dst} ${isMulticast6(p.dst) ? 'ist eine Multicast-Gruppe, in der ich bin' : 'gehört mir'} → weiter an ${m.kind === 'ICMPv6' ? 'ICMPv6' : m.kind}.`,
    );
    if (m.kind !== 'ICMPv6') {
      steps.push(`Schicht 4: ${m.kind} Zielport ${m.dstPort} → zuständige Anwendung bzw. zuständiger Dienst.`);
      steps.push(`Schicht 7: ${summarize(f)}`);
      return steps;
    }
    switch (m.type) {
      case 'ns':
        steps.push(`NDP: Gesucht wird ${m.target}. Ist das meine Adresse, antworte ich mit einem Neighbor Advertisement (meine MAC) – das ersetzt ARP.`);
        break;
      case 'na':
        steps.push(`NDP: ${m.target} = ${m.mac} wird in den Neighbor Cache eingetragen; wartende Pakete können jetzt raus.`);
        break;
      case 'rs':
        steps.push(cfg.type === 'router' ? 'NDP: Ein Gerät sucht einen Router → ich antworte mit einem Router Advertisement (Präfix für SLAAC).' : 'NDP: Router Solicitation – nur Router antworten darauf.');
        break;
      case 'ra':
        steps.push(`NDP: Router Advertisement mit Präfix ${m.prefix}/${m.prefixLen} → bei SLAAC bildet das Gerät daraus seine Adresse (Präfix + EUI-64 aus der MAC); der Router wird Standard-Gateway.`);
        break;
      case 'echo-request':
        steps.push('ICMPv6: Echo-Anfrage → eine Echo-Antwort wird an den Absender gesendet.');
        break;
      default:
        steps.push(`ICMPv6: ${summarize(f)} → das Ergebnis wird an ping/tracert gemeldet.`);
    }
    return steps;
  }
  const local = p.dst === BROADCAST_IP || (dev instanceof L3Device && dev.isLocalIp(p.dst));
  if (!local) {
    if (cfg.type === 'router') {
      steps.push(`Schicht 3: Die Ziel-IP ${p.dst} gehört nicht dem Router → in der Routingtabelle nachsehen, TTL um 1 verringern und weiterleiten.`);
      if (cfg.nat && to.port !== 2) steps.push('NAT: Geht das Paket über den WAN-Port hinaus, wird die private Quelladresse durch die WAN-Adresse ersetzt.');
    } else if (cfg.type === 'internet') {
      steps.push(`Schicht 3: Für die Ziel-IP ${p.dst} gibt es im Internet keinen Server → das Paket wird verworfen.`);
    } else {
      steps.push(`Schicht 3: Die Ziel-IP ${p.dst} ist nicht meine → das Paket wird verworfen (Endgeräte leiten nicht weiter).`);
    }
    return steps;
  }
  if (cfg.type === 'router' && cfg.nat && to.port === 2 && p.dst === port.ip && p.payload.kind !== 'ICMP') {
    steps.push('NAT: Die Antwort an die WAN-Adresse wird über die NAT-Tabelle der inneren Adresse zugeordnet und weitergeleitet.');
  }
  steps.push(`Schicht 3: Die Ziel-IP ${p.dst} ${p.dst === BROADCAST_IP ? 'ist ein Broadcast' : 'gehört mir'} → weiter an ${p.payload.kind}.`);
  const x = p.payload;
  if (x.kind === 'ICMP') {
    if (x.type === 'echo-request') steps.push('ICMP: Echo-Anfrage → eine Echo-Antwort wird an den Absender gesendet.');
    else steps.push(`ICMP: ${summarize(f)} → das Ergebnis wird an ping/tracert gemeldet.`);
  } else {
    steps.push(`Schicht 4: ${x.kind} Zielport ${x.dstPort} → zuständige Anwendung bzw. zuständiger Dienst.`);
    steps.push(`Schicht 7: ${summarize(f)}`);
  }
  return steps;
}

// ---------- Fenster ----------

export interface PduInfo {
  frame: Frame;
  title: string;
  link?: { from: Endpoint; to: Endpoint };
}

type PduTab = 'osi' | 'headers';

/** Schwebendes, verschiebbares Popup (nicht modal) – die Simulation bleibt bedienbar. */
export class PduWindow {
  private readonly pop: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly tabsEl: HTMLElement;
  private readonly body: HTMLElement;
  private info: PduInfo | null = null;
  private tab: PduTab = 'headers';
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
    this.info = info;
    this.pop.hidden = false;
    this.render();
    if (at) this.place(at.x + 18, at.y - 40);
    else if (!wasOpen) this.place(window.innerWidth / 2 - this.pop.offsetWidth / 2, 80);
  }

  close(): void {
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

  private render(): void {
    const info = this.info;
    if (!info) return;
    this.titleEl.textContent = `PDU – ${info.title}`;
    const tabs: [PduTab, string][] = [
      ['headers', 'Header & Inhalt'],
      ['osi', 'OSI-Modell'],
    ];
    this.tabsEl.replaceChildren(
      ...tabs.map(([id, label]) =>
        h(
          'button',
          {
            class: id === this.tab ? 'active' : '',
            onClick: () => {
              this.tab = id;
              this.render();
            },
          },
          label,
        ),
      ),
    );
    this.body.replaceChildren(...(this.tab === 'headers' ? this.renderHeaders(info.frame) : this.renderOsi(info)));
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

  private renderOsi(info: PduInfo): HTMLElement[] {
    const app = this.app;
    const portName = (e?: Endpoint) => {
      if (!e) return '?';
      const d = app.topo.devices.find((x) => x.id === e.device);
      return d ? `${d.name} ${d.ports[e.port]?.name ?? ''}` : '?';
    };
    const rows = osiRows(info.frame, portName(info.link?.from), portName(info.link?.to));
    const out: HTMLElement[] = [
      h(
        'table',
        { class: 'tbl osi' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Schicht'), h('th', {}, 'PDU'), h('th', {}, 'Inhalt dieses Pakets'))),
        h(
          'tbody',
          {},
          ...rows.map((r) =>
            h(
              'tr',
              { class: r.text === '–' ? 'off' : '' },
              h('td', {}, h('b', {}, `${r.layer}`), ` ${r.name}`),
              h('td', {}, r.pdu),
              h('td', { class: 'mono' }, r.text),
            ),
          ),
        ),
      ),
    ];
    if (info.link) {
      const to = app.topo.devices.find((d) => d.id === info.link?.to.device);
      out.push(
        h('h3', {}, `Eingehend bei ${to ? `${to.name} (${DEVICE_LABELS[to.type]})` : '?'}`),
        h('ol', { class: 'osi-steps' }, ...inbound(app, info.frame, info.link.to).map((s) => h('li', {}, s))),
      );
    }
    return out;
  }
}

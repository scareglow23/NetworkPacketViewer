// PDU-Informationen: Header als Felddiagramme, OSI-Ablauf (Kapselung/Entkapselung), Änderung am Hop.
import type { App } from './app';
import { h, makeResizable, zoomOf } from './dom';
import type { Endpoint } from '../sim/engine';
import type { DnsMessage, EspPacket, Frame, IkeMessage, IpPacket, TcpSegment, UdpDatagram } from '../net/packets';
import { frameEsp, isNdp, NATT_PORT, shortBridge, summarize } from '../net/packets';
import { isValidIp } from '../net/addr';
import { formatDuration, type LogEntry } from '../sim/engine';
import { encapsulation, hopChanges, inbound, isResponse, layerLabel, relabel, type LayerModel, previousHop, samePacket, segmentsAfter, type InStep, type Segment, type SenderRole } from './osi';
import { L3Device, type MacFilterEntry } from '../sim/l3';
import { L3SwitchDevice } from '../sim/devices/l3switch';
import { DEFAULT_LEASE, DEVICE_LABELS } from '../model/topology';
import { t } from '../i18n';
import { appText, dhcpLength, espLength, ethernetData, ikeLength, l4Length } from './pdu-length';
import { prfHex } from '../sim/vpn';

interface Cell {
  label: string;
  value: string;
  bits: number;
}

interface Header {
  title: string;
  /** Teil des verschlüsselten Inhalts (ESP) – wird nur auf Wunsch entschlüsselt gezeigt */
  decrypted?: boolean;
  /** Breite einer Zeile in Bit (32 bei IP-Headern) */
  width: number;
  rows: Cell[][];
  content?: string;
}

const c = (label: string, value: string | number, bits: number): Cell => ({ label, value: String(value), bits });
const hex = (n: number, digits: number) => '0x' + n.toString(16).toUpperCase().padStart(digits, '0');

/**
 * DNS-Flags: QR 0x8000 (Antwort), AA 0x0400 (autoritativ), RD 0x0100 (Rekursion gewünscht),
 * RA 0x0080 (Rekursion verfügbar, wenn rekursiv beantwortet), RCODE 3 = NXDOMAIN
 */
function dnsFlags(m: DnsMessage): string {
  const rd = m.rd !== false;
  const v = (m.response ? 0x8000 : 0) | (m.aa ? 0x0400 : 0) | (rd ? 0x0100 : 0) | (m.response && rd ? 0x0080 : 0) | (m.nxdomain ? 3 : 0);
  const names = [m.response ? t('pdu.dnsFlagReply') : t('pdu.dnsFlagQuery'), m.aa ? 'AA' : '', rd ? 'RD' : t('pdu.dnsFlagIterative'), m.nxdomain ? 'NXDOMAIN' : ''];
  return `${hex(v, 4)} (${names.filter(Boolean).join(', ')})`;
}

// ---------- Header-Diagramme ----------

function ethernetHeader(f: Frame): Header {
  const data = ethernetData(f);
  return {
    title: 'Ethernet II',
    width: 0,
    rows: [
      [
        c(t('pdu.preamble'), '101010…1011', 64),
        c(t('pdu.dstMac'), f.dst, 48),
        c(t('pdu.srcMac'), f.src, 48),
        ...(f.vlan !== undefined ? [c('802.1Q-Tag', `0x8100 · VLAN ${f.vlan}`, 32)] : []),
        f.payload.kind === 'BPDU'
          ? c(t('pdu.length'), t('pdu.bpduLength'), 16)
          : c(t('pdu.type'), f.payload.kind === 'ARP' ? '0x0806' : f.payload.kind === 'IPv6' ? '0x86DD' : '0x0800', 16),
        c(t('pdu.data'), data.padding ? t('pdu.dataPadded', { n: data.payload, pad: data.padding }) : t('pdu.dataBytes', { n: data.payload }), 56),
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
        [c(t('pdu.hwType'), '0x0001', 16), c(t('pdu.protoType'), '0x0800', 16)],
        [c('HLEN', 6, 8), c('PLEN', 4, 8), c('Opcode', p.op === 'request' ? t('pdu.opReq') : t('pdu.opRep'), 16)],
        [c(t('pkt.senderMac'), p.senderMac, 32)],
        [c(t('pkt.senderIp'), p.senderIp, 32)],
        [c(t('pkt.targetMac'), p.targetMac, 32)],
        [c(t('pkt.targetIp'), p.targetIp, 32)],
      ],
    });
    return out;
  }
  if (p.kind === 'BPDU') {
    out.push({
      title: `STP – Configuration BPDU (IEEE 802.1D${p.vlan !== undefined ? `, PVST+ VLAN ${p.vlan}` : ''})`,
      width: 32,
      rows: [
        [c(t('pdu.protoId'), '0x0000', 16), c('Version', 0, 8), c(t('pdu.bpduType'), '0x00 (Config)', 8)],
        [c('Flags', '0x00', 8), c(t('pdu.rootId'), shortBridge(p.root), 24)],
        [c(t('pdu.rootCost'), p.cost, 32)],
        [c(t('pdu.bridgeSender'), shortBridge(p.bridge), 32)],
        [c('Port-ID', `${p.portName} (#${p.port + 1})`, 16), c('Message Age', 0, 16)],
        [c('Max Age', '20 s', 16), c('Hello Time', '2 s', 16)],
        [c('Forward Delay', '15 s', 16), c('', '', 16)],
      ],
      content: t('pdu.bpduContent'),
    });
    return out;
  }
  const l4 = p.payload;
  const protoNum =
    l4.kind === 'ICMP' ? '0x01 (ICMP)' : l4.kind === 'ICMPv6' ? '58 (ICMPv6)' : l4.kind === 'TCP' ? '6 (TCP)' : l4.kind === 'ESP' ? '50 (ESP)' : '17 (UDP)';
  if (p.kind === 'IPv6') {
    out.push({
      title: 'IPv6',
      width: 32,
      rows: [
        [c('Ver', 6, 4), c('Traffic Class', '0x00', 8), c('Flow Label', '0x00000', 20)],
        [c('Payload Length', l4Length(p, f), 16), c('Next Header', protoNum, 8), c('Hop Limit', p.hopLimit, 8)],
        [c(t('pdu.srcAddr128'), p.src, 32)],
        [c(t('pdu.dstAddr128'), p.dst, 32)],
      ],
    });
  } else {
    out.push({
      title: 'IPv4',
      width: 32,
      rows: [
        [c('Ver', 4, 4), c('IHL', 5, 4), c('DSCP', '0x00', 8), c(t('pdu.totalLen'), 20 + l4Length(p, f), 16)],
        [c(t('pdu.ident'), '0x0000', 16), c('Flags', '0b010', 3), c(t('pdu.fragOffset'), 0, 13)],
        [c('TTL', p.ttl, 8), c(t('pdu.protocol'), protoNum, 8), c(t('pdu.checksum'), '0x0000', 16)],
        [c(t('pdu.srcIp'), p.src, 32)],
        [c(t('pdu.dstIp'), p.dst, 32)],
        [c(t('pdu.options'), '–', 24), c('Padding', 0, 8)],
      ],
    });
  }
  if (l4.kind === 'ICMPv6') {
    const icmpType: Record<string, number> = { 'echo-request': 128, 'echo-reply': 129, rs: 133, ra: 134, ns: 135, na: 136, 'time-exceeded': 3, unreachable: 1 };
    const rows: Cell[][] = [[c(t('pdu.type'), `${icmpType[l4.type]} (${summarize({ ...f, vlan: undefined }).split(':')[0]})`, 8), c('Code', 0, 8), c(t('pdu.checksum'), '0x0000', 16)]];
    if (l4.id !== undefined) rows.push([c('Identifier', l4.id, 16), c(t('pdu.seqNo'), l4.seq ?? 0, 16)]);
    if (l4.type === 'ra') rows.push([c('Hop Limit', 64, 8), c('Flags', `M=${l4.managed ? 1 : 0} O=${l4.other ? 1 : 0}`, 8), c('Router Lifetime', '1800 s', 16)]);
    if (l4.target) rows.push([c('Target Address', l4.target, 32)]);
    if (l4.prefix) rows.push([c('Option: Prefix Information', t('pdu.prefixInfo', { prefix: `${l4.prefix}/${l4.prefixLen}` }), 32)]);
    if (l4.mac) rows.push([c(l4.type === 'na' ? 'Option: Target Link-Layer Address' : 'Option: Source Link-Layer Address', l4.mac, 32)]);
    out.push({
      title: isNdp(l4) ? 'ICMPv6 – Neighbor Discovery (NDP)' : 'ICMPv6',
      width: 32,
      rows,
      content: l4.original
        ? t('pdu.errorFor', { dst: l4.original.dst })
        : l4.type === 'ra'
          ? t('pdu.raContent', { m: l4.managed ? t('pdu.mSet') : t('pdu.mUnset'), o: l4.other ? t('pdu.oSet') : t('pdu.oUnset') })
          : l4.type.startsWith('echo')
            ? t('pdu.testData')
            : undefined,
    });
  } else if (l4.kind === 'ICMP') {
    const type = { 'echo-request': 8, 'echo-reply': 0, 'time-exceeded': 11, unreachable: 3 }[l4.type];
    out.push({
      title: 'ICMP',
      width: 32,
      rows: [
        [c(t('pdu.type'), `${type}`, 8), c('Code', 0, 8), c(t('pdu.checksum'), '0x0000', 16)],
        [c('Identifier', l4.id, 16), c(t('pdu.seqNo'), l4.seq, 16)],
      ],
      content: l4.original
        ? t('pdu.errorForIcmp', { dst: l4.original.dst, id: l4.original.id, seq: l4.original.seq })
        : t('pdu.testDataIcmp'),
    });
  } else if (l4.kind === 'ESP') {
    out.push(...espHeaders(l4, f));
  } else if (l4.kind === 'UDP') {
    out.push(udpHeader(l4, p, f));
    const m = l4.payload;
    if (m.kind === 'ESP') {
      // NAT-Traversal: ESP steckt direkt im UDP-Datagramm (Port 4500)
      out.push(...espHeaders(m, f));
    } else if (m.kind === 'IKE') {
      if (l4.dstPort === NATT_PORT) {
        out.push({ title: t('pdu.nonEspTitle'), width: 32, rows: [[c('Non-ESP Marker', '0x00000000', 32)]], content: t('pdu.nonEspContent') });
      }
      out.push(ikeHeader(m));
    } else if (m.kind === 'DHCP') {
      const server = m.op === 'OFFER' || m.op === 'ACK';
      const lease = m.leaseTime ?? DEFAULT_LEASE;
      out.push({
        title: 'DHCP',
        width: 32,
        rows: [
          [c('OP', server || m.op === 'NAK' ? t('pdu.opReply') : t('pdu.opRequest'), 8), c('HTYPE', 1, 8), c('HLEN', 6, 8), c('HOPS', m.hops ?? 0, 8)],
          [c(t('pdu.xid'), hex(m.xid, 8), 32)],
          [c('SECS', 0, 16), c('FLAGS', '0x8000 (Broadcast)', 16)],
          [c(t('pdu.ciaddr'), m.clientIp ?? '0.0.0.0', 32)],
          [c(t('pdu.yiaddr'), m.yourIp ?? '0.0.0.0', 32)],
          [c(t('pdu.siaddr'), m.serverIp ?? '0.0.0.0', 32)],
          [c('GIADDR (Relay)', m.relayIp ?? '0.0.0.0', 32)],
          [c(t('pdu.chaddr'), m.clientMac, 32)],
        ],
        content: [
          t('pdu.optionsHead'),
          t('pdu.optMsgType', { op: m.op }),
          m.op === 'REQUEST' && m.yourIp ? t('pdu.optRequested', { ip: m.yourIp }) : '',
          m.serverIp ? t('pdu.optServer', { ip: m.serverIp }) : '',
          m.mask ? t('pdu.optMask', { mask: m.mask }) : '',
          m.gateway ? t('pdu.optRouter', { gw: m.gateway }) : '',
          m.dns ? t('pdu.optDns', { dns: m.dns }) : '',
          server ? t('pdu.optLease', { s: lease, d: formatDuration(lease) }) : '',
          server && m.leaseTime ? t('pdu.optT1', { s: lease / 2, d: formatDuration(lease / 2) }) : '',
          server && m.leaseTime ? t('pdu.optT2', { s: lease * 0.875, d: formatDuration(lease * 0.875) }) : '',
          t('pdu.optEnd'),
          dhcpLength(m).padding ? t('pdu.dhcpPadding', { n: dhcpLength(m).padding }) : '',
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
          t('pdu.optionsHead'),
          `   1 Client Identifier (DUID-LL): ${m.clientMac}`,
          m.serverId ? `   2 Server Identifier: ${m.serverId}` : '',
          m.address ? t('pdu.optIaAddr', { addr: `${m.address}/${m.prefixLen ?? 64}` }) : m.op === 'SOLICIT' || m.op === 'REQUEST' ? t('pdu.optIaReq') : '',
          m.dns ? `  23 DNS Recursive Name Server: ${m.dns}` : '',
          m.op === 'INFORMATION-REQUEST' ? t('pdu.optOro') : '',
        ]
          .filter(Boolean)
          .join('\n'),
      });
    } else if (m.kind === 'RIP') {
      out.push({
        title: 'RIPv2',
        width: 32,
        rows: [[c('Command', '2 (Response)', 8), c('Version', 2, 8), c(t('pdu.ripZero'), 0, 16)]],
        content: m.routes.map((r) => t('pdu.ripEntry', { net: r.network, mask: r.mask, metric: r.metric })).join('\n') || t('pdu.ripEmpty'),
      });
    } else {
      const qt = m.qtype ?? 'A';
      out.push({
        title: 'DNS',
        width: 32,
        rows: [
          [c('ID', hex(m.id, 4), 16), c('Flags', dnsFlags(m), 16)],
          [c(t('pdu.questions'), 1, 16), c(t('pdu.answers'), m.response ? (m.answer ? 1 : 0) + (m.cname?.length ?? 0) : 0, 16)],
          [c(t('pdu.authority'), m.response ? m.authority?.length ?? 0 : 0, 16), c(t('pdu.additional'), m.response ? m.additional?.length ?? 0 : 0, 16)],
        ],
        content: [
          t('pdu.question', { name: m.name, type: qt }),
          ...(m.response ? (m.cname ?? []).map((target, i, all) => t('pdu.answerCname', { name: i === 0 ? m.name : all[i - 1], target })) : []),
          m.response && m.answer ? t('pdu.answer', { name: m.cname?.length ? m.cname[m.cname.length - 1] : m.name, type: qt, ip: m.answer }) : '',
          ...(m.response ? (m.authority ?? []).map((a) => t('pdu.authorityNs', { zone: a.zone, ns: a.ns })) : []),
          ...(m.response ? (m.additional ?? []).map((a) => t('pdu.additionalGlue', { name: a.name, type: a.ip.includes(':') ? 'AAAA' : 'A', ip: a.ip })) : []),
          m.response && !m.answer && !m.authority?.length && !m.cname?.length ? t('pdu.noAnswer') : '',
        ]
          .filter(Boolean)
          .join('\n'),
      });
    }
  } else {
    out.push(tcpHeader(l4));
    const text = appText(f);
    if (text) out.push({ title: 'HTTP', width: 0, rows: [], content: text.replace(/\r\n/g, '\n') });
    if (l4.data) {
      // Dateidaten: welcher Ausschnitt der Datei in diesem Segment steckt
      const d = l4.data;
      out.push({
        title: t('pdu.fileData'),
        width: 0,
        rows: [],
        content: t('pdu.fileDataText', { file: d.file, part: d.part, parts: d.parts, bytes: d.bytes, from: d.offset + 1, to: d.offset + d.bytes, size: d.size }),
      });
    }
  }
  return out;
}

const isEsp = (f: Frame) => frameEsp(f) !== null;

/** Lange Hex-Werte kürzen: 3F9A21C0…8812C21E */
const shortHex = (s: string) => (s.length > 20 ? `${s.slice(0, 8)}…${s.slice(-8)}` : s);

/** ESP im Tunnelmodus: Kopf, verschlüsseltes inneres Paket (auf Wunsch entschlüsselt), Trailer und ICV */
function espHeaders(esp: EspPacket, f: Frame): Header[] {
  const len = espLength(esp, f);
  const iv = prfHex(8, 'iv', esp.spi, String(esp.seq));
  const inner = headers({ ...f, payload: esp.inner })
    .slice(1) // ohne Ethernet
    .map((hd): Header => ({ ...hd, title: `🔓 ${hd.title}`, decrypted: true }));
  return [
    {
      title: t('pdu.espTitle'),
      width: 32,
      rows: [[c('SPI', `0x${esp.spi}`, 32)], [c(t('pdu.seqNo'), esp.seq, 32)], [c('IV (8 Byte)', iv, 32)]],
      content: t('pdu.espContent', { n: len.inner }),
    },
    ...inner,
    {
      title: t('pdu.espTrailer'),
      width: 32,
      rows: [
        [c('Padding', t('pdu.bytes', { n: len.padding }), 16), c('Pad Length', len.padding, 8), c('Next Header', '4 (IPv4)', 8)],
        [c('ICV (16 Byte)', shortHex(prfHex(16, 'icv', esp.spi, String(esp.seq))), 32)],
      ],
    },
  ];
}

/** IKEv2-Kopf und Payloads */
function ikeHeader(m: IkeMessage): Header {
  const init = m.exchange === 'IKE_SA_INIT';
  const lines = init
    ? [
        t('pdu.ikePayloads'),
        `  SA: ${m.proposal ?? ''}`,
        t('pdu.ikeKe', { ke: shortHex(m.ke ?? '') }),
        `  Nonce: ${shortHex(m.nonce ?? '')} (32 Byte)`,
        '  N(NAT_DETECTION_SOURCE_IP), N(NAT_DETECTION_DESTINATION_IP)',
        '',
        t('pdu.dhExplain'),
      ]
    : [t('pdu.ikeSk'), ...ikeAuthLines(m)];
  return {
    title: 'IKEv2',
    width: 32,
    rows: [
      [c('Initiator SPI (8 Byte)', m.spiI, 32)],
      [c('Responder SPI (8 Byte)', m.spiR, 32)],
      [c('Next Payload', init ? '33 (SA)' : '46 (SK)', 8), c('Version', '2.0', 8), c('Exchange Type', `${init ? 34 : m.exchange === 'IKE_AUTH' ? 35 : 37} (${m.exchange})`, 8), c('Flags', m.response ? 'Response' : 'Initiator', 8)],
      [c('Message ID', m.msgId, 32)],
      [c(t('pdu.length'), ikeLength(m), 32)],
    ],
    content: lines.join('\n'),
  };
}

/** Inhalt einer IKE_AUTH-Nachricht (im verschlüsselten SK-Payload) – Site-to-Site oder Einwahl mit EAP */
function ikeAuthLines(m: IkeMessage): string[] {
  const out: string[] = [];
  if (m.notify) out.push(`  N(${m.notify})`);
  if (m.del) out.push(t('pdu.ikeDelete'));
  if (m.exchange === 'INFORMATIONAL' && m.response && !m.del) out.push(t('pdu.ikeDeleteAck'));
  if (m.id) out.push(`  ${m.response ? 'IDr' : 'IDi'}: ${m.id} (${isValidIp(m.id) ? 'IPv4' : m.response ? 'FQDN' : 'RFC822 / Benutzer'})`);
  if (m.cert) out.push(t('pdu.ikeCert', { cert: m.cert }));
  if (m.auth) out.push(m.cert ? t('pdu.ikeAuthCert', { auth: shortHex(m.auth) }) : m.eap || m.cfg ? t('pdu.ikeAuthEap', { auth: shortHex(m.auth) }) : `  AUTH (Pre-Shared Key): ${shortHex(m.auth)}`);
  if (m.eap) {
    const e = m.eap;
    out.push(
      e.code === 'Request'
        ? t('pdu.eapChallenge', { c: shortHex(e.challenge ?? '') })
        : e.code === 'Response'
          ? t('pdu.eapResponse', { user: e.user ?? '', r: shortHex(e.response ?? '') })
          : e.code === 'Success'
            ? t('pdu.eapSuccess')
            : t('pdu.eapFailure'),
    );
  }
  if (m.cfg) out.push(m.cfg.type === 'CFG_REQUEST' ? t('pdu.cfgRequest') : t('pdu.cfgReply', { ip: m.cfg.ip ?? '', mask: m.cfg.mask ?? '' }));
  if (m.childSpi) out.push(t('pdu.ikeChild', { spi: m.childSpi }));
  if (m.tsLocal || m.tsRemote) out.push(`  TSi: ${m.response ? m.tsRemote : m.tsLocal} · TSr: ${m.response ? m.tsLocal : m.tsRemote}`);
  // Ohne AUTH und mit Benutzer-ID: Der Client kündigt EAP an
  if (!m.response && !m.auth && m.cfg && !m.eap) out.push(t('pdu.eapAnnounce'));
  return out;
}

function udpHeader(u: UdpDatagram, p: IpPacket, f: Frame): Header {
  return {
    title: 'UDP',
    width: 32,
    rows: [
      [c(t('pdu.srcPort'), u.srcPort, 16), c(t('pdu.dstPort'), u.dstPort, 16)],
      [c(t('pdu.length'), l4Length(p, f), 16), c(t('pdu.checksum'), '0x0000', 16)],
    ],
  };
}

function tcpHeader(seg: TcpSegment): Header {
  return {
    title: 'TCP',
    width: 32,
    rows: [
      [c(t('pdu.srcPort'), seg.srcPort, 16), c(t('pdu.dstPort'), seg.dstPort, 16)],
      [c(t('pdu.seqNo'), seg.seq, 32)],
      [c(t('pdu.ackNo'), seg.ack, 32)],
      [c('Offset', 5, 4), c('Res.', 0, 6), c('Flags', seg.flags.join(' '), 6), c(t('pdu.window'), seg.win ?? 65535, 16)],
      [c(t('pdu.checksum'), '0x0000', 16), c('Urgent-Pointer', 0, 16)],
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
  /** unterwegs (beim Absender) oder angekommen (beim Empfänger) */
  phase?: 'sending' | 'arrived';
  /** Absender, falls kein Link bekannt ist (z. B. Paket wartet auf ARP) */
  sender?: string;
}

type PduTab = 'headers' | 'osi' | 'hop' | 'filter';

/** Markierung der Teile, um die es im aktuellen Schritt geht */
type SegMark = 'new' | 'strip' | 'inspect' | 'use' | '';
const MARK_KEYS = { strip: 'pdu.markStrip', inspect: 'pdu.markInspect', use: 'pdu.markUse' } as const;
const markText = (m: Exclude<SegMark, '' | 'new'>): string => t(MARK_KEYS[m]);

type Steps = ReturnType<typeof encapsulation>;

/** Teil-Ablauf "rein" (Entkapselung von unten bis zur Entscheidung) */
interface InPart {
  frame: Frame;
  link: { from: Endpoint; to: Endpoint };
  steps: Steps;
  /** Indizes in steps, von unten nach oben */
  stages: { layer: number; i: number }[];
  texts: Map<number, InStep[]>;
  final?: InStep;
  stop: number;
}

/** Teil-Ablauf "raus" (Kapselung von oben nach unten) */
interface OutPart {
  frame: Frame;
  steps: Steps;
  role: SenderRole;
  /** Ausgangsports (bei geflutetem Frame mehrere) */
  ports: string[];
  /** Out ist die Antwort des Geräts (nicht das weitergeleitete Paket) */
  reply?: boolean;
}

/** Ablauf im OSI-Reiter: nur raus (Absender), nur rein (Ziel / verworfen) oder rein + raus (Zwischengerät) */
interface Flow {
  kind: 'encap' | 'decap' | 'through';
  device: string;
  in?: InPart;
  out?: OutPart | null;
}

/** Schwebendes, verschiebbares Popup (nicht modal) – die Simulation bleibt bedienbar. */
export class PduWindow {
  private readonly pop: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly tabsEl: HTMLElement;
  private readonly body: HTMLElement;
  private info: PduInfo | null = null;
  private tab: PduTab = 'headers';
  /** OSI-Ablauf: Anzahl der aufgedeckten Schritte (Durchschalten von Hand) */
  private shown = 0;
  /** Schichtenmodell für die Beschriftung (wird pro Browser gemerkt) */
  private model: LayerModel = PduWindow.loadModel();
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
      { class: 'pop-head', title: t('common.dragToMove') },
      this.titleEl,
      h('button', { class: 'icon-btn', title: t('common.closeEsc'), onClick: () => this.close() }, '✕'),
    );
    this.pop = h('div', { class: 'pdu-pop', role: 'dialog', hidden: true }, head, this.tabsEl, this.body);
    root.append(this.pop);
    makeResizable(this.pop);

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

  private static loadModel(): LayerModel {
    try {
      return localStorage.getItem('pv-layer-model') === 'tcpip' ? 'tcpip' : 'osi';
    } catch {
      return 'osi';
    }
  }

  private setModel(m: LayerModel): void {
    this.model = m;
    try {
      localStorage.setItem('pv-layer-model', m);
    } catch {
      /* ohne Speicher: gilt nur bis zum Neuladen */
    }
    this.render();
  }

  /** Im TCP/IP-Modell: Schichtnummern in allen Texten und Abzeichen umrechnen */
  private applyModel(root: HTMLElement): void {
    if (this.model === 'osi') return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeValue && /Schicht|[Ll]ayer/.test(n.nodeValue)) n.nodeValue = relabel(n.nodeValue, this.model);
    }
    root.querySelectorAll<HTMLElement>('.layer-badge').forEach((b) => {
      const d = /^\d$/.test(b.textContent ?? '') ? Number(b.textContent) : 0;
      if (d) b.textContent = String(layerLabel(d, this.model).num);
    });
  }

  isOpen(): boolean {
    return this.info !== null;
  }

  /** Öffnet das Popup; mit `at` neben dieser Bildschirmposition (z. B. dem angeklickten Paket). */
  open(info: PduInfo, at?: { x: number; y: number }): void {
    const wasOpen = this.isOpen();
    if (this.info?.frame !== info.frame || this.info?.phase !== info.phase) this.shown = 0;
    this.info = info;
    this.pop.hidden = false;
    this.app.notePacketView(info);
    this.render();
    if (at) this.place(at.x + 18, at.y - 40, true);
    else if (!wasOpen) this.place(window.innerWidth / 2 - (this.pop.offsetWidth * zoomOf(this.pop)) / 2, 80, true);
  }

  /** Von der Simulation aufgerufen: Ist das angezeigte Paket gerade angekommen? → Sicht beim Empfänger */
  delivered(due: { frame: Frame; from: Endpoint; to: Endpoint; sentAt: number }[]): void {
    const info = this.info;
    if (!info || info.phase === 'arrived') return;
    const d = due.find((x) => x.frame === info.frame);
    if (!d) return;
    this.open({
      frame: d.frame,
      title: t('pdu.arrived', { from: this.deviceName(d.from.device), to: this.deviceName(d.to.device) }),
      link: { from: d.from, to: d.to },
      sentAt: d.sentAt,
      phase: 'arrived',
    });
  }

  close(): void {
    this.info = null;
    this.pop.hidden = true;
  }

  /**
   * Positioniert das Popup und hält es im sichtbaren Bereich. Beim Verschieben darf es unten
   * hinausragen (Titelleiste bleibt greifbar), mit `whole` liegt es – wenn es passt – ganz im Bild.
   */
  private place(x: number, y: number, whole = false): void {
    // Bildschirmpixel; das Popup kann gezoomt sein (Fenstergröße), dann zählen left/top mal Zoom
    const z = zoomOf(this.pop);
    const w = this.pop.offsetWidth * z;
    const hgt = this.pop.offsetHeight * z;
    const nx = Math.max(4, Math.min(window.innerWidth - w - 4, x));
    const ny = Math.max(4, Math.min(window.innerHeight - (whole ? hgt : Math.min(hgt, 120)) - 4, y));
    this.pop.style.left = `${nx / z}px`;
    this.pop.style.top = `${ny / z}px`;
  }

  private deviceName(id: string): string {
    return this.app.topo.devices.find((d) => d.id === id)?.name ?? '?';
  }

  private portName(device: string, port: number): string {
    return this.app.topo.devices.find((d) => d.id === device)?.ports[port]?.name ?? '?';
  }

  private prevHop(info: PduInfo): LogEntry | null {
    if (!info.link || info.sentAt === undefined) return null;
    return previousHop(this.app.engine.log, info.frame, info.link, info.sentAt);
  }

  // ---------- Ablauf bestimmen ----------

  private inPart(frame: Frame, link: { from: Endpoint; to: Endpoint }): InPart {
    const steps = encapsulation(frame, 'origin');
    const ins = inbound(this.app.topo, this.app.engine, frame, link.to);
    const final = ins[ins.length - 1];
    const stop = final?.layer ?? 1;
    const stages = steps
      .map((s, i) => ({ layer: s.layer, i }))
      .filter((s) => s.layer <= stop)
      .sort((a, b) => a.layer - b.layer);
    // Texte je Stufe: Schichten ohne eigene Zeile wandern zur nächstniedrigeren Stufe
    const texts = new Map<number, InStep[]>();
    for (const st of ins) {
      const target = [...stages].reverse().find((s) => s.layer <= st.layer) ?? stages[0];
      if (target) texts.set(target.i, [...(texts.get(target.i) ?? []), st]);
    }
    return { frame, link, steps, stages, texts, final, stop };
  }

  /** Den weitergeleiteten Frame suchen, der das Gerät nach dem Empfang wieder verlassen hat (oder gleich verlässt) */
  private outgoing(device: string, inFrame: Frame, arrivedAt: number, reply = false): OutPart | null {
    const match = (x: Frame) => (reply ? isResponse(inFrame, x) : samePacket(inFrame, x));
    const e = this.app.engine;
    type Cand = { frame: Frame; port: number; sentAt: number };
    const cands: Cand[] = [];
    for (const x of e.log) {
      if (x.frame && x.link && x.link.from.device === device && x.time - 1 >= arrivedAt && match(x.frame)) {
        cands.push({ frame: x.frame, port: x.link.from.port, sentAt: x.time - 1 });
      }
    }
    for (const d of e.inFlight()) {
      if (d.from.device === device && d.sentAt >= arrivedAt && match(d.frame)) cands.push({ frame: d.frame, port: d.from.port, sentAt: d.sentAt });
    }
    const dev = e.device(device);
    if (!cands.length && dev instanceof L3Device) {
      for (const w of dev.waiting()) {
        const frame: Frame = { src: dev.cfg.ports[w.port]?.mac ?? '?', dst: t('pdu.arpPending'), payload: w.packet };
        if (match(frame)) cands.push({ frame, port: w.port, sentAt: Infinity });
      }
    }
    if (!cands.length) return null;
    const first = Math.min(...cands.map((c) => c.sentAt));
    const now = cands.filter((c) => c.sentAt === first);
    const cfg = this.app.topo.devices.find((d) => d.id === device);
    // Ein VPN-Router packt das Paket in ESP: er erzeugt ein neues (äußeres) Paket
    const tunneled = isEsp(now[0].frame) && !isEsp(inFrame);
    const kind = this.actsAs(device, now[0].frame) ?? cfg?.type;
    const role: SenderRole = reply || tunneled ? 'origin' : kind === 'switch' || kind === 'ap' ? 'switch' : kind === 'hub' ? 'hub' : 'router';
    return {
      reply,
      frame: now[0].frame,
      steps: encapsulation(now[0].frame, role),
      role,
      ports: [...new Set(now.map((c) => this.portName(device, c.port)))],
    };
  }

  private flow(info: PduInfo): Flow | null {
    if (info.phase === 'arrived') {
      if (!info.link) return null;
      const inp = this.inPart(info.frame, info.link);
      const device = info.link.to.device;
      if (inp.final?.verdict === 'forward') {
        return { kind: 'through', device, in: inp, out: this.outgoing(device, info.frame, (info.sentAt ?? 0) + 1) };
      }
      if (inp.final?.verdict === 'deliver') {
        const answer = this.outgoing(device, info.frame, (info.sentAt ?? 0) + 1, true);
        if (answer) return { kind: 'through', device, in: inp, out: answer };
      }
      return { kind: 'decap', device, in: inp };
    }
    const device = info.link?.from.device ?? info.sender ?? '';
    const prev = this.prevHop(info);
    const role = this.senderRole(info, prev);
    const out: OutPart = {
      frame: info.frame,
      steps: encapsulation(info.frame, role),
      role,
      ports: info.link ? [this.portName(device, info.link.from.port)] : [],
    };
    // Auch ein ESP-Paket des VPN-Routers hat einen Vorgänger: das LAN-Paket, das er eingepackt hat
    if ((role !== 'origin' || (prev && isEsp(info.frame))) && prev?.frame && prev.link) {
      return { kind: 'through', device, in: this.inPart(prev.frame, prev.link), out };
    }
    // Antwort auf ein empfangenes Paket? Dann In (die Anfrage) + Out (diese Antwort)
    if (info.link && info.sentAt !== undefined) {
      const log = this.app.engine.log;
      for (let i = log.length - 1; i >= 0; i--) {
        const e = log[i];
        if (!e.frame || !e.link || e.link.to.device !== device || e.time > info.sentAt) continue;
        if (isResponse(e.frame, info.frame)) return { kind: 'through', device, in: this.inPart(e.frame, e.link), out: { ...out, reply: true } };
      }
    }
    return { kind: 'encap', device, out };
  }

  /**
   * Ein Layer-3-Switch arbeitet je nach Frame als Switch (nur weitergereicht) oder als Router
   * (Absender ist seine VLAN-Schnittstelle bzw. ein gerouteter Port). Sonst undefined = Gerätetyp.
   */
  private actsAs(device: string, frame: Frame): 'switch' | 'router' | undefined {
    const dev = this.app.engine.device(device);
    if (!(dev instanceof L3SwitchDevice)) return undefined;
    return dev.ownsMac(frame.src) ? 'router' : 'switch';
  }

  private senderRole(info: PduInfo, prev: LogEntry | null): SenderRole {
    const id = info.link?.from.device ?? info.sender;
    const cfg = this.app.topo.devices.find((d) => d.id === id);
    const kind = (id && this.actsAs(id, info.frame)) || cfg?.type;
    if (kind === 'switch' || kind === 'ap') return 'switch';
    if (cfg?.type === 'hub') return 'hub';
    // Neues äußeres Paket (Tunnelende) – außer ein Router dazwischen übersetzt es nur per NAT (kam schon als ESP an)
    if (isEsp(info.frame) && cfg?.type === 'router' && !(prev?.frame && isEsp(prev.frame))) return 'origin';
    if (prev) return 'router';
    // Paket wartet am Router (ARP) oder Vorgänger nicht mehr im Protokoll: fremde Quell-IP = weitergeleitet
    const p = info.frame.payload;
    const dev = id ? this.app.engine.device(id) : undefined;
    if ((kind === 'router' || kind === 'internet') && dev instanceof L3Device && (p.kind === 'IPv4' || p.kind === 'IPv6')) {
      const own = p.kind === 'IPv4' ? dev.isLocalIp(p.src) : dev.isLocalIp6(p.src);
      if (!own) return 'router';
    }
    return 'origin';
  }

  private static total(f: Flow): number {
    return (f.in?.stages.length ?? 0) + (f.out?.steps.length ?? 0);
  }

  // ---------- Darstellung ----------

  private render(): void {
    const info = this.info;
    if (!info) return;
    this.titleEl.textContent = `PDU – ${info.title}`;
    const prev = this.prevHop(info);
    const flow = this.flow(info);
    const osiLabel = !flow ? null : flow.kind === 'encap' ? t('pdu.osiEncap') : flow.kind === 'decap' ? t('pdu.osiDecap') : t('pdu.osiInOut');
    const tabs: [PduTab, string][] = [
      ['headers', t('pdu.tabHeaders')],
      ...(osiLabel ? ([['osi', osiLabel]] as [PduTab, string][]) : []),
      ...(prev ? ([['hop', t('pdu.tabHop')]] as [PduTab, string][]) : []),
      ...(this.macFilterOf(info) ? ([['filter', t('pdu.tabFilter')]] as [PduTab, string][]) : []),
    ];
    if (!tabs.some(([id]) => id === this.tab)) this.tab = 'headers';
    this.tabsEl.replaceChildren(
      ...tabs.map(([id, label]) =>
        h(
          'button',
          {
            class: id === this.tab ? 'active' : '',
            onClick: () => {
              if (this.tab === id) return;
              this.tab = id;
              this.render();
            },
          },
          label,
        ),
      ),
    );
    const content =
      this.tab === 'headers'
        ? this.renderHeaders(info.frame)
        : this.tab === 'osi' && flow
          ? this.renderFlow(flow)
          : this.tab === 'filter'
            ? this.renderFilter(info)
            : this.renderHop(info, prev);
    this.body.replaceChildren(...content.filter((x): x is HTMLElement => x !== null));
    this.applyModel(this.body);
    // In/Out nebeneinander braucht Platz: Popup breiter machen
    const wide = this.tab === 'osi' && flow?.kind === 'through' && !!flow.out;
    if (this.pop.classList.toggle('wide', wide) !== this.pop.classList.contains('was-wide')) {
      this.pop.classList.toggle('was-wide', wide);
      const r = this.pop.getBoundingClientRect();
      this.place(r.left, r.top); // nach dem Verbreitern im sichtbaren Bereich halten
    }
  }

  private renderHeaders(f: Frame): HTMLElement[] {
    const all = headers(f);
    const section = (hd: Header) =>
        h(
          'section',
          { class: 'pdu-header' },
          h('h3', {}, hd.title, hd.width ? h('span', { class: 'muted' }, t('pdu.rowsOf', { bits: hd.width })) : null),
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
                        { class: 'pdu-cell', style: `flex: ${cell.bits} 1 0`, title: t('pdu.cellBits', { label: cell.label, bits: cell.bits }) },
                        h('span', { class: 'pdu-label' }, cell.label),
                        h('span', { class: 'pdu-value' }, cell.value),
                      ),
                    ),
                  ),
                ),
              )
            : null,
          hd.content ? h('pre', { class: 'pdu-content' }, hd.content) : null,
        );
    // Verschlüsselter Inhalt (ESP): nur auf Wunsch entschlüsselt zeigen – ein Lauscher sähe ihn nicht
    const out: HTMLElement[] = [h('p', { class: 'muted' }, summarize(f))];
    let secret: HTMLElement | null = null;
    for (const hd of all) {
      if (hd.decrypted) {
        if (!secret) {
          secret = h('details', { class: 'pdu-secret' }, h('summary', {}, t('pdu.showDecrypted')));
          out.push(secret);
        }
        secret.append(section(hd));
      } else {
        out.push(section(hd));
      }
    }
    out.push(h('p', { class: 'muted' }, t('pdu.simplified')));
    return out;
  }

  /** Steuerung: von Hand durchschalten */
  private controls(total: number): HTMLElement {
    const go = (n: number) => {
      this.shown = Math.max(0, Math.min(total, n));
      this.render();
    };
    return h(
      'div',
      { class: 'encap-controls' },
      h('button', { title: t('pdu.fromStart'), disabled: this.shown === 0, onClick: () => go(0) }, t('pdu.restart')),
      h('button', { disabled: this.shown === 0, onClick: () => go(this.shown - 1) }, t('pdu.back')),
      h('button', { class: 'primary', disabled: this.shown >= total, onClick: () => go(this.shown + 1) }, t('pdu.step')),
      h('button', { disabled: this.shown >= total, onClick: () => go(total) }, t('pdu.all')),
      h('span', { class: 'muted encap-progress' }, t('pdu.stepOf', { n: this.shown, total })),
      h(
        'span',
        { class: 'seg-toggle', title: t('pdu.modelTitle') },
        ...(['osi', 'tcpip'] as LayerModel[]).map((m) =>
          h('button', { class: m === this.model ? 'active' : '', onClick: () => this.setModel(m) }, m === 'osi' ? 'OSI (7)' : 'TCP/IP (4)'),
        ),
      ),
    );
  }

  /** Raster: eine Zeile je Schicht (oben 7, unten 1), Spalten = Teile auf dem Kabel */
  private staircase(steps: Steps, visible: (i: number) => boolean, mark: (i: number) => SegMark, rowClass: (i: number) => string = () => ''): HTMLElement {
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
          h('b', {}, String(layerLabel(st.layer, this.model).num)),
          ` ${layerLabel(st.layer, this.model).name}`,
          h('span', { class: 'encap-pdu' }, vis ? st.pdu : ''),
        ),
      );
      if (!vis) {
        const sealed = rowClass(i).includes('sealed');
        grid.append(h('div', { class: 'encap-empty', style: `grid-row: ${row}; grid-column: 2 / span ${order.length}` }, sealed ? t('pdu.sealed') : ''));
        return;
      }
      if (st.layer === 1) {
        grid.append(h('div', { class: 'encap-seg l1 bits', style: `grid-row: ${row}; grid-column: 2 / span ${order.length}` }, '10101010 … 10101011 | 0110 1001 0011 1100 0101 …'));
        return;
      }
      const m = mark(i);
      for (const sg of segmentsAfter(steps, i)) grid.append(this.segCell(sg, st, m, `grid-row: ${row}; grid-column: ${order.indexOf(sg) + 2}`));
    });
    return grid;
  }

  /** Ein Teil (Header, Daten, FCS) als Block */
  private segCell(sg: Segment, st: Steps[number], m: SegMark, style: string): HTMLElement {
    // 'wird geprüft': nur der gelesene Header (erster Teil) und ggf. die Prüfsumme
    const own = st.add.includes(sg) && !sg.kept && (m !== 'inspect' || sg === st.add[0] || !!sg.trailer);
    return h(
      'div',
      { class: `encap-seg l${sg.layer}${own && m ? ` ${m}` : ''}${sg.kept ? ' kept' : ''}${sg.full ? ' full' : ''}`, style, title: `${sg.label}: ${sg.detail}` },
      h('span', { class: 'encap-seg-label' }, sg.label),
      h('span', { class: 'encap-seg-detail' }, sg.detail),
      own && m && m !== 'new' ? h('span', { class: 'encap-seg-action' }, markText(m)) : null,
    );
  }

  /**
   * In und Out nebeneinander (U-Form): links In von unten nach oben, Mitte die Schichten, rechts Out von oben nach unten.
   * Die Zeilen sind nach Schichten ausgerichtet.
   */
  private inOutGrid(p: InPart, o: OutPart, shown: number, inActive: boolean, inHead: [string, string], outHead: [string, string]): HTMLElement {
    const inSteps = p.stages.length;
    const nShownIn = Math.min(shown, inSteps);
    const nShownOut = Math.max(0, shown - inSteps);
    const inVisible = new Set(p.stages.slice(0, nShownIn).map((s) => s.i));
    const inCurrent = nShownIn > 0 ? p.stages[nShownIn - 1].i : -1;
    const inDone = nShownIn >= inSteps;
    const verdict = p.final?.verdict ?? 'deliver';
    const inOrder = segmentsAfter(p.steps, p.steps.length - 1);
    const outOrder = segmentsAfter(o.steps, o.steps.length - 1);
    const nIn = Math.max(1, inOrder.length);
    const nOut = Math.max(1, outOrder.length);
    const mid = nIn + 1;
    const layers = [...new Set([...p.steps.map((s) => s.layer), ...o.steps.map((s) => s.layer)])].sort((a, b) => b - a);
    const grid = h('div', { class: 'inout-grid', style: `grid-template-columns: repeat(${nIn}, auto) 112px repeat(${nOut}, auto)` });
    grid.append(
      h('div', { class: `inout-head${inActive ? ' active' : ''}`, style: `grid-row: 1; grid-column: 1 / span ${nIn}` }, h('b', {}, inHead[0]), h('span', { class: 'muted' }, ` – ${inHead[1]}`)),
      h('div', { class: 'inout-head mid', style: `grid-row: 1; grid-column: ${mid}` }, t('pdu.layer')),
      h('div', { class: `inout-head${inActive ? '' : ' active'}`, style: `grid-row: 1; grid-column: ${mid + 1} / span ${nOut}` }, h('b', {}, outHead[0]), h('span', { class: 'muted' }, ` – ${outHead[1]}`)),
    );
    const bits = '1010 … 1011 | 0110 1001 0011 …';
    layers.forEach((layer, r) => {
      const row = r + 2;
      grid.append(h('div', { class: `inout-label l${layer}`, style: `grid-row: ${row}; grid-column: ${mid}` }, h('b', {}, String(layerLabel(layer, this.model).num)), ` ${layerLabel(layer, this.model).name}`));
      // In (links)
      const ii = p.steps.findIndex((s) => s.layer === layer);
      if (ii >= 0) {
        const span = `grid-row: ${row}; grid-column: 1 / span ${nIn}`;
        if (!inVisible.has(ii)) {
          grid.append(h('div', { class: 'encap-empty', style: span }, inDone && layer > p.stop ? t('pdu.sealed') : ''));
        } else if (layer === 1) {
          grid.append(h('div', { class: 'encap-seg l1 bits', style: span }, bits));
        } else {
          const m: SegMark = !inActive || ii !== inCurrent ? '' : layer < p.stop ? 'strip' : verdict === 'deliver' ? 'use' : 'inspect';
          for (const sg of segmentsAfter(p.steps, ii)) grid.append(this.segCell(sg, p.steps[ii], m, `grid-row: ${row}; grid-column: ${inOrder.indexOf(sg) + 1}`));
        }
      }
      // Out (rechts)
      const oi = o.steps.findIndex((s) => s.layer === layer);
      if (oi >= 0) {
        const span = `grid-row: ${row}; grid-column: ${mid + 1} / span ${nOut}`;
        if (oi >= nShownOut) {
          grid.append(h('div', { class: 'encap-empty', style: span }));
        } else if (layer === 1) {
          grid.append(h('div', { class: 'encap-seg l1 bits', style: span }, bits));
        } else {
          const m: SegMark = !inActive && oi === nShownOut - 1 ? 'new' : '';
          for (const sg of segmentsAfter(o.steps, oi)) grid.append(this.segCell(sg, o.steps[oi], m, `grid-row: ${row}; grid-column: ${mid + 1 + outOrder.indexOf(sg)}`));
        }
      }
    });
    return grid;
  }

  /** Rein: von unten nach oben bis zur Entscheidung; n = Anzahl aufgedeckter Stufen */
  private renderIn(p: InPart, n: number, active = true): { grid: HTMLElement; note: HTMLElement | null } {
    const shown = Math.min(n, p.stages.length);
    const visibleIdx = new Set(p.stages.slice(0, shown).map((s) => s.i));
    const currentIdx = shown > 0 ? p.stages[shown - 1].i : -1;
    const done = shown >= p.stages.length;
    const verdict = p.final?.verdict ?? 'deliver';
    const grid = this.staircase(
      p.steps,
      (i) => visibleIdx.has(i),
      (i) => (!active || i !== currentIdx ? '' : p.steps[i].layer < p.stop ? 'strip' : verdict === 'deliver' ? 'use' : 'inspect'),
      (i) => (done && p.steps[i].layer > p.stop ? 'sealed' : ''),
    );
    const note =
      currentIdx >= 0
        ? h(
            'div',
            { class: `encap-note l${p.steps[currentIdx].layer}` },
            h('b', {}, t('pdu.noteHead', { layer: p.steps[currentIdx].layer, name: layerLabel(p.steps[currentIdx].layer, this.model).name })),
            ...(p.texts.get(currentIdx) ?? []).map((st) => h('div', {}, st.text)),
          )
        : null;
    return { grid, note };
  }

  /** Raus: von oben nach unten; n = Anzahl aufgedeckter Schritte */
  private renderOut(p: OutPart, n: number): { grid: HTMLElement; note: HTMLElement | null } {
    const shown = Math.min(n, p.steps.length);
    const grid = this.staircase(
      p.steps,
      (i) => i < shown,
      (i) => (i === shown - 1 ? 'new' : ''),
    );
    const cur = shown > 0 ? p.steps[shown - 1] : null;
    const note = cur ? h('div', { class: `encap-note l${cur.layer}` }, h('b', {}, t('pdu.noteHead', { layer: cur.layer, name: cur.pdu })), cur.note) : null;
    return { grid, note };
  }

  private renderFlow(f: Flow): (HTMLElement | null)[] {
    const total = PduWindow.total(f);
    const shown = Math.min(this.shown, total);
    const done = shown >= total;
    const cfg = this.app.topo.devices.find((d) => d.id === f.device);
    const who = cfg ? `${cfg.name} (${DEVICE_LABELS[cfg.type]})` : t('pdu.theDevice');
    const out: (HTMLElement | null)[] = [];

    if (f.kind === 'encap' && f.out) {
      const role = f.out.role;
      out.push(
        h(
          'p',
          {},
          role === 'origin' ? t('pdu.creates', { who }) : t('pdu.passes', { who }),
        ),
        this.controls(total),
      );
      const r = this.renderOut(f.out, shown);
      out.push(r.grid, r.note ?? h('div', { class: 'encap-note l1' }, t('pdu.nothingYet')));
      if (done) out.push(h('div', { class: 'verdict up' }, t('pdu.packedDone', { ports: f.out.ports.length ? t('pdu.portsSuffix', { ports: f.out.ports.join(', ') }) : '' })));
      return out;
    }

    if (f.kind === 'decap' && f.in) {
      const p = f.in;
      out.push(h('p', {}, t('pdu.unpacks', { who })), this.controls(total));
      const r = this.renderIn(p, shown);
      out.push(r.grid, r.note ?? h('div', { class: 'encap-note l1' }, t('pdu.bitsArrive')));
      if (done) out.push(this.verdictBox(p));
      return out;
    }

    // In/Out: Zwischengerät (auspacken bis zur Entscheidung, wieder einpacken) oder Endgerät (Anfrage rein, Antwort raus)
    const p = f.in!;
    const inSteps = p.stages.length;
    const inPort = this.portName(p.link.to.device, p.link.to.port);
    const isReply = !!f.out?.reply;
    const inActive = shown <= inSteps;
    out.push(
      h(
        'p',
        {},
        isReply
          ? t('pdu.answers1', { who, stop: p.stop })
          : f.out && isEsp(f.out.frame) && !isEsp(p.frame)
            ? t('pdu.vpnEncrypts', { who })
            : isEsp(p.frame) && f.out && !isEsp(f.out.frame)
              ? t('pdu.vpnDecrypts', { who })
              : t('pdu.forwards', { who, stop: p.stop }),
      ),
      this.controls(total),
    );
    if (f.out) {
      const outPorts = f.out.ports.join(', ');
      const outSub = isReply ? t('pdu.outReply') : f.out.ports.length > 1 ? t('pdu.outFlood') : t('pdu.outRepack');
      out.push(
        this.inOutGrid(p, f.out, shown, inActive, [t('pdu.inVia', { port: inPort }), isReply ? t('pdu.unpackRequest') : t('pdu.unpackTo', { stop: p.stop })], [t('pdu.outVia', { ports: outPorts }), outSub]),
      );
      const note = inActive ? this.renderIn(p, shown).note : this.renderOut(f.out, shown - inSteps).note;
      out.push(note ?? h('div', { class: 'encap-note l1' }, t('pdu.bitsArrive')));
      if (done) {
        out.push(
          isReply
            ? h('div', { class: 'verdict deliver' }, t('pdu.answeredBack', { summary: summarize(f.out.frame), ports: outPorts }))
            : h('div', { class: 'verdict forward' }, t('pdu.forwardedVia', { in: inPort, out: outPorts })),
        );
      }
    } else {
      out.push(h('h3', { class: 'flow-head' }, t('pdu.inVia', { port: inPort }), h('span', { class: 'muted' }, t('pdu.unpackToDash', { stop: p.stop }))));
      const rin = this.renderIn(p, shown);
      out.push(rin.grid, rin.note);
      out.push(h('p', { class: 'muted' }, t('pdu.notYetOut')));
      if (done) out.push(this.verdictBox(p));
    }
    return out;
  }

  private verdictBox(p: InPart): HTMLElement {
    const verdict = p.final?.verdict ?? 'deliver';
    const text =
      verdict === 'drop'
        ? t('pdu.droppedAt', { stop: p.stop })
        : verdict === 'forward'
          ? t('pdu.forwardedSealed', { stop: p.stop })
          : t('pdu.delivered', { stop: p.stop });
    return h('div', { class: `verdict ${verdict}` }, text);
  }

  // ---------- Vergleich mit dem vorigen Hop ----------

  /**
   * MAC-Filter (Whitelist) der empfangenden Netzwerkkarte bei IPv6: Welche Ziel-MACs nimmt sie an?
   * Nur für IPv6-Pakete, die bei einem Gerät mit IP-Adresse ankommen (nicht an Switch-Ports).
   */
  private macFilterOf(info: PduInfo): { name: string; port: string; list: MacFilterEntry[] } | null {
    const to = info.link?.to;
    if (!to || !this.app.topo.ipv6 || info.frame.payload.kind !== 'IPv6') return null;
    const dev = this.app.engine.device(to.device);
    if (!(dev instanceof L3Device)) return null;
    if (dev instanceof L3SwitchDevice && dev.fabric.isL2(to.port)) return null;
    const cfg = this.app.topo.devices.find((d) => d.id === to.device);
    // Getaggte Frames gehören zum Subinterface mit dieser VLAN-ID
    const vlan = info.frame.vlan;
    const port = vlan === undefined ? to.port : (cfg?.ports.findIndex((p) => p.parent === to.port && p.vlan === vlan) ?? -1);
    if (port < 0) return null;
    return { name: cfg?.name ?? '?', port: cfg?.ports[port]?.name ?? '?', list: dev.macFilter6(port) };
  }

  private renderFilter(info: PduInfo): (HTMLElement | null)[] {
    const filter = this.macFilterOf(info);
    if (!filter) return [];
    const dst = info.frame.dst.toUpperCase();
    const hit = filter.list.find((x) => x.mac === dst);
    const what = (x: MacFilterEntry) =>
      x.kind === 'solicited'
        ? t('pdu.filterSolicited', { group: x.group ?? '', addrs: (x.addrs ?? []).join(', ') })
        : x.kind === 'own'
          ? t('pdu.filterOwn')
          : x.kind === 'broadcast'
            ? t('pdu.filterBroadcast')
            : t(`pdu.filter_${x.kind}` as 'pdu.filter_allNodes', { group: x.group ?? '' });
    return [
      h('p', {}, t('pdu.filterIntro', { name: filter.name, port: filter.port })),
      h(
        'table',
        { class: 'tbl mac-filter' },
        h('thead', {}, h('tr', {}, h('th', {}, t('pdu.filterColMac')), h('th', {}, t('pdu.filterColWhat')))),
        h(
          'tbody',
          {},
          ...filter.list.map((x) =>
            h('tr', { class: x === hit ? 'match' : '' }, h('td', { class: 'mono' }, x === hit ? `✓ ${x.mac}` : x.mac), h('td', {}, what(x))),
          ),
        ),
      ),
      h('p', { class: hit ? 'filter-verdict ok' : 'filter-verdict miss' }, hit ? t('pdu.filterHit', { mac: dst }) : t('pdu.filterMiss', { mac: dst })),
      h('p', { class: 'muted' }, t('pdu.filterNow')),
    ];
  }

  private renderHop(info: PduInfo, prev: LogEntry | null): (HTMLElement | null)[] {
    if (!prev?.frame || !prev.link || !info.link) return [];
    const sender = this.app.topo.devices.find((d) => d.id === info.link?.from.device);
    const senderKind = this.actsAs(info.link.from.device, info.frame) ?? sender?.type ?? '';
    // Verglichen wird, was wirklich auf dem Kabel ist – am Tunnelende also äußerer gegen inneren IP-Header
    const changes = hopChanges(prev.frame, info.frame, senderKind);
    const any = changes.some((c) => c.changed);
    const before = `${this.deviceName(prev.link.from.device)} → ${this.deviceName(prev.link.to.device)}`;
    const now = `${this.deviceName(info.link.from.device)} → ${this.deviceName(info.link.to.device)}`;
    const summary =
      senderKind === 'hub'
        ? t('pdu.hubSummary')
        : senderKind === 'switch' || senderKind === 'ap'
        ? any
          ? t('pdu.switchVlan')
          : t('pdu.switchSame')
        : t('pdu.routerSummary');
    // VPN: Das verglichene innere Paket steckt jetzt verschlüsselt in einem neuen äußeren (oder wurde ausgepackt)
    const outer = (f: Frame) => (f.payload.kind === 'IPv4' && frameEsp(f) ? f.payload : null);
    const wrapped = outer(info.frame);
    const unwrapped = outer(prev.frame);
    const vpn = wrapped && !unwrapped
      ? t('pdu.vpnWrapped', { src: wrapped.src, dst: wrapped.dst })
      : unwrapped && !wrapped
        ? t('pdu.vpnUnwrapped', { src: unwrapped.src, dst: unwrapped.dst })
        : '';
    return [
      h('p', {}, t('pdu.compare', { name: sender?.name ?? t('pdu.middleDevice') })),
      vpn ? h('p', { class: 'hint' }, `🔒 ${vpn}`) : null,
      h(
        'table',
        { class: 'tbl hop-diff' },
        h('thead', {}, h('tr', {}, h('th', {}, t('pdu.colField')), h('th', {}, t('pdu.before', { hop: before })), h('th', {}, t('pdu.now', { hop: now })))),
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
      h('p', { class: 'muted' }, vpn ? t('pdu.vpnSummary') : summary),
    ];
  }
}

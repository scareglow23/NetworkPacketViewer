// Vereinfachte Paketformate (Ethernet, ARP, IPv4, ICMP, UDP, DHCP, DNS, TCP, HTTP)
// sowie Beschreibungen für Ereignisliste und Paket-Detailansicht.
import { BROADCAST_MAC, isValidMask, prefixLength } from './addr';

const maskBits = (mask: string): string => (isValidMask(mask) ? String(prefixLength(mask)) : mask);
import { t, tDyn } from '../i18n';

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

export type DhcpOp = 'DISCOVER' | 'OFFER' | 'REQUEST' | 'ACK' | 'NAK' | 'DECLINE' | 'RELEASE';

export interface DhcpMessage {
  kind: 'DHCP';
  op: DhcpOp;
  xid: number;
  clientMac: string;
  /** CIADDR: eigene Adresse des Clients beim Erneuern (Renew/Rebind) und bei RELEASE */
  clientIp?: string;
  /** YIADDR (Antworten) bzw. gewünschte Adresse, Option 50 (REQUEST) */
  yourIp?: string;
  serverIp?: string;
  mask?: string;
  gateway?: string;
  dns?: string;
  /** GIADDR: Adresse des DHCP-Relays (Router-Schnittstelle im Netz des Clients) */
  relayIp?: string;
  hops?: number;
  /** Option 51: Lease-Dauer in Sekunden (OFFER/ACK) */
  leaseTime?: number;
}

export interface DnsMessage {
  kind: 'DNS';
  id: number;
  name: string;
  /** Abfragetyp: A (IPv4, Standard) oder AAAA (IPv6) */
  qtype?: 'A' | 'AAAA';
  response: boolean;
  answer?: string | null;
  /** Antwort über CNAME: die Kette der kanonischen Namen (Alias → … → Name mit Adresse) */
  cname?: string[];
  /** Recursion Desired: Clients wollen eine fertige Antwort; ein iterativer Resolver fragt ohne (rd: false) */
  rd?: boolean;
  /** Authoritative Answer: die Antwort kommt vom zuständigen Server */
  aa?: boolean;
  /** Name existiert nicht (bzw. der Server kennt ihn nicht und verweist nicht weiter) */
  nxdomain?: boolean;
  /** Verweis (Referral): zuständige Nameserver der nächsten Zone */
  authority?: { zone: string; ns: string }[];
  /** Adressen der Nameserver aus dem Verweis (Glue) */
  additional?: { name: string; ip: string }[];
}

export type Dhcp6Op = 'SOLICIT' | 'ADVERTISE' | 'REQUEST' | 'REPLY' | 'INFORMATION-REQUEST';

/** DHCPv6 (vereinfacht): stateful = Adresse + DNS, stateless = nur DNS */
export interface Dhcp6Message {
  kind: 'DHCPv6';
  op: Dhcp6Op;
  xid: number;
  /** Client-Kennung (DUID, hier aus der MAC) */
  clientMac: string;
  /** Vergebene Adresse (IA_NA) */
  address?: string;
  prefixLen?: number;
  dns?: string;
  /** Server-Kennung (Adresse des Servers) */
  serverId?: string;
}

/** Ein Eintrag in einer RIP-Nachricht: Netz und Entfernung in Hops (16 = unerreichbar) */
export interface RipEntry {
  network: string;
  mask: string;
  metric: number;
}

/** RIP Version 2 (vereinfacht): Router teilen ihren Nachbarn mit, welche Netze sie wie weit entfernt erreichen */
export interface RipMessage {
  kind: 'RIP';
  command: 'response';
  routes: RipEntry[];
}

/** RIPv2 sendet an die Multicast-Gruppe 224.0.0.9 (alle RIP-Router), UDP-Port 520 */
export const RIP_IP = '224.0.0.9';
export const RIP_MAC = '01:00:5E:00:00:09';
export const RIP_PORT = 520;
export const RIP_INFINITY = 16;

// ---------- VPN: IKEv2 und IPsec ESP (Tunnelmodus) ----------

/** IKEv2-Port (UDP 500) */
export const IKE_PORT = 500;
/** NAT-Traversal (RFC 3948): Liegt ein NAT dazwischen, laufen IKE und ESP über UDP 4500 */
export const NATT_PORT = 4500;
/** Fehlermeldungen (Notify) im IKE_AUTH */
export type IkeNotify = 'AUTHENTICATION_FAILED' | 'TS_UNACCEPTABLE' | 'INTERNAL_ADDRESS_FAILURE';

/** EAP im IKE_AUTH (End-to-Site): Benutzer-Anmeldung per EAP-MSCHAPv2 */
export interface EapPayload {
  code: 'Request' | 'Response' | 'Success' | 'Failure';
  /** Request: Zufalls-Challenge des Servers */
  challenge?: string;
  /** Response: Benutzername und Antwort (aus Passwort und Challenge berechnet – das Passwort selbst geht nie übers Netz) */
  user?: string;
  response?: string;
}

/** Configuration Payload (End-to-Site): Client fragt nach einer Adresse, das Gateway teilt sie zu */
export interface CfgPayload {
  type: 'CFG_REQUEST' | 'CFG_REPLY';
  /** INTERNAL_IP4_ADDRESS / INTERNAL_IP4_NETMASK (nur in der Antwort) */
  ip?: string;
  mask?: string;
}

/**
 * IKEv2 (RFC 7296), Schlüsselaustausch für den IPsec-Tunnel in 4 Nachrichten:
 * IKE_SA_INIT (Verfahren, Diffie-Hellman, Nonces) und IKE_AUTH (verschlüsselt: Identität, AUTH, Netze, Child SA).
 */
export interface IkeMessage {
  kind: 'IKE';
  /** INFORMATIONAL: z. B. Abbau der Verbindung (Delete) */
  exchange: 'IKE_SA_INIT' | 'IKE_AUTH' | 'INFORMATIONAL';
  response: boolean;
  /** SPIs der IKE SA (je 8 Byte, hex) */
  spiI: string;
  spiR: string;
  msgId: number;
  /** IKE_SA_INIT: Verfahren (Verschlüsselung / PRF / DH-Gruppe) */
  proposal?: string;
  /** IKE_SA_INIT: öffentlicher Diffie-Hellman-Wert (hex, 256 Byte bei Gruppe 14) */
  ke?: string;
  /** IKE_SA_INIT: Zufallszahl (Nonce, hex) */
  nonce?: string;
  /** IKE_AUTH: Identität (WAN-Adresse) */
  id?: string;
  /** IKE_AUTH: Authentifizierung über den gemeinsamen Schlüssel (PSK) */
  auth?: string;
  /** IKE_AUTH: Traffic Selectors – welche Netze durch den Tunnel dürfen */
  tsLocal?: string;
  tsRemote?: string;
  /** IKE_AUTH: SPI der Child SA (ESP) des Absenders */
  childSpi?: string;
  /** IKE_AUTH-Antwort: Fehler */
  notify?: IkeNotify;
  /**
   * IKE_SA_INIT: NAT_DETECTION_SOURCE_IP / _DESTINATION_IP – Prüfsummen über Adresse und Port, wie der Absender sie kennt.
   * Weicht die Prüfsumme über das tatsächlich empfangene Paket ab, hat unterwegs ein NAT umgeschrieben.
   */
  natSrc?: string;
  natDst?: string;
  /** IKE_AUTH (End-to-Site): Zertifikat, mit dem sich das Gateway ausweist */
  cert?: string;
  eap?: EapPayload;
  cfg?: CfgPayload;
  /** INFORMATIONAL: Delete-Payload – die IKE SA (und damit der Tunnel) wird abgebaut */
  del?: boolean;
}

/** ESP im Tunnelmodus: das ganze innere IP-Paket ist verschlüsselt (hier nur markiert) */
export interface EspPacket {
  kind: 'ESP';
  spi: string;
  seq: number;
  inner: Ipv4Packet;
}

export interface UdpDatagram {
  kind: 'UDP';
  srcPort: number;
  dstPort: number;
  /** ESP in UDP 4500 = NAT-Traversal (das NAT braucht Ports zum Übersetzen, ESP selbst hat keine) */
  payload: DhcpMessage | DnsMessage | Dhcp6Message | RipMessage | IkeMessage | EspPacket;
}

/** ESP-Teil eines IP-Pakets: direkt (Protokoll 50) oder bei NAT-Traversal in UDP 4500 */
export function espOf(p: IpPacket | ArpPacket | BpduPacket): EspPacket | null {
  if (p.kind !== 'IPv4') return null;
  const x = p.payload;
  if (x.kind === 'ESP') return x;
  if (x.kind === 'UDP' && x.payload.kind === 'ESP') return x.payload;
  return null;
}

/** Wie espOf, für einen Frame */
export function frameEsp(f: Frame): EspPacket | null {
  return espOf(f.payload);
}

/** IKE-Nachricht in einem IP-Paket (UDP 500 oder 4500) */
export function ikeOf(p: IpPacket | ArpPacket | BpduPacket): IkeMessage | null {
  if (p.kind !== 'IPv4' || p.payload.kind !== 'UDP') return null;
  return p.payload.payload.kind === 'IKE' ? p.payload.payload : null;
}

export type TcpFlag = 'SYN' | 'ACK' | 'PSH' | 'FIN' | 'RST';

export interface HttpMessage {
  kind: 'HTTP';
  method?: 'GET';
  host?: string;
  path?: string;
  status?: number;
  body?: string;
  /** Antwort mit einer Datei (Download): Dateiname und Größe in Byte, die Daten folgen in den TCP-Segmenten */
  file?: string;
  size?: number;
}

/** Teil einer Datei in einem TCP-Segment (Download in mehreren Segmenten) */
export interface TcpData {
  file: string;
  /** Nummer des Segments (ab 1) und Anzahl aller Segmente der Übertragung */
  part: number;
  parts: number;
  /** Bytes der Datei in diesem Segment (ohne HTTP-Kopf), ab welchem Byte der Datei (ab 0) und Größe der ganzen Datei */
  bytes: number;
  offset: number;
  size: number;
}

export interface TcpSegment {
  kind: 'TCP';
  srcPort: number;
  dstPort: number;
  flags: TcpFlag[];
  seq: number;
  ack: number;
  http?: HttpMessage;
  /** Nutzdaten in Byte (HTTP-Kopf und Dateidaten); fehlt = Länge der HTTP-Nachricht */
  len?: number;
  /** Fenstergröße (Window), fehlt = 65535 */
  win?: number;
  data?: TcpData;
}

/** Länge eines Textes in Byte (UTF-8, Umlaute zählen doppelt) */
export const byteLength = (s: string): number => new TextEncoder().encode(s).length;

/** HTTP-Nachricht als Text, so wie sie auf der Leitung steht (bei einer Datei nur der Kopf) */
export function httpText(m: HttpMessage): string {
  if (m.method) return `${m.method} ${m.path ?? '/'} HTTP/1.1\r\nHost: ${m.host ?? ''}\r\nUser-Agent: NetworkPacketViewer\r\n\r\n`;
  if (m.file !== undefined) return `HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: ${m.size ?? 0}\r\n\r\n`;
  const body = m.body ?? '';
  return `HTTP/1.1 ${m.status ?? 200} ${m.status === 404 ? 'Not Found' : 'OK'}\r\nContent-Type: text/html\r\nContent-Length: ${byteLength(body)}\r\n\r\n${body}`;
}

/** Nutzdaten eines TCP-Segments in Byte */
export function tcpLen(seg: TcpSegment): number {
  return seg.len ?? (seg.http ? byteLength(httpText(seg.http)) : 0);
}

export interface Ipv4Packet {
  kind: 'IPv4';
  src: string;
  dst: string;
  ttl: number;
  payload: IcmpMessage | UdpDatagram | TcpSegment | EspPacket;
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
  /** RA-Flags: M = Adresse per DHCPv6 (stateful), O = weitere Infos (DNS) per DHCPv6 (stateless) */
  managed?: boolean;
  other?: boolean;
  /** Fehlermeldungen: ursprüngliches Paket */
  original?: { dst: string; id: number; seq: number };
}

export interface Ipv6Packet {
  kind: 'IPv6';
  src: string;
  dst: string;
  hopLimit: number;
  payload: Icmp6Message | UdpDatagram | TcpSegment;
}

/** IPv4- oder IPv6-Paket */
export type IpPacket = Ipv4Packet | Ipv6Packet;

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
  /** VLAN, für dessen Spanning Tree die BPDU gilt (ein Spanning Tree je VLAN, wie PVST+) */
  vlan?: number;
}

export const STP_MAC = '01:80:C2:00:00:00';

export interface Frame {
  src: string;
  dst: string;
  /** 802.1Q-Tag (VLAN-ID) – nur auf Trunk-Verbindungen vorhanden */
  vlan?: number;
  payload: ArpPacket | Ipv4Packet | BpduPacket | Ipv6Packet;
}

/** VPN = IKEv2 (Schlüsselaustausch) und ESP (Tunnel) zusammen – ein Filterknopf */
export type Proto = 'ARP' | 'STP' | 'ICMP' | 'DHCP' | 'DNS' | 'TCP' | 'HTTP' | 'RIP' | 'ICMPv6' | 'NDP' | 'DHCPv6' | 'VPN';
export const PROTOS: Proto[] = ['ARP', 'STP', 'ICMP', 'DHCP', 'DNS', 'TCP', 'HTTP', 'RIP', 'ICMPv6', 'NDP', 'DHCPv6', 'VPN'];
/** Protokolle mit Filterknopf (STP als letzter Knopf) */
export const FILTER_PROTOS: Proto[] = [...PROTOS.filter((p) => p !== 'STP'), 'STP'];
/** Beim Start eingeschaltete Filter: STP-BPDUs laufen zunächst unsichtbar im Hintergrund (Knopf „STP“ zeigt sie) */
export const DEFAULT_FILTERS: Proto[] = PROTOS.filter((p) => p !== 'STP');
/** Filterknopf nur zeigen, wenn Switches miteinander verbunden sind (nur dort laufen BPDUs) */
export const STP_PROTOS: Proto[] = ['STP'];
/** Protokolle, die nur bei eingeschaltetem IPv6 vorkommen (Filter nur dann anzeigen) */
export const IPV6_PROTOS: Proto[] = ['ICMPv6', 'NDP', 'DHCPv6'];
/** Filterknopf nur zeigen, wenn mindestens ein Router RIP spricht */
export const RIP_PROTOS: Proto[] = ['RIP'];
/** Filterknopf nur zeigen, wenn mindestens ein Router einen VPN-Tunnel hat */
export const VPN_PROTOS: Proto[] = ['VPN'];

export const PROTO_COLORS: Record<Proto, string> = {
  DHCPv6: '#c2410c',
  ICMPv6: '#a61e4d',
  NDP: '#7048e8',
  STP: '#3d5afe',
  ARP: '#d4a20a',
  ICMP: '#d63384',
  DHCP: '#f07b16',
  DNS: '#0aa2c0',
  TCP: '#6c757d',
  HTTP: '#198754',
  RIP: '#5c940d',
  VPN: '#0b7285',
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

/** Ist die ICMPv6-Nachricht Teil von NDP (Neighbor Discovery)? */
export function isNdp(m: Icmp6Message): boolean {
  return m.type === 'ns' || m.type === 'na' || m.type === 'rs' || m.type === 'ra';
}

/** Ist der Frame eine Antwort (Echo-Antwort, ARP-Antwort, DHCP OFFER/ACK, DNS-/HTTP-Antwort, TCP SYN/ACK)? */
export function isReply(f: Frame): boolean {
  const p = f.payload;
  if (p.kind === 'ARP') return p.op === 'reply';
  if (p.kind === 'BPDU') return false;
  const l4 = p.payload;
  if (l4.kind === 'ICMPv6') return l4.type === 'echo-reply' || l4.type === 'na' || l4.type === 'ra';
  if (l4.kind === 'ICMP') return l4.type !== 'echo-request';
  if (l4.kind === 'ESP') return false;
  if (l4.kind === 'UDP') {
    const m = l4.payload;
    if (m.kind === 'ESP') return false;
    if (m.kind === 'DHCP') return m.op === 'OFFER' || m.op === 'ACK' || m.op === 'NAK';
    if (m.kind === 'DHCPv6') return m.op === 'ADVERTISE' || m.op === 'REPLY';
    if (m.kind === 'RIP') return false;
    return m.response;
  }
  if (l4.http) return l4.http.status !== undefined;
  if (l4.data) return true;
  return l4.flags.includes('SYN') && l4.flags.includes('ACK');
}

/**
 * Wird der Frame beim Protokollfilter angezeigt? ESP zählt auch über seinen Inhalt: Ist z. B. ICMP an,
 * sieht man den Ping auch verschlüsselt durch den Tunnel laufen; der Filter „VPN“ allein zeigt zusätzlich den Aufbau (IKE).
 */
export function shownBy(filters: ReadonlySet<Proto>, frame: Frame): boolean {
  if (filters.has(protoOf(frame))) return true;
  const esp = frameEsp(frame);
  return !!esp && shownBy(filters, { ...frame, payload: esp.inner });
}

export function protoOf(f: Frame): Proto {
  const p = f.payload;
  if (p.kind === 'ARP') return 'ARP';
  if (p.kind === 'BPDU') return 'STP';
  const l4 = p.payload;
  if (l4.kind === 'ICMPv6') return isNdp(l4) ? 'NDP' : 'ICMPv6';
  if (l4.kind === 'ICMP') return 'ICMP';
  if (l4.kind === 'ESP') return 'VPN';
  if (l4.kind === 'UDP') return l4.payload.kind === 'IKE' || l4.payload.kind === 'ESP' ? 'VPN' : l4.payload.kind;
  return l4.http || l4.data ? 'HTTP' : 'TCP';
}

const ICMP_LABEL: Readonly<Record<IcmpType, string>> = new Proxy({} as Record<IcmpType, string>, {
  get: (_, type) => tDyn(`pkt.icmp.${String(type)}`),
});

export function summarize(f: Frame): string {
  const s = summarizePayload(f);
  return f.vlan !== undefined ? `${s} · 802.1Q VLAN ${f.vlan}` : s;
}

const ICMP6_LABEL: Readonly<Record<Icmp6Type, string>> = new Proxy({} as Record<Icmp6Type, string>, {
  get: (_, type) => tDyn(`pkt.icmp6.${String(type)}`),
});

function summarizeIcmp6(p: Ipv6Packet, m: Icmp6Message): string {
  switch (m.type) {
    case 'ns':
      return p.src === '::' ? t('pkt.dad', { target: m.target }) : t('pkt.ns', { target: m.target });
    case 'na':
      return t('pkt.na', { target: m.target, mac: m.mac });
    case 'rs':
      return t('pkt.rs');
    case 'ra': {
      const flags = [m.managed ? 'M' : '', m.other ? 'O' : ''].filter(Boolean).join('');
      return t('pkt.ra', { prefix: `${m.prefix ?? '?'}/${m.prefixLen ?? '?'}` }) + (flags ? t('pkt.raFlags', { flags }) : '');
    }
    default:
      return `ICMPv6 ${ICMP6_LABEL[m.type]} ${p.src} → ${p.dst}`;
  }
}

function summarizeIke(m: IkeMessage): string {
  const dir = m.response ? t('pkt.ikeResponse') : t('pkt.ikeRequest');
  // End-to-Site: Was gerade passiert (EAP-Anmeldung, zugeteilte Adresse) gleich mit anzeigen
  const extra = m.notify
    ? ` – ${m.notify}`
    : m.eap
      ? ` – EAP ${m.eap.code}${m.eap.user ? ` (${m.eap.user})` : ''}`
      : m.cfg?.ip
        ? ` – ${t('pkt.ikeCfg', { ip: m.cfg.ip })}`
        : '';
  return `IKEv2 ${m.exchange} ${dir}${extra}`;
}

function summarizePayload(f: Frame): string {
  const p = f.payload;
  if (p.kind === 'BPDU') return t('pkt.bpdu', { root: shortBridge(p.root), cost: p.cost, bridge: shortBridge(p.bridge), port: p.portName });
  if (p.kind === 'ARP') {
    if (p.op === 'request' && p.senderIp === '0.0.0.0') return t('pkt.arpProbe', { ip: p.targetIp });
    return p.op === 'request'
      ? t('pkt.arpRequest', { target: p.targetIp, sender: p.senderIp })
      : t('pkt.arpReply', { ip: p.senderIp, mac: p.senderMac });
  }
  const l4 = p.payload;
  if (l4.kind === 'ICMPv6') return summarizeIcmp6(p as Ipv6Packet, l4);
  if (l4.kind === 'ICMP') return `ICMP ${ICMP_LABEL[l4.type]} ${p.src} → ${p.dst}`;
  if (l4.kind === 'ESP') return t('pkt.esp', { src: p.src, dst: p.dst, spi: l4.spi, inner: summarizePayload({ ...f, payload: l4.inner }) });
  if (l4.kind === 'UDP') {
    const m = l4.payload;
    if (m.kind === 'IKE') return summarizeIke(m);
    if (m.kind === 'ESP') return t('pkt.espUdp', { src: p.src, dst: p.dst, spi: m.spi, inner: summarizePayload({ ...f, payload: m.inner }) });
    if (m.kind === 'DHCP') return `DHCP ${m.op}${m.yourIp || m.clientIp ? ' ' + (m.yourIp ?? m.clientIp) : ''}${m.relayIp ? t('pkt.viaRelay', { relay: m.relayIp }) : ''}`;
    if (m.kind === 'DHCPv6') return `DHCPv6 ${m.op}${m.address ? ' ' + m.address : ''}${m.dns && !m.address && m.op === 'REPLY' ? ` (DNS ${m.dns})` : ''}`;
    if (m.kind === 'RIP') return t('pkt.rip', { n: m.routes.length, routes: m.routes.map((r) => `${r.network}/${maskBits(r.mask)} (${r.metric})`).join(', ') });
    const qt = m.qtype ?? 'A';
    const via = m.cname?.length ? `CNAME ${m.cname.join(' → ')} → ` : '';
    if (m.response && !m.answer && m.authority?.length) return t('pkt.dnsReferral', { type: qt, name: m.name, zone: m.authority[0].zone, ns: m.authority.map((a) => a.ns).join(', ') });
    return m.response ? t('pkt.dnsReply', { type: qt, name: m.name, answer: via + (m.answer ?? t('pkt.notFound')) }) : t('pkt.dnsQuery', { type: qt, name: m.name });
  }
  if (l4.data) return t('pkt.tcpData', { file: l4.data.file, part: l4.data.part, parts: l4.data.parts, seq: l4.seq, len: tcpLen(l4) });
  if (l4.http?.method) return `HTTP GET http://${l4.http.host ?? ''}${l4.http.path ?? '/'}`;
  if (l4.http?.status !== undefined) return t('pkt.httpReply', { status: l4.http.status });
  const src = p.kind === 'IPv6' ? `[${p.src}]` : p.src;
  const dst = p.kind === 'IPv6' ? `[${p.dst}]` : p.dst;
  return `TCP [${l4.flags.join(',')}] ${src}:${l4.srcPort} → ${dst}:${l4.dstPort} Seq=${l4.seq} Ack=${l4.ack}`;
}

export interface Layer {
  title: string;
  fields: [string, string][];
}

export function layers(f: Frame): Layer[] {
  const p = f.payload;
  const out: Layer[] = [
    {
      title: t('pkt.l2'),
      fields: [
        [t('pkt.dstMac'), f.dst === BROADCAST_MAC ? `${f.dst} (Broadcast)` : f.dst === STP_MAC ? `${f.dst} (STP-Multicast)` : f.dst === RIP_MAC ? `${f.dst} (RIP-Multicast)` : f.dst],
        [t('pkt.srcMac'), f.src],
        ...(f.vlan !== undefined ? ([['802.1Q-Tag', `VLAN ${f.vlan} (TPID 0x8100)`]] as [string, string][]) : []),
        [t('pkt.type'), p.kind === 'ARP' ? 'ARP (0x0806)' : p.kind === 'BPDU' ? 'IEEE 802.3 / LLC (STP)' : p.kind === 'IPv6' ? 'IPv6 (0x86DD)' : 'IPv4 (0x0800)'],
      ],
    },
  ];
  if (p.kind === 'BPDU') {
    out.push({
      title: t('pkt.bpduTitle'),
      fields: [
        [t('pkt.rootId'), shortBridge(p.root)],
        [t('pkt.rootCost'), String(p.cost)],
        [t('pkt.bridgeSender'), shortBridge(p.bridge)],
        [t('pkt.portSender'), p.portName],
        ...(p.vlan !== undefined ? ([[t('pkt.bpduVlan'), String(p.vlan)]] as [string, string][]) : []),
      ],
    });
    return out;
  }
  if (p.kind === 'ARP') {
    out.push({
      title: 'ARP',
      fields: [
        [t('pkt.operation'), p.op === 'request' ? t('pkt.arpReq') : t('pkt.arpRep')],
        [t('pkt.senderMac'), p.senderMac],
        [t('pkt.senderIp'), p.senderIp],
        [t('pkt.targetMac'), p.targetMac],
        [t('pkt.targetIp'), p.targetIp],
      ],
    });
    return out;
  }
  const l4 = p.payload;
  if (l4.kind === 'ESP') {
    out.push({ title: t('pkt.l3v4'), fields: [[t('pkt.srcIp'), p.src], [t('pkt.dstIp'), p.dst], [t('pkt.protocol'), 'ESP (50)']] });
    out.push({ title: 'ESP', fields: [['SPI', l4.spi], [t('pkt.seq'), String(l4.seq)]] });
    return out;
  }
  const protoName =
    l4.kind === 'ICMP' ? 'ICMP (1)' : l4.kind === 'ICMPv6' ? 'ICMPv6 (58)' : l4.kind === 'TCP' ? 'TCP (6)' : 'UDP (17)';
  if (p.kind === 'IPv6') {
    out.push({
      title: t('pkt.l3v6'),
      fields: [
        [t('pkt.srcIp'), p.src],
        [t('pkt.dstIp'), p.dst],
        ['Hop Limit', String(p.hopLimit)],
        ['Next Header', protoName],
      ],
    });
  } else {
    out.push({
      title: t('pkt.l3v4'),
      fields: [
        [t('pkt.srcIp'), p.src],
        [t('pkt.dstIp'), p.dst],
        ['TTL', String(p.ttl)],
        [t('pkt.protocol'), protoName],
      ],
    });
  }
  if (l4.kind === 'ICMPv6') {
    const fields: [string, string][] = [[t('pkt.type'), ICMP6_LABEL[l4.type]]];
    if (l4.id !== undefined) fields.push(['ID', String(l4.id)], [t('pkt.seq'), String(l4.seq ?? 0)]);
    if (l4.target) fields.push([t('pkt.target'), l4.target]);
    if (l4.mac) fields.push([t('pkt.llAddr'), l4.mac]);
    if (l4.prefix) fields.push([t('pkt.prefix'), `${l4.prefix}/${l4.prefixLen}`]);
    if (l4.type === 'ra') fields.push(['Flags', t('pkt.raFlagsVal', { m: l4.managed ? 1 : 0, o: l4.other ? 1 : 0 })]);
    if (l4.original) fields.push([t('pkt.origDst'), l4.original.dst]);
    out.push({ title: isNdp(l4) ? 'ICMPv6 – NDP' : 'ICMPv6', fields });
  } else if (l4.kind === 'ICMP') {
    const fields: [string, string][] = [
      [t('pkt.type'), ICMP_LABEL[l4.type]],
      ['ID', String(l4.id)],
      [t('pkt.seq'), String(l4.seq)],
    ];
    if (l4.original) fields.push([t('pkt.origDst'), l4.original.dst]);
    out.push({ title: 'ICMP', fields });
  } else if (l4.kind === 'UDP') {
    out.push({
      title: t('pkt.l4udp'),
      fields: [
        [t('pkt.srcPort'), String(l4.srcPort)],
        [t('pkt.dstPort'), String(l4.dstPort)],
      ],
    });
    const m = l4.payload;
    if (m.kind === 'DHCP') {
      const fields: [string, string][] = [
        [t('pkt.message'), m.op],
        [t('pkt.xid'), '0x' + m.xid.toString(16)],
        [t('pkt.clientMac'), m.clientMac],
      ];
      if (m.clientIp) fields.push([t('pkt.clientIp'), m.clientIp]);
      if (m.relayIp) fields.push([t('pkt.relayAgent'), m.relayIp], ['Hops', String(m.hops ?? 0)]);
      if (m.yourIp) fields.push([t('pkt.offeredIp'), m.yourIp]);
      if (m.serverIp) fields.push([t('pkt.dhcpServer'), m.serverIp]);
      if (m.mask) fields.push([t('pkt.mask'), m.mask]);
      if (m.gateway) fields.push(['Gateway', m.gateway]);
      if (m.dns) fields.push([t('pkt.dnsServer'), m.dns]);
      if (m.leaseTime) fields.push([t('pkt.leaseTime'), t('pkt.leaseTimeValue', { s: m.leaseTime, t1: m.leaseTime / 2, t2: m.leaseTime * 0.875 })]);
      out.push({ title: t('pkt.l7dhcp'), fields });
    } else if (m.kind === 'DHCPv6') {
      const fields: [string, string][] = [
        [t('pkt.message'), m.op],
        [t('pkt.xid'), '0x' + m.xid.toString(16)],
        [t('pkt.duid'), m.clientMac],
      ];
      if (m.serverId) fields.push(['Server', m.serverId]);
      if (m.address) fields.push([t('pkt.iaNa'), `${m.address}/${m.prefixLen ?? 64}`]);
      if (m.dns) fields.push([t('pkt.dnsServer'), m.dns]);
      out.push({ title: t('pkt.l7dhcp6'), fields });
    } else if (m.kind === 'RIP') {
      const fields: [string, string][] = [
        [t('pkt.ripCommand'), 'Response (2)'],
        [t('pkt.ripVersion'), '2'],
        ...m.routes.map((r): [string, string] => [`${r.network}/${maskBits(r.mask)}`, t('pkt.ripMetric', { n: r.metric })]),
      ];
      out.push({ title: t('pkt.l7rip'), fields });
    } else if (m.kind === 'IKE') {
      out.push({ title: 'IKEv2', fields: [['Exchange', m.exchange], [t('pkt.kind'), m.response ? t('pkt.reply') : t('pkt.query')]] });
    } else if (m.kind === 'ESP') {
      out.push({ title: 'ESP', fields: [['SPI', m.spi], [t('pkt.seq'), String(m.seq)]] });
    } else {
      const fields: [string, string][] = [
        [t('pkt.kind'), m.response ? t('pkt.reply') : t('pkt.query')],
        ['ID', String(m.id)],
        [t('pkt.name'), m.name],
        [t('pkt.type'), m.qtype === 'AAAA' ? t('pkt.typeAAAA') : t('pkt.typeA')],
      ];
      if (m.response && m.cname?.length) fields.push(['CNAME', m.cname.join(' → ')]);
      if (!m.response && m.rd !== undefined) fields.push([t('pkt.dnsRd'), m.rd ? t('pkt.dnsRdYes') : t('pkt.dnsRdNo')]);
      if (m.response && m.authority?.length && !m.answer) {
        fields.push([t('pkt.dnsReferralField'), m.authority.map((a) => `${a.zone} NS ${a.ns}`).join(', ')]);
        if (m.additional?.length) fields.push(['Glue', m.additional.map((a) => `${a.name} ${a.ip}`).join(', ')]);
      } else if (m.response) fields.push([t('pkt.reply'), m.answer ?? t('pkt.notFound')]);
      if (m.response && m.aa) fields.push([t('pkt.dnsAa'), t('pkt.dnsRdYes')]);
      out.push({ title: t('pkt.l7dns'), fields });
    }
  } else {
    out.push({
      title: t('pkt.l4tcp'),
      fields: [
        [t('pkt.srcPort'), String(l4.srcPort)],
        [t('pkt.dstPort'), String(l4.dstPort)],
        ['Flags', l4.flags.join(', ')],
        [t('pkt.seqNo'), String(l4.seq)],
        [t('pkt.ackNo'), String(l4.ack)],
        [t('pkt.tcpLen'), t('pkt.bytes', { n: tcpLen(l4) })],
        [t('pkt.window'), String(l4.win ?? 65535)],
      ],
    });
    if (l4.http) {
      const h = l4.http;
      const fields: [string, string][] = [];
      if (h.method) {
        fields.push([t('pkt.request'), `${h.method} ${h.path ?? '/'} HTTP/1.1`], ['Host', h.host ?? '']);
      } else {
        fields.push(['Status', String(h.status ?? '')]);
        if (h.file !== undefined) fields.push([t('pkt.file'), t('pkt.fileSize', { file: h.file, size: h.size ?? 0 })]);
        else {
          const body = h.body ?? '';
          fields.push([t('pkt.content'), body.length > 160 ? body.slice(0, 160) + ' …' : body]);
        }
      }
      out.push({ title: t('pkt.l7http'), fields });
    }
    if (l4.data) {
      const d = l4.data;
      out.push({ title: t('pkt.l7data'), fields: [[t('pkt.file'), d.file], [t('pkt.part'), `${d.part} / ${d.parts}`], [t('pkt.fileBytes'), t('pkt.fileBytesVal', { n: d.bytes, size: d.size })]] });
    }
  }
  return out;
}

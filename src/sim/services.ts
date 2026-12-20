// Server-Dienste, die von Server, Router und Internet gemeinsam genutzt werden.
import type { L3Device } from './l3';
import type { Dhcp6Message, DhcpMessage, DnsMessage, HttpMessage, IpPacket, Ipv6Packet, TcpFlag, TcpSegment, UdpDatagram } from '../net/packets';
import { byteLength, httpText, tcpLen } from '../net/packets';
import type { Dhcp6PoolConfig, DhcpPoolConfig, DnsRecord, HttpFile } from '../model/topology';
import { DEFAULT_LEASE } from '../model/topology';
import { formatClock, formatDuration } from './engine';
import { BROADCAST_IP, intToIp, isValidIp, isValidMask, parseIp, sameSubnet } from '../net/addr';
import { ALL_DHCP6_SERVERS, eq6, formatIp6, isValidIp6, norm6, parseIp6, sameNet6 } from '../net/ipv6';
import { t } from '../i18n';

export class DhcpServer {
  /** MAC → vergebene IP */
  readonly leases = new Map<string, string>();
  /** MAC → Ablauf der Lease (Uhrzeit in Sekunden, siehe Engine.clock) */
  readonly expires = new Map<string, number>();
  /** Von Clients per DECLINE gemeldete, bereits benutzte Adressen */
  readonly declined = new Set<string>();
  /** IP → MAC des Clients, der sie zuletzt per RELEASE zurückgegeben hat */
  private readonly released = new Map<string, string>();

  /** now: aktuelle Uhrzeit in Sekunden */
  constructor(readonly now: () => number = () => 0) {}

  /** Ist die Lease dieses Clients abgelaufen? (Die Adresse ist dann wieder frei) */
  expired(mac: string): boolean {
    const e = this.expires.get(mac);
    return e !== undefined && e <= this.now();
  }

  /** Wer hat die Adresse gerade (nicht abgelaufen)? */
  holder(ip: string): string | undefined {
    for (const [mac, x] of this.leases) if (x === ip && !this.expired(mac)) return mac;
    return undefined;
  }

  allocate(pool: DhcpPoolConfig, mac: string, isTaken: (ip: string) => boolean): string | null {
    const start = parseIp(pool.start);
    if (start === null) return null;
    // Bestehende Vergabe nur, wenn sie zu diesem Bereich gehört (Gerät kann das Netz gewechselt haben)
    const existing = this.leases.get(mac);
    if (existing && inPool(pool, existing) && !this.declined.has(existing) && (this.holder(existing) ?? mac) === mac) return existing;
    for (let i = 0; i < Math.max(1, pool.count); i++) {
      const ip = intToIp(start + i);
      if (!this.holder(ip) && !this.declined.has(ip) && !isTaken(ip)) return ip;
    }
    return null;
  }

  /** Lease vergeben oder verlängern */
  grant(mac: string, ip: string, seconds: number): void {
    // Eine abgelaufene Lease eines anderen Clients mit derselben Adresse ist damit erledigt
    for (const [m, x] of this.leases) if (x === ip && m !== mac) (this.leases.delete(m), this.expires.delete(m));
    this.leases.set(mac, ip);
    this.expires.set(mac, this.now() + seconds);
    this.released.delete(ip);
  }

  release(mac: string): void {
    const ip = this.leases.get(mac);
    if (ip) this.released.set(ip, mac);
    this.leases.delete(mac);
    this.expires.delete(mac);
  }

  /**
   * Hatte dieser Client die Adresse von mir (Lease abgelaufen oder zurückgegeben)? Dann ist ein alter ARP-Eintrag
   * mit seiner MAC kein Zeichen, dass die Adresse noch benutzt wird: Er hat sie mit dem Ende der Lease aufgegeben.
   */
  formerHolder(ip: string, mac: string): boolean {
    return this.leases.get(mac) === ip || this.released.get(ip) === mac;
  }

  /** Zeilen für den Status: MAC, IP, Ablauf */
  rows(): string[][] {
    return [...this.leases].map(([mac, ip]) => {
      const e = this.expires.get(mac);
      const left = e === undefined ? '' : e - this.now();
      return [mac, ip, e === undefined ? '–' : left === '' || left > 0 ? t('sim.services.leaseUntil', { at: formatClock(e), left: formatDuration(Number(left)) }) : t('sim.services.leaseExpired')];
    });
  }

  reset(): void {
    this.leases.clear();
    this.expires.clear();
    this.declined.clear();
    this.released.clear();
  }
}

/** Liegt die Adresse im Bereich (Start + Anzahl)? */
export function inPool(pool: DhcpPoolConfig, ip: string): boolean {
  const start = parseIp(pool.start);
  const n = parseIp(ip);
  return start !== null && n !== null && n >= start && n < start + Math.max(1, pool.count);
}

/** Der passende Bereich für ein Netz (erster aktiver Pool, dessen Start-Adresse im Netz liegt). */
export function selectPool(pools: DhcpPoolConfig[], scopeIp: string): DhcpPoolConfig | null {
  for (const p of pools) {
    if (!p.enabled || !isValidIp(p.start)) continue;
    const mask = isValidMask(p.mask) ? p.mask : '255.255.255.0';
    if (sameSubnet(p.start, scopeIp, mask)) return p;
  }
  return null;
}

export function serveDhcp(
  dev: L3Device,
  server: DhcpServer,
  pools: DhcpPoolConfig[],
  msg: DhcpMessage,
  port: number,
  serverIp: string,
  /** Die Anfrage ging direkt an diesen Server (Renew per Unicast), nicht als Broadcast */
  unicast = false,
): void {
  const mac = msg.clientMac;
  if (msg.op === 'DECLINE') {
    if (msg.serverIp && msg.serverIp !== serverIp) return;
    if (msg.yourIp) {
      server.declined.add(msg.yourIp);
      if (server.leases.get(mac) === msg.yourIp) server.release(mac);
      dev.note(t('sim.services.declined', { ip: msg.yourIp ?? '' }));
    }
    return;
  }
  if (msg.op === 'RELEASE') {
    // Client gibt seine Adresse zurück (ipconfig /release): sofort wieder frei
    if (msg.serverIp && msg.serverIp !== serverIp) return;
    if (msg.clientIp && server.leases.get(mac) === msg.clientIp) {
      server.release(mac);
      dev.note(t('sim.services.released', { ip: msg.clientIp, mac }), 'DHCP', 'neutral');
    }
    return;
  }
  if (msg.op !== 'DISCOVER' && msg.op !== 'REQUEST') {
    dev.drop(t('sim.services.serverReply', { op: msg.op }));
    return;
  }
  if (msg.op === 'REQUEST' && msg.serverIp && msg.serverIp !== serverIp) {
    dev.drop(t('sim.services.otherServer', { server: msg.serverIp ?? '' })); // Client hat anderen Server gewählt
    return;
  }
  // REQUEST ohne Server-Kennung: Der Client hat schon eine Adresse und möchte sie behalten.
  // Renew (Unicast an „seinen“ Server, CIADDR gesetzt), Rebind (Broadcast an alle, CIADDR gesetzt)
  // oder Neustart (INIT-REBOOT: Broadcast, gewünschte Adresse in Option 50)
  const keep = msg.op === 'REQUEST' && !msg.serverIp ? (msg.clientIp ?? msg.yourIp ?? '') : '';
  // Bereichsauswahl wie bei echten Servern: Der Pool muss zum Netz des Clients passen –
  // ohne Relay ist das das eigene Netz, mit Relay das Netz der GIADDR, beim Erneuern die Adresse des Clients.
  const scope = msg.relayIp ?? (msg.clientIp || serverIp);
  const pool = selectPool(pools, scope);
  if (!pool) {
    if (msg.relayIp && msg.op === 'DISCOVER') dev.note(t('sim.services.noPoolRelay', { relay: msg.relayIp }));
    dev.drop(t('sim.services.noPool', { scope }));
    return;
  }
  const lease = pool.leaseTime && pool.leaseTime > 0 ? pool.leaseTime : DEFAULT_LEASE;
  const isTaken = (x: string) => {
    if (x === pool.gateway || x === pool.dns || dev.isLocalIp(x)) return true;
    const known = dev.arp.get(x);
    // Alter ARP-Eintrag eines früheren Clients (Gerät entfernt, Lease abgelaufen oder zurückgegeben): Adresse ist frei
    return !!known && known.mac !== mac && !server.formerHolder(x, known.mac);
  };
  let ip: string | null;
  if (keep) {
    const mine = server.leases.get(mac) === keep;
    const ok = inPool(pool, keep) && (server.holder(keep) ?? mac) === mac && !server.declined.has(keep) && (mine || !isTaken(keep));
    if (!ok) {
      // Nur ablehnen (NAK), wenn sicher ist, dass die Adresse falsch ist: Anfrage direkt an mich, eigener Client, anderes Netz oder
      // Adresse aus dem eigenen Bereich, aber vergeben. Sonst schweigen, sie kann von einem anderen Server stammen.
      const mask = isValidMask(pool.mask) ? pool.mask : '255.255.255.0';
      const sure = unicast || server.leases.has(mac) || !sameSubnet(keep, pool.start, mask) || inPool(pool, keep);
      if (!sure) {
        dev.drop(t('sim.services.notMine', { ip: keep }));
        return;
      }
      dev.note(t('sim.services.nak', { ip: keep }), 'DHCP');
      sendDhcpReply(dev, msg, { kind: 'DHCP', op: 'NAK', xid: msg.xid, clientMac: mac, serverIp }, serverIp, port);
      return;
    }
    ip = keep;
    if (mine && msg.clientIp) dev.note(t('sim.services.renewed', { ip, lease: formatDuration(lease) }), 'DHCP', 'neutral');
  } else {
    // Belegt: Gateway, DNS, eigene Adressen und Adressen, die laut ARP-Tabelle ein anderes Gerät nutzt
    ip = server.allocate(pool, mac, isTaken);
  }
  if (!ip) {
    dev.note(t('sim.services.poolFull', { name: pool.name ? t('sim.services.poolName', { name: pool.name }) : '' }));
    return;
  }
  server.grant(mac, ip, lease);
  const reply: DhcpMessage = {
    kind: 'DHCP',
    op: msg.op === 'DISCOVER' ? 'OFFER' : 'ACK',
    xid: msg.xid,
    clientMac: mac,
    yourIp: ip,
    serverIp,
    mask: isValidMask(pool.mask) ? pool.mask : '255.255.255.0',
    gateway: pool.gateway,
    dns: pool.dns,
    leaseTime: lease,
  };
  sendDhcpReply(dev, msg, reply, serverIp, port);
}

/** Antwort zustellen: über das Relay, per Unicast an einen Client mit Adresse (Renew) oder als Broadcast */
function sendDhcpReply(dev: L3Device, msg: DhcpMessage, reply: DhcpMessage, serverIp: string, port: number): void {
  if (msg.relayIp) {
    // Antwort per Unicast an das Relay (Router), das sie ins Netz des Clients weitergibt
    reply.relayIp = msg.relayIp;
    reply.hops = msg.hops;
    dev.sendIp({ kind: 'IPv4', src: serverIp, dst: msg.relayIp, ttl: 64, payload: { kind: 'UDP', srcPort: 67, dstPort: 67, payload: reply } });
    return;
  }
  if (msg.clientIp) {
    dev.sendIp({ kind: 'IPv4', src: serverIp, dst: msg.clientIp, ttl: 64, payload: { kind: 'UDP', srcPort: 67, dstPort: 68, payload: reply } });
    return;
  }
  dev.sendIp(
    { kind: 'IPv4', src: serverIp, dst: BROADCAST_IP, ttl: 64, payload: { kind: 'UDP', srcPort: 67, dstPort: 68, payload: reply } },
    port,
  );
}

/** DNS-Eintrag suchen: Typ A liefert IPv4-, Typ AAAA IPv6-Adressen */
export function lookupRecord(records: DnsRecord[], name: string, qtype: 'A' | 'AAAA' = 'A'): string | null {
  const n = name.trim().toLowerCase();
  const rec = records.find((r) => r.name.trim().toLowerCase() === n && (qtype === 'AAAA' ? isValidIp6(r.ip) : isValidIp(r.ip)));
  return rec ? (qtype === 'AAAA' ? norm6(rec.ip) : rec.ip) : null;
}

/** Höchstens so vielen CNAMEs wird gefolgt (Schutz vor Schleifen) */
const MAX_CNAME = 8;

export interface DnsLookup {
  answer: string | null;
  /** Gefolgte CNAMEs (kanonische Namen in Reihenfolge) */
  chain: string[];
  /** CNAME zeigt auf einen Namen, den dieser Server nicht kennt → dort weiterfragen */
  pending?: string;
}

/** Name auflösen und dabei CNAMEs folgen (ftp.firma.example → CNAME ftp1.firma.example → A 203.0.113.21) */
export function lookupDns(records: DnsRecord[], name: string, qtype: 'A' | 'AAAA' = 'A'): DnsLookup {
  const chain: string[] = [];
  let n = name.trim();
  for (let i = 0; i <= MAX_CNAME; i++) {
    const ip = lookupRecord(records, n, qtype);
    if (ip) return { answer: ip, chain };
    const key = n.toLowerCase();
    const alias = records.find((r) => r.cname && r.name.trim().toLowerCase() === key);
    if (!alias?.cname) break;
    n = alias.cname.trim().replace(/\.$/, '');
    if (chain.some((c) => c.toLowerCase() === n.toLowerCase())) break; // Schleife
    chain.push(n);
    if (!records.some((r) => r.name.trim().toLowerCase() === n.toLowerCase())) return { answer: null, chain, pending: n };
  }
  return { answer: null, chain };
}

/** Gehört der Name zur Zone? (www.beispiel.de liegt in beispiel.de und in de) */
export function inZone(name: string, zone: string): boolean {
  const n = name.trim().toLowerCase().replace(/\.$/, '');
  const z = zone.trim().toLowerCase().replace(/\.$/, '');
  return !!z && (n === z || n.endsWith('.' + z));
}

export interface DnsDelegation {
  zone: string;
  /** Nameserver der Zone (Name oder IP) */
  ns: string[];
  /** Adressen der Nameserver (Glue), soweit bekannt */
  glue: { name: string; ip: string }[];
}

/**
 * Delegation suchen: die längste Zone mit NS-Eintrag, in der der Name liegt
 * (für www.beispiel.de zuerst beispiel.de, dann de). Adressen der Nameserver aus den eigenen A/AAAA-Einträgen.
 */
export function lookupDelegation(records: DnsRecord[], name: string): DnsDelegation | null {
  let best: string | null = null;
  for (const r of records) {
    if (r.ns && inZone(name, r.name) && (!best || r.name.trim().length > best.length)) best = r.name.trim().replace(/\.$/, '');
  }
  if (!best) return null;
  const zone = best;
  const ns = records.filter((r) => r.ns && r.name.trim().replace(/\.$/, '').toLowerCase() === zone.toLowerCase()).map((r) => r.ns!.trim().replace(/\.$/, ''));
  const glue: { name: string; ip: string }[] = [];
  for (const n of ns) {
    if (isValidIp(n) || isValidIp6(n)) continue;
    for (const qt of ['A', 'AAAA'] as const) {
      const ip = lookupRecord(records, n, qt);
      if (ip) glue.push({ name: n, ip });
    }
  }
  return { zone, ns, glue };
}

/** DNS-Antwort – über IPv4 oder IPv6, je nachdem, wie die Anfrage kam */
export function replyDns(
  dev: L3Device,
  pkt: IpPacket,
  udp: UdpDatagram,
  msg: DnsMessage,
  answer: string | null,
  cname: string[] = [],
  extra: Pick<DnsMessage, 'aa' | 'nxdomain' | 'authority' | 'additional'> = {},
): void {
  dev.reply(pkt, {
    kind: 'UDP',
    srcPort: 53,
    dstPort: udp.srcPort,
    payload: { kind: 'DNS', id: msg.id, name: msg.name, qtype: msg.qtype ?? 'A', response: true, ...(msg.rd !== undefined ? { rd: msg.rd } : {}), answer, ...(cname.length ? { cname } : {}), ...extra },
  });
}

/** Größte Nutzdatenmenge je TCP-Segment (MSS) – absichtlich klein, damit eine Datei in wenige Segmente zerfällt */
export const TCP_MSS = 1000;
/** Fenster, das die Endgeräte ankündigen: zwei Segmente, danach wartet der Server auf das ACK */
export const TCP_CLIENT_WINDOW = 2 * TCP_MSS;

/** Laufender Download auf dem Server */
interface Transfer {
  /** letztes Paket des Clients (für die Adressen der Antwort) */
  pkt: IpPacket;
  srcPort: number;
  dstPort: number;
  file: HttpFile;
  /** Länge des HTTP-Kopfs und der ganzen Übertragung (Kopf + Datei) in Byte */
  header: number;
  total: number;
  parts: number;
  /** Byte-Stand im Datenstrom: gesendet und vom Client bestätigt (relativ, ab 0) */
  sent: number;
  acked: number;
  /** nächste erwartete Sequenznummer des Clients (= eigene Ack-Nummer) */
  ackNo: number;
  win: number;
  finSent: boolean;
}

/**
 * Datei-Downloads des Webservers: Die Antwort (HTTP-Kopf + Datei) wird in Segmente zu höchstens TCP_MSS Byte zerlegt.
 * Sequenznummern zählen Bytes, relativ ab 0 wie in Wireshark. Gesendet wird, solange das Fenster des Clients Platz hat;
 * die ACKs des Clients schieben das Fenster weiter. Danach baut der Client die Verbindung mit FIN ab.
 */
export class FileServer {
  private transfers = new Map<string, Transfer>();

  constructor(private dev: L3Device) {}

  reset(): void {
    this.transfers.clear();
  }

  private key(pkt: IpPacket, seg: TcpSegment): string {
    return `${pkt.src}|${seg.srcPort}|${seg.dstPort}`;
  }

  start(pkt: IpPacket, seg: TcpSegment, file: HttpFile): void {
    const header = byteLength(httpText({ kind: 'HTTP', status: 200, file: file.name, size: file.size }));
    const total = header + file.size;
    const tr: Transfer = {
      pkt,
      srcPort: seg.srcPort,
      dstPort: seg.dstPort,
      file,
      header,
      total,
      parts: Math.ceil(total / TCP_MSS),
      sent: 0,
      acked: 0,
      ackNo: seg.seq + tcpLen(seg),
      win: seg.win ?? 65535,
      finSent: false,
    };
    this.transfers.set(this.key(pkt, seg), tr);
    this.dev.note(t('sim.services.fileStart', { file: file.name, size: file.size, parts: tr.parts, mss: TCP_MSS }));
    this.send(tr);
  }

  /** So viele Segmente senden, wie ins Fenster passen */
  private send(tr: Transfer): void {
    while (tr.sent < tr.total && tr.sent - tr.acked < tr.win) {
      const off = tr.sent;
      const len = Math.min(TCP_MSS, tr.total - off, tr.win - (tr.sent - tr.acked));
      const bytes = Math.max(0, off + len - tr.header) - Math.max(0, off - tr.header);
      const last = off + len >= tr.total;
      this.dev.reply(tr.pkt, {
        kind: 'TCP',
        srcPort: tr.dstPort,
        dstPort: tr.srcPort,
        flags: last ? ['PSH', 'ACK'] : ['ACK'],
        seq: 1 + off,
        ack: tr.ackNo,
        len,
        data: { file: tr.file.name, part: Math.floor(off / TCP_MSS) + 1, parts: tr.parts, bytes, offset: Math.max(0, off - tr.header), size: tr.file.size },
        ...(off === 0 ? { http: { kind: 'HTTP' as const, status: 200, file: tr.file.name, size: tr.file.size } } : {}),
      });
      tr.sent += len;
    }
  }

  /** Segment eines laufenden Downloads (ACK, FIN, RST); false = gehört zu keinem Download */
  handle(pkt: IpPacket, seg: TcpSegment): boolean {
    const key = this.key(pkt, seg);
    const tr = this.transfers.get(key);
    if (!tr || seg.flags.includes('SYN')) {
      if (tr) this.transfers.delete(key); // neue Verbindung mit demselben Port
      return false;
    }
    tr.pkt = pkt;
    if (seg.flags.includes('RST')) {
      this.transfers.delete(key);
      return true;
    }
    if (seg.flags.includes('FIN')) {
      // Client baut ab: FIN bestätigen und selbst schließen (FIN, ACK)
      tr.ackNo = seg.seq + 1;
      tr.finSent = true;
      this.dev.reply(pkt, { kind: 'TCP', srcPort: tr.dstPort, dstPort: tr.srcPort, flags: ['FIN', 'ACK'], seq: 1 + tr.total, ack: tr.ackNo });
      return true;
    }
    if (tr.finSent) {
      // letztes ACK des Clients auf unser FIN: Verbindung zu
      if (seg.ack >= 2 + tr.total) this.transfers.delete(key);
      return true;
    }
    tr.acked = Math.max(tr.acked, Math.min(tr.total, seg.ack - 1));
    tr.win = seg.win ?? tr.win;
    this.send(tr);
    return true;
  }

  /** Laufende Downloads für den Status-Reiter */
  rows(): string[][] {
    return [...this.transfers.values()].map((tr) => [tr.file.name, `${tr.pkt.src}:${tr.srcPort}`, `${Math.max(0, tr.acked - tr.header)} / ${tr.file.size}`]);
  }
}

/** Datei zum Pfad suchen (/bericht.pdf → bericht.pdf, Groß-/Kleinschreibung egal) */
export function findFile(files: HttpFile[] | undefined, path: string): HttpFile | null {
  const name = path.replace(/^\/+/, '').split('?')[0].toLowerCase();
  return (name && files?.find((f) => f.name.toLowerCase() === name)) || null;
}

/**
 * Minimaler Webserver: beantwortet SYN mit SYN/ACK und GET mit der Seite (IPv4 und IPv6).
 * Mit Dateien: GET auf eine Datei startet einen Download in mehreren Segmenten (siehe FileServer).
 */
export function serveHttp(
  dev: L3Device,
  pkt: IpPacket,
  seg: TcpSegment,
  page: (host: string, path: string) => string | null,
  files?: { server: FileServer; list: HttpFile[] | undefined },
): void {
  if (files?.server.handle(pkt, seg)) return;
  // Sequenznummern relativ ab 0: Der Server bestätigt alle Bytes, die er bekommen hat
  const reply = (flags: TcpFlag[], http?: HttpMessage) =>
    dev.reply(pkt, { kind: 'TCP', srcPort: seg.dstPort, dstPort: seg.srcPort, flags, seq: seg.ack, ack: seg.seq + Math.max(1, tcpLen(seg)), http });
  if (seg.flags.includes('SYN')) {
    reply(['SYN', 'ACK']);
  } else if (seg.http?.method === 'GET') {
    const file = files ? findFile(files.list, seg.http.path ?? '/') : null;
    if (file && files) {
      files.server.start(pkt, seg, file);
      return;
    }
    const body = page(seg.http.host ?? '', seg.http.path ?? '/');
    reply(
      ['PSH', 'ACK'],
      body === null
        ? { kind: 'HTTP', status: 404, body: '<h1>404 – Nicht gefunden</h1>' }
        : { kind: 'HTTP', status: 200, body },
    );
  }
}

// ---------- DHCPv6 ----------

export const DHCP6_GROUP = ALL_DHCP6_SERVERS;

export class Dhcp6Server {
  /** MAC → vergebene IPv6-Adresse */
  readonly leases = new Map<string, string>();

  allocate(pool: Dhcp6PoolConfig, mac: string, isTaken: (ip: string) => boolean): string | null {
    const base = parseIp6(pool.prefix);
    const start = parseInt(pool.start || '100', 16);
    if (base === null || !Number.isFinite(start)) return null;
    const existing = this.leases.get(mac);
    if (existing && sameNet6(existing, pool.prefix, pool.len)) return existing;
    const used = new Set(this.leases.values());
    for (let i = 0; i < Math.max(1, pool.count); i++) {
      const ip = formatIp6(base + BigInt(start + i));
      if (!used.has(ip) && !isTaken(ip)) return ip;
    }
    return null;
  }

  reset(): void {
    this.leases.clear();
  }
}

/**
 * DHCPv6-Server: SOLICIT → ADVERTISE, REQUEST → REPLY (Adresse + DNS) und
 * INFORMATION-REQUEST → REPLY (nur DNS, "stateless"). Antwortet direkt an die Link-Local-Adresse des Clients.
 */
export function serveDhcp6(dev: L3Device, server: Dhcp6Server, pool: Dhcp6PoolConfig, pkt: Ipv6Packet, msg: Dhcp6Message, port: number): void {
  if (msg.op === 'ADVERTISE' || msg.op === 'REPLY') {
    dev.drop(t('sim.services.serverReply6', { op: msg.op }));
    return;
  }
  const serverId = dev.global6(port) ?? dev.linkLocalOf(port);
  if (msg.op === 'REQUEST' && msg.serverId && !eq6(msg.serverId, serverId)) {
    dev.drop(t('sim.services.otherServer6', { server: msg.serverId ?? '' }));
    return;
  }
  const answer = (op: Dhcp6Message['op'], extra: Partial<Dhcp6Message>) =>
    dev.sendIp6(
      {
        kind: 'IPv6',
        src: dev.linkLocalOf(port),
        dst: pkt.src,
        hopLimit: 255,
        payload: { kind: 'UDP', srcPort: 547, dstPort: 546, payload: { kind: 'DHCPv6', op, xid: msg.xid, clientMac: msg.clientMac, serverId, ...extra } },
      },
      port,
    );
  const dns = isValidIp6(pool.dns) ? norm6(pool.dns) : undefined;
  if (msg.op === 'INFORMATION-REQUEST') {
    answer('REPLY', { dns });
    return;
  }
  const ip = server.allocate(pool, msg.clientMac, (x) => dev.isLocalIp6(x));
  if (!ip) {
    dev.note(t('sim.services.poolFull6'));
    return;
  }
  server.leases.set(msg.clientMac, ip);
  answer(msg.op === 'SOLICIT' ? 'ADVERTISE' : 'REPLY', { address: ip, prefixLen: pool.len, dns });
}

const HTML_ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => HTML_ESC[c] ?? c);
}

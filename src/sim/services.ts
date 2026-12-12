// Server-Dienste, die von Server, Router und Internet gemeinsam genutzt werden.
import type { L3Device } from './l3';
import type { Dhcp6Message, DhcpMessage, DnsMessage, HttpMessage, IpPacket, Ipv6Packet, TcpFlag, TcpSegment, UdpDatagram } from '../net/packets';
import type { Dhcp6PoolConfig, DhcpPoolConfig, DnsRecord } from '../model/topology';
import { BROADCAST_IP, intToIp, isValidIp, isValidMask, parseIp, sameSubnet } from '../net/addr';
import { ALL_DHCP6_SERVERS, eq6, formatIp6, isValidIp6, norm6, parseIp6, sameNet6 } from '../net/ipv6';
import { t } from '../i18n';

export class DhcpServer {
  /** MAC → vergebene IP */
  readonly leases = new Map<string, string>();
  /** Von Clients per DECLINE gemeldete, bereits benutzte Adressen */
  readonly declined = new Set<string>();

  allocate(pool: DhcpPoolConfig, mac: string, isTaken: (ip: string) => boolean): string | null {
    const start = parseIp(pool.start);
    if (start === null) return null;
    // Bestehende Vergabe nur, wenn sie zu diesem Bereich gehört (Gerät kann das Netz gewechselt haben)
    const existing = this.leases.get(mac);
    const n = existing ? parseIp(existing) : null;
    if (existing && n !== null && n >= start && n < start + Math.max(1, pool.count) && !this.declined.has(existing)) return existing;
    const used = new Set(this.leases.values());
    for (let i = 0; i < Math.max(1, pool.count); i++) {
      const ip = intToIp(start + i);
      if (!used.has(ip) && !this.declined.has(ip) && !isTaken(ip)) return ip;
    }
    return null;
  }

  reset(): void {
    this.leases.clear();
    this.declined.clear();
  }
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
): void {
  if (msg.op === 'DECLINE') {
    if (msg.serverIp && msg.serverIp !== serverIp) return;
    if (msg.yourIp) {
      server.declined.add(msg.yourIp);
      if (server.leases.get(msg.clientMac) === msg.yourIp) server.leases.delete(msg.clientMac);
      dev.note(t('sim.services.declined', { ip: msg.yourIp ?? '' }));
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
  // Bereichsauswahl wie bei echten Servern: Der Pool muss zum Netz des Clients passen –
  // ohne Relay ist das das eigene Netz, mit Relay das Netz der GIADDR.
  const scope = msg.relayIp ?? serverIp;
  const pool = selectPool(pools, scope);
  if (!pool) {
    if (msg.relayIp && msg.op === 'DISCOVER') dev.note(t('sim.services.noPoolRelay', { relay: msg.relayIp }));
    dev.drop(t('sim.services.noPool', { scope }));
    return;
  }
  // Belegt: Gateway, DNS, eigene Adressen und Adressen, die laut ARP-Tabelle ein anderes Gerät nutzt
  const ip = server.allocate(pool, msg.clientMac, (x) => {
    if (x === pool.gateway || x === pool.dns || dev.isLocalIp(x)) return true;
    const known = dev.arp.get(x);
    return !!known && known.mac !== msg.clientMac;
  });
  if (!ip) {
    dev.note(t('sim.services.poolFull', { name: pool.name ? t('sim.services.poolName', { name: pool.name }) : '' }));
    return;
  }
  server.leases.set(msg.clientMac, ip);
  const reply: DhcpMessage = {
    kind: 'DHCP',
    op: msg.op === 'DISCOVER' ? 'OFFER' : 'ACK',
    xid: msg.xid,
    clientMac: msg.clientMac,
    yourIp: ip,
    serverIp,
    mask: isValidMask(pool.mask) ? pool.mask : '255.255.255.0',
    gateway: pool.gateway,
    dns: pool.dns,
  };
  if (msg.relayIp) {
    // Antwort per Unicast an das Relay (Router), das sie ins Netz des Clients weitergibt
    reply.relayIp = msg.relayIp;
    reply.hops = msg.hops;
    dev.sendIp({ kind: 'IPv4', src: serverIp, dst: msg.relayIp, ttl: 64, payload: { kind: 'UDP', srcPort: 67, dstPort: 67, payload: reply } });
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

/** DNS-Antwort – über IPv4 oder IPv6, je nachdem, wie die Anfrage kam */
export function replyDns(dev: L3Device, pkt: IpPacket, udp: UdpDatagram, msg: DnsMessage, answer: string | null, cname: string[] = []): void {
  dev.reply(pkt, {
    kind: 'UDP',
    srcPort: 53,
    dstPort: udp.srcPort,
    payload: { kind: 'DNS', id: msg.id, name: msg.name, qtype: msg.qtype ?? 'A', response: true, answer, ...(cname.length ? { cname } : {}) },
  });
}

/** Minimaler Webserver: beantwortet SYN mit SYN/ACK und GET mit der Seite (IPv4 und IPv6). */
export function serveHttp(
  dev: L3Device,
  pkt: IpPacket,
  seg: TcpSegment,
  page: (host: string, path: string) => string | null,
): void {
  const reply = (flags: TcpFlag[], http?: HttpMessage) =>
    dev.reply(pkt, { kind: 'TCP', srcPort: seg.dstPort, dstPort: seg.srcPort, flags, seq: seg.ack, ack: seg.seq + 1, http });
  if (seg.flags.includes('SYN')) {
    reply(['SYN', 'ACK']);
  } else if (seg.http?.method === 'GET') {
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

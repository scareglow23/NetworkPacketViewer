// Server-Dienste, die von Server, Router und Internet gemeinsam genutzt werden.
import type { L3Device } from './l3';
import type { DhcpMessage, DnsMessage, HttpMessage, Ipv4Packet, TcpFlag, TcpSegment, UdpDatagram } from '../net/packets';
import type { DhcpPoolConfig, DnsRecord } from '../model/topology';
import { BROADCAST_IP, intToIp, isValidIp, isValidMask, parseIp, sameSubnet } from '../net/addr';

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
      dev.note(`DHCP: ${msg.yourIp} ist bereits in Benutzung (DECLINE) – wird nicht mehr vergeben`);
    }
    return;
  }
  if (msg.op !== 'DISCOVER' && msg.op !== 'REQUEST') {
    dev.drop(`DHCP ${msg.op} ist eine Server-Antwort – hier ignoriert`);
    return;
  }
  if (msg.op === 'REQUEST' && msg.serverIp && msg.serverIp !== serverIp) {
    dev.drop(`REQUEST gilt dem DHCP-Server ${msg.serverIp}`); // Client hat anderen Server gewählt
    return;
  }
  // Bereichsauswahl wie bei echten Servern: Der Pool muss zum Netz des Clients passen –
  // ohne Relay ist das das eigene Netz, mit Relay das Netz der GIADDR.
  const scope = msg.relayIp ?? serverIp;
  const pool = selectPool(pools, scope);
  if (!pool) {
    if (msg.relayIp && msg.op === 'DISCOVER') dev.note(`DHCP: Kein Bereich (Pool) für das Netz von ${msg.relayIp} – Anfrage über Relay wird nicht beantwortet`);
    dev.drop(`kein DHCP-Bereich für das Netz von ${scope}`);
    return;
  }
  // Belegt: Gateway, DNS, eigene Adressen und Adressen, die laut ARP-Tabelle ein anderes Gerät nutzt
  const ip = server.allocate(pool, msg.clientMac, (x) => {
    if (x === pool.gateway || x === pool.dns || dev.isLocalIp(x)) return true;
    const known = dev.arp.get(x);
    return !!known && known.mac !== msg.clientMac;
  });
  if (!ip) {
    dev.note(`DHCP: Keine freie Adresse mehr im Pool${pool.name ? ` „${pool.name}“` : ''}`);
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

export function lookupRecord(records: DnsRecord[], name: string): string | null {
  const n = name.trim().toLowerCase();
  return records.find((r) => r.name.trim().toLowerCase() === n)?.ip ?? null;
}

export function replyDns(dev: L3Device, pkt: Ipv4Packet, udp: UdpDatagram, msg: DnsMessage, answer: string | null): void {
  dev.sendIp({
    kind: 'IPv4',
    src: pkt.dst,
    dst: pkt.src,
    ttl: 128,
    payload: {
      kind: 'UDP',
      srcPort: 53,
      dstPort: udp.srcPort,
      payload: { kind: 'DNS', id: msg.id, name: msg.name, response: true, answer },
    },
  });
}

/** Minimaler Webserver: beantwortet SYN mit SYN/ACK und GET mit der Seite. */
export function serveHttp(
  dev: L3Device,
  pkt: Ipv4Packet,
  seg: TcpSegment,
  page: (host: string, path: string) => string | null,
): void {
  const reply = (flags: TcpFlag[], http?: HttpMessage) =>
    dev.sendIp({
      kind: 'IPv4',
      src: pkt.dst,
      dst: pkt.src,
      ttl: 128,
      payload: { kind: 'TCP', srcPort: seg.dstPort, dstPort: seg.srcPort, flags, seq: seg.ack, ack: seg.seq + 1, http },
    });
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

const HTML_ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => HTML_ESC[c] ?? c);
}

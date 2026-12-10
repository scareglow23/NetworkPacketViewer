// Router: Weiterleitung zwischen Netzen, statische Routen, Default-Route, NAT (PAT) am WAN-Port, DHCP-Server.
import { L3Device } from '../l3';
import type { StatusTable } from '../device';
import type { DhcpMessage, IcmpType, IpPacket, Ipv4Packet, Ipv6Packet, UdpDatagram } from '../../net/packets';
import type { Route6Config, RouteConfig } from '../../model/topology';
import { ALL_NODES, eq6, isLinkLocal, isValidIp6, network6, norm6, sameNet6 } from '../../net/ipv6';
import { BROADCAST_IP, isValidIp, isValidMask, networkAddress, prefixLength, sameSubnet } from '../../net/addr';
import { DhcpServer, Dhcp6Server, serveDhcp, serveDhcp6 } from '../services';
import { decide, describeRule, flowKey, type FirewallDecision } from '../firewall';

export const WAN = 2;

interface NatEntry {
  proto: string;
  insideIp: string;
  insidePort: number;
  publicPort: number;
}

export class RouterDevice extends L3Device {
  protected defaultTtl = 255;
  readonly dhcpServer = new DhcpServer();
  readonly dhcp6Server = new Dhcp6Server();
  private natOut = new Map<string, NatEntry>();
  private natIn = new Map<string, NatEntry>();
  private natNext = 1024;
  /** Firewall: erlaubte Verbindungen (Hinrichtung) und Trefferzähler je Regel */
  private fwFlows = new Set<string>();
  readonly fwHits = new Map<number, number>();

  reset(): void {
    this.fwFlows.clear();
    this.fwHits.clear();
    super.reset();
    this.dhcpServer.reset();
    this.dhcp6Server.reset();
    this.natOut.clear();
    this.natIn.clear();
    this.natNext = 1024;
  }

  protected routes(): RouteConfig[] {
    return this.cfg.routes ?? [];
  }

  // ---------- IPv6 ----------

  protected defaultHopLimit = 64;

  protected isRouter6(): boolean {
    return true;
  }

  protected routes6(): Route6Config[] {
    return this.cfg.routes6 ?? [];
  }

  /** Router Advertisement: Präfix der Schnittstelle an alle Knoten (für SLAAC), Absender = Link-Local des Routers */
  sendRA(port: number, dst = ALL_NODES): void {
    const g = this.global6(port);
    const p = this.cfg.ports[port];
    if (!g || !p?.ra) return;
    this.sendIp6(
      {
        kind: 'IPv6',
        src: this.linkLocalOf(port),
        dst,
        hopLimit: 255,
        payload: {
          kind: 'ICMPv6',
          type: 'ra',
          prefix: network6(g, this.prefixLen6(port)),
          prefixLen: this.prefixLen6(port),
          mac: p.mac,
          // Flags je nach Adressvergabe: M = Adresse per DHCPv6, O = DNS per DHCPv6
          managed: p.raMode === 'dhcp6',
          other: p.raMode === 'dhcp6' || p.raMode === 'slaac-dhcp6',
        },
      },
      port,
    );
  }

  /** Unaufgeforderte Router Advertisements an allen Schnittstellen mit aktivem RA */
  announceRA(): void {
    if (!this.v6) return;
    this.cfg.ports.forEach((p, i) => {
      if (p.ra && this.global6(i) && this.engine.peerOf(this.cfg.id, p.parent ?? i)) this.sendRA(i);
    });
  }

  protected onIpv6Changed(): void {
    this.announceRA();
  }

  protected onRouterSolicit(pkt: Ipv6Packet, port: number): void {
    const m = pkt.payload;
    if (m.kind === 'ICMPv6' && m.mac && !eq6(pkt.src, '::')) this.learn6(pkt.src, m.mac, port);
    if (!this.cfg.ports[port]?.ra || !this.global6(port)) {
      this.drop(`Router Solicitation – an ${this.cfg.ports[port]?.name} sind keine Router Advertisements eingeschaltet`);
      return;
    }
    this.sendRA(port);
  }

  protected forward6(pkt: Ipv6Packet, inPort: number): void {
    if (isLinkLocal(pkt.dst) || isLinkLocal(pkt.src)) {
      this.drop('Link-Local-Adressen werden nicht geroutet');
      return;
    }
    if (pkt.hopLimit <= 1) {
      this.note(`Hop Limit abgelaufen – IPv6-Paket an ${pkt.dst} verworfen`);
      this.drop('Hop Limit abgelaufen');
      this.icmp6Error(pkt, inPort, 'time-exceeded');
      return;
    }
    pkt.hopLimit -= 1;
    if (!this.route6(pkt.dst)) {
      this.noRoute(pkt.dst);
      this.drop(`keine IPv6-Route zu ${pkt.dst}`);
      this.icmp6Error(pkt, inPort, 'unreachable');
      return;
    }
    this.sendIp6(pkt);
  }

  private icmp6Error(pkt: Ipv6Packet, inPort: number, type: 'time-exceeded' | 'unreachable'): void {
    const m = pkt.payload;
    if (m.kind === 'ICMPv6' && m.type !== 'echo-request') return; // keine Fehlermeldung auf Fehlermeldungen/NDP
    const id = m.kind === 'ICMPv6' ? m.id ?? 0 : 0;
    const seq = m.kind === 'ICMPv6' ? m.seq ?? 0 : 0;
    this.sendIp6({
      kind: 'IPv6',
      src: this.srcFor6(inPort, pkt.src),
      dst: pkt.src,
      hopLimit: this.defaultHopLimit,
      payload: { kind: 'ICMPv6', type, original: { dst: pkt.dst, id, seq } },
    });
  }

  get natEnabled(): boolean {
    return !!this.cfg.nat && this.portConfigured(WAN);
  }

  protected handleIp(pkt: Ipv4Packet, port: number): void {
    // NAT zuerst (Rückweg → innere Adresse), dann Firewall: Regeln sehen die echten Ziel-Adressen im LAN
    const natted = this.natEnabled && port === WAN && pkt.dst === this.cfg.ports[WAN].ip && this.natInbound(pkt);
    const fw = this.firewallDecision(pkt, port);
    if (fw && !fw.allow) {
      this.fwHits.set(fw.rule, (this.fwHits.get(fw.rule) ?? 0) + 1);
      this.note(`Firewall: Paket ${pkt.src} → ${pkt.dst} gesperrt (${fw.reason})`);
      this.drop(`Firewall – ${fw.reason}`);
      return;
    }
    if (fw) this.fwHits.set(fw.rule, (this.fwHits.get(fw.rule) ?? 0) + 1);
    if (natted) {
      this.forward(pkt, port);
      return;
    }
    super.handleIp(pkt, port);
  }

  /** Firewall-Entscheidung für ein eingehendes IPv4-Paket (null = Firewall aus) – ohne Nebenwirkungen */
  firewallDecision(pkt: Ipv4Packet, port: number): FirewallDecision | null {
    const fw = this.cfg.firewall;
    if (!fw?.enabled) return null;
    return decide(fw, pkt, this.cfg.ports[port]?.name ?? '', this.fwFlows);
  }

  /** Für die OSI-Ansicht: Wie würde die Firewall ein empfangenes Paket behandeln? (inkl. NAT-Rückübersetzung) */
  firewallPreview(pkt: Ipv4Packet, port: number): FirewallDecision | null {
    if (!this.cfg.firewall?.enabled) return null;
    const copy = structuredClone(pkt);
    if (this.natEnabled && port === WAN && copy.dst === this.cfg.ports[WAN].ip) this.natInbound(copy);
    return this.firewallDecision(copy, port);
  }

  protected forward(pkt: Ipv4Packet, inPort: number): void {
    if (pkt.ttl <= 1) {
      this.note(`TTL abgelaufen – Paket an ${pkt.dst} verworfen`);
      this.drop('TTL abgelaufen');
      this.icmpError(pkt, inPort, 'time-exceeded');
      return;
    }
    pkt.ttl -= 1;
    const r = this.route(pkt.dst);
    if (!r) {
      this.noRoute(pkt.dst);
      this.drop(`keine Route zu ${pkt.dst}`);
      this.icmpError(pkt, inPort, 'unreachable');
      return;
    }
    // Stateful: weitergeleitete Verbindung merken (vor NAT – mit den inneren Adressen)
    if (this.cfg.firewall?.enabled) {
      const k = flowKey(pkt);
      if (k) this.fwFlows.add(k);
    }
    if (this.natEnabled && inPort !== WAN && r.port === WAN) this.natOutbound(pkt);
    this.sendIp(pkt);
  }

  private icmpError(pkt: Ipv4Packet, inPort: number, type: IcmpType): void {
    const pl = pkt.payload;
    if (pl.kind === 'ICMP' && pl.type !== 'echo-request') return; // keine Fehlermeldung auf Fehlermeldungen
    const src = this.cfg.ports[inPort]?.ip;
    if (!src || !isValidIp(pkt.src) || pkt.src === '0.0.0.0') return;
    this.sendIp({
      kind: 'IPv4',
      src,
      dst: pkt.src,
      ttl: this.defaultTtl,
      payload: {
        kind: 'ICMP',
        type,
        id: 0,
        seq: 0,
        original: { dst: pkt.dst, id: pl.kind === 'ICMP' ? pl.id : 0, seq: pl.kind === 'ICMP' ? pl.seq : 0 },
      },
    });
  }

  // ---------- NAT / PAT ----------

  private natOutbound(pkt: Ipv4Packet): void {
    const pl = pkt.payload;
    let proto: string;
    let insidePort: number;
    if (pl.kind === 'ICMP') {
      if (pl.type !== 'echo-request') return;
      proto = 'ICMP';
      insidePort = pl.id;
    } else {
      proto = pl.kind;
      insidePort = pl.srcPort;
    }
    const outKey = `${proto}:${pkt.src}:${insidePort}`;
    let e = this.natOut.get(outKey);
    if (!e) {
      e = { proto, insideIp: pkt.src, insidePort, publicPort: this.natNext++ };
      if (this.natNext > 65000) this.natNext = 1024;
      this.natOut.set(outKey, e);
      this.natIn.set(`${proto}:${e.publicPort}`, e);
    }
    pkt.src = this.cfg.ports[WAN].ip;
    if (pl.kind === 'ICMP') pl.id = e.publicPort;
    else pl.srcPort = e.publicPort;
  }

  private natInbound(pkt: Ipv4Packet): boolean {
    const pl = pkt.payload;
    let key: string;
    if (pl.kind === 'ICMP') {
      if (pl.type === 'echo-reply') key = `ICMP:${pl.id}`;
      else if (pl.original) key = `ICMP:${pl.original.id}`;
      else return false;
    } else {
      key = `${pl.kind}:${pl.dstPort}`;
    }
    const e = this.natIn.get(key);
    if (!e) return false;
    pkt.dst = e.insideIp;
    if (pl.kind === 'ICMP') {
      if (pl.type === 'echo-reply') pl.id = e.insidePort;
      else if (pl.original) pl.original.id = e.insidePort;
    } else {
      pl.dstPort = e.insidePort;
    }
    return true;
  }

  // ---------- DHCP-Server ----------

  protected servesDhcp6(): boolean {
    return !!this.cfg.dhcp6Pool?.enabled;
  }

  protected onUdp(pkt: IpPacket, udp: UdpDatagram, port: number): void {
    const m = udp.payload;
    // DHCPv6-Server des Routers: bedient die Schnittstelle, in deren Netz der Bereich liegt
    if (m.kind === 'DHCPv6' && udp.dstPort === 547 && pkt.kind === 'IPv6') {
      const pool = this.cfg.dhcp6Pool;
      const g = this.global6(port);
      if (pool?.enabled && g && sameNet6(pool.prefix, g, this.prefixLen6(port))) serveDhcp6(this, this.dhcp6Server, pool, pkt, m, port);
      else this.drop(`DHCPv6 ${m.op}: kein DHCPv6-Bereich für das Netz an ${this.cfg.ports[port]?.name}`);
      return;
    }
    if (pkt.kind !== 'IPv4' || m.kind !== 'DHCP' || udp.dstPort !== 67) {
      this.drop(`kein Dienst auf UDP-Port ${udp.dstPort}`);
      return;
    }

    // 1) Antwort eines DHCP-Servers an dieses Relay → als Broadcast ins Netz des Clients
    if ((m.op === 'OFFER' || m.op === 'ACK') && m.relayIp && this.isLocalIp(m.relayIp)) {
      const out = this.cfg.ports.findIndex((p) => p.ip === m.relayIp);
      if (out < 0) return;
      this.note(`DHCP-Relay: ${m.op} vom Server ${pkt.src} wird an ${this.cfg.ports[out].name} weitergegeben`);
      this.sendIp(
        { kind: 'IPv4', src: m.relayIp, dst: BROADCAST_IP, ttl: 64, payload: { kind: 'UDP', srcPort: 67, dstPort: 68, payload: m } },
        out,
      );
      return;
    }

    if (!this.portConfigured(port) || (m.op !== 'DISCOVER' && m.op !== 'REQUEST' && m.op !== 'DECLINE')) {
      this.drop(`DHCP ${m.op} – hier ignoriert`);
      return;
    }
    const iface = this.cfg.ports[port];

    // 2) Eigener DHCP-Server: bedient nur das Netz, in dem der Pool liegt
    const pool = this.cfg.dhcpPool;
    if (pool?.enabled && isValidIp(pool.start) && sameSubnet(pool.start, iface.ip, iface.mask)) {
      serveDhcp(this, this.dhcpServer, [pool], m, port, iface.ip);
      return;
    }

    // 3) DHCP-Relay (ip helper-address): Broadcast des Clients als Unicast an den DHCP-Server
    const helper = iface.helper?.trim() ?? '';
    if (pkt.dst === BROADCAST_IP && iface.relay && isValidIp(helper) && (m.hops ?? 0) < 4) {
      const fwd: DhcpMessage = { ...m, relayIp: m.relayIp ?? iface.ip, hops: (m.hops ?? 0) + 1 };
      this.note(`DHCP-Relay: ${m.op} aus ${iface.name} wird an den DHCP-Server ${helper} weitergeleitet`);
      this.sendIp({ kind: 'IPv4', src: iface.ip, dst: helper, ttl: 64, payload: { kind: 'UDP', srcPort: 67, dstPort: 67, payload: fwd } });
      return;
    }
    this.drop(`DHCP ${m.op}: Router hat hier weder DHCP-Server noch DHCP-Relay – Broadcast endet am Router`);
  }

  /** Firewall-Regeln mit Trefferzähler */
  private firewallStatus(): StatusTable[] {
    const fw = this.cfg.firewall;
    if (!fw?.enabled) return [];
    const hits = (i: number) => String(this.fwHits.get(i) ?? 0);
    return [
      {
        title: 'Firewall (IPv4)',
        head: ['#', 'Regel', 'Treffer'],
        rows: [
          ...fw.rules.map((r, i) => [String(i + 1), describeRule(r), hits(i)]),
          ...(fw.stateful ? [['–', 'Antworten auf erlaubte Verbindungen (stateful)', hits(-2)]] : []),
          ['–', `sonst: ${fw.defaultAction === 'allow' ? 'erlauben' : 'sperren'}`, hits(-1)],
        ],
      },
    ];
  }

  status(): StatusTable[] {
    const ports = this.cfg.ports;
    const rows: string[][] = [];
    ports.forEach((p, i) => {
      if (this.portConfigured(i)) rows.push(['C', `${networkAddress(p.ip, p.mask)}/${prefixLength(p.mask)}`, 'direkt', p.name]);
    });
    for (const r of this.routes()) {
      if (!isValidIp(r.network) || !isValidMask(r.mask) || !isValidIp(r.nextHop)) continue;
      const p = this.connectedPort(r.nextHop);
      rows.push(['S', `${r.network}/${prefixLength(r.mask)}`, r.nextHop, p !== null ? ports[p].name : '(Next Hop nicht erreichbar)']);
    }
    if (isValidIp(this.cfg.gateway)) {
      const p = this.connectedPort(this.cfg.gateway);
      rows.push(['S*', '0.0.0.0/0', this.cfg.gateway, p !== null ? ports[p].name : '(Next Hop nicht erreichbar)']);
    }
    const tables: StatusTable[] = [
      { title: 'Routingtabelle (C = direkt, S = statisch, S* = Default-Route)', head: ['Typ', 'Netz', 'Next Hop', 'Schnittstelle'], rows },
    ];
    if (this.cfg.nat) {
      const wan = ports[WAN]?.ip || '?';
      tables.push({
        title: 'NAT-Tabelle',
        head: ['Protokoll', 'Innen (privat)', 'Außen (öffentlich)'],
        rows: [...this.natOut.values()].map((e) => [e.proto, `${e.insideIp}:${e.insidePort}`, `${wan}:${e.publicPort}`]),
      });
    }
    if (this.v6) {
      const rows6: string[][] = [];
      ports.forEach((p, i) => {
        const g = this.global6(i);
        if (g) rows6.push(['C', `${network6(g, this.prefixLen6(i))}/${this.prefixLen6(i)}`, 'direkt', p.name]);
      });
      for (const r of this.routes6()) {
        if (!isValidIp6(r.prefix) || !isValidIp6(r.nextHop)) continue;
        rows6.push([r.len === 0 ? 'S*' : 'S', `${norm6(r.prefix)}/${r.len}`, norm6(r.nextHop), '']);
      }
      tables.push({ title: 'IPv6-Routingtabelle', head: ['Typ', 'Präfix', 'Next Hop', 'Schnittstelle'], rows: rows6 });
      tables.push({
        title: 'IPv6-Adressen',
        head: ['Schnittstelle', 'Link-Local', 'Global', 'RA'],
        rows: ports.map((p, i) => [p.name, this.linkLocalOf(i), this.global6(i) ? `${this.global6(i)}/${this.prefixLen6(i)}` : '–', p.ra ? 'an' : 'aus']),
      });
    }
    const relays = ports.filter((p) => p.relay);
    if (relays.length) {
      tables.push({
        title: 'DHCP-Relay (ip helper-address)',
        head: ['Schnittstelle', 'DHCP-Server'],
        rows: relays.map((p) => [p.name, p.helper || '(keine Server-IP)']),
      });
    }
    if (this.cfg.dhcpPool?.enabled) {
      tables.push({ title: 'DHCP-Vergaben', head: ['MAC-Adresse', 'IP-Adresse'], rows: [...this.dhcpServer.leases] });
    }
    if (this.v6 && this.cfg.dhcp6Pool?.enabled) {
      tables.push({ title: 'DHCPv6-Vergaben', head: ['Client (MAC)', 'IPv6-Adresse'], rows: [...this.dhcp6Server.leases] });
    }
    return [...tables, ...this.firewallStatus(), ...super.status()];
  }
}

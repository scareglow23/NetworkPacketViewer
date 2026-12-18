// Gemeinsame Schicht-3-Logik für alle Geräte mit IP-Adressen (Endgeräte, Server, Router, Internet):
// ARP, Routing-Entscheidung, Versand, lokale Zustellung, Echo-Antworten.
import { SimDevice, type StatusTable } from './device';
import type { ArpPacket, EspPacket, Frame, Icmp6Message, IcmpMessage, IpPacket, Ipv4Packet, Ipv6Packet, TcpSegment, UdpDatagram } from '../net/packets';
import {
  ALL_DHCP6_SERVERS,
  ALL_NODES,
  ALL_ROUTERS,
  UNSPECIFIED,
  eq6,
  isLinkLocal,
  isMulticast6,
  isMulticastMac,
  isValidIp6,
  linkLocal,
  multicastMac,
  norm6,
  sameNet6,
  solicitedNode,
} from '../net/ipv6';
import {
  BROADCAST_IP,
  BROADCAST_MAC,
  ZERO_MAC,
  isValidIp,
  isValidMask,
  prefixLength,
  sameSubnet,
} from '../net/addr';
import type { Route6Config, RouteConfig } from '../model/topology';
import { t } from '../i18n';

export const ARP_TIMEOUT = 20;
/** Wartezeit auf eine Echo-Antwort (ping/tracert) */
export const PING_TIMEOUT = 40;

export type EchoResult =
  | { kind: 'reply' | 'ttl' | 'unreachable'; from: string; ttl: number; time: number }
  | { kind: 'timeout' }
  | { kind: 'noroute' };

export interface RouteResult {
  port: number;
  nextHop: string;
}

interface PendingArp {
  port: number;
  packets: Ipv4Packet[];
  timer: number;
}

/** Ein Eintrag im MAC-Filter der Netzwerkkarte (IPv6) */
export interface MacFilterEntry {
  mac: string;
  kind: 'own' | 'broadcast' | 'allNodes' | 'allRouters' | 'dhcp6' | 'solicited';
  /** Multicast-Gruppe (IPv6), zu der die MAC gehört */
  group?: string;
  /** Solicited-Node: eigene Adressen, für die diese Gruppe abonniert ist */
  addrs?: string[];
}

export abstract class L3Device extends SimDevice {
  readonly arp = new Map<string, { mac: string; port: number }>();
  private readonly pending = new Map<string, PendingArp>();
  private ephemeral = 49152;
  /** Wartende ping/tracert-Anfragen (IPv4 und IPv6), Schlüssel "id:seq" */
  private readonly icmpWaiters = new Map<string, (r: { kind: 'reply' | 'ttl' | 'unreachable'; from: string; ttl: number }) => void>();
  private echoId = 1;
  protected defaultTtl = 128;
  /** Fingerabdruck der eigenen Adressen, um echte Adressänderungen zu erkennen */
  private ifaceSig = this.addressSignature();

  private ifaceSig6 = this.addressSignature6();

  reset(): void {
    this.clearCaches();
    this.clearCaches6();
    this.icmpWaiters.clear();
  }

  // ---------- Echo (ping/tracert) ----------

  /** Neue Kennung für eine ping-/tracert-Sitzung */
  nextEchoId(): number {
    return this.echoId++;
  }

  /** Sendet einen Echo Request (IPv4 oder IPv6) und meldet Antwort, Fehler oder Zeitüberschreitung. */
  echo(dst: string, id: number, seq: number, ttl: number, cb: (r: EchoResult) => void, src4 = ''): void {
    const key = `${id}:${seq}`;
    const t0 = this.engine.time;
    let finished = false;
    let timer = 0;
    const finish = (r: EchoResult) => {
      if (finished) return;
      finished = true;
      this.icmpWaiters.delete(key);
      this.engine.clearTimer(timer);
      cb(r);
    };
    timer = this.engine.setTimer(PING_TIMEOUT, () => finish({ kind: 'timeout' }));
    this.icmpWaiters.set(key, (r) => finish({ ...r, time: this.engine.time - t0 }));
    let ok: boolean;
    if (isValidIp6(dst)) {
      ok = this.sendIp6({ kind: 'IPv6', src: '', dst: norm6(dst), hopLimit: ttl, payload: { kind: 'ICMPv6', type: 'echo-request', id, seq } });
    } else {
      // Absender: Adresse der Schnittstelle, über die das Paket hinausgeht (bei Endgeräten die einzige)
      const r = this.route(dst);
      const src = src4 || (r && this.cfg.ports[r.port]?.ip) || this.cfg.ports[0]?.ip || '';
      ok = this.sendIp({ kind: 'IPv4', src, dst, ttl, payload: { kind: 'ICMP', type: 'echo-request', id, seq } });
    }
    if (!ok) finish({ kind: 'noroute' });
  }

  /** Ordnet eine ICMP-Antwort (Echo Reply, TTL abgelaufen, unerreichbar) einer wartenden Anfrage zu. */
  protected matchEcho(pkt: Ipv4Packet | Ipv6Packet, msg: IcmpMessage | Icmp6Message): boolean {
    const key = msg.type === 'echo-reply' ? `${msg.id}:${msg.seq}` : msg.original ? `${msg.original.id}:${msg.original.seq}` : '';
    const w = this.icmpWaiters.get(key);
    if (!w) return false;
    w({
      kind: msg.type === 'echo-reply' ? 'reply' : msg.type === 'time-exceeded' ? 'ttl' : 'unreachable',
      from: pkt.src,
      ttl: pkt.kind === 'IPv4' ? pkt.ttl : pkt.hopLimit,
    });
    return true;
  }

  /** Leert ARP-Tabelle und ARP-Warteschlange (wie "arp -d"). */
  clearCaches(): void {
    for (const p of this.pending.values()) this.engine.clearTimer(p.timer);
    this.pending.clear();
    this.arp.clear();
  }

  private addressSignature(): string {
    return this.cfg.ports.map((p) => `${p.ip}/${p.mask}`).join(',');
  }

  private addressSignature6(): string {
    return this.cfg.ports.map((p) => `${p.ip6 ?? ''}/${p.prefix6 ?? 64}/${p.ra ? 1 : 0}`).join(',');
  }

  /**
   * Nach einer Konfigurationsänderung aufrufen. Wie bei einem echten Betriebssystem wird der
   * ARP-Cache nur geleert, wenn sich die eigene IP-Adresse oder Maske geändert hat. Anschließend
   * wird die neue Adresse per Gratuitous ARP bekannt gegeben. Für IPv6 entsprechend der Neighbor Cache.
   */
  configUpdated(): void {
    const sig = this.addressSignature();
    if (sig !== this.ifaceSig) {
      this.ifaceSig = sig;
      this.clearCaches();
      this.announce();
    }
    const sig6 = this.addressSignature6();
    if (sig6 !== this.ifaceSig6) {
      this.ifaceSig6 = sig6;
      this.clearCaches6();
      if (this.v6) this.onIpv6Changed();
    }
  }

  /** Router überschreiben das (Router Advertisements senden). */
  protected onIpv6Changed(): void {}

  /** Weitere IPv4-Multicast-Gruppen, die diese Netzwerkkarte annimmt (Router: RIP) */
  protected acceptsMulticast(_mac: string): boolean {
    return false;
  }

  /** Gratuitous ARP: "Ich bin <IP> mit <MAC>" an alle im Netz. */
  announce(): void {
    this.cfg.ports.forEach((p, i) => {
      if (!this.portConfigured(i) || !this.portUp(i)) return;
      this.send(i, {
        src: p.mac,
        dst: BROADCAST_MAC,
        payload: { kind: 'ARP', op: 'request', senderMac: p.mac, senderIp: p.ip, targetMac: ZERO_MAC, targetIp: p.ip },
      });
    });
  }

  /** Pakete, die auf die ARP- bzw. NDP-Auflösung des nächsten Hops warten (für die Anzeige am Gerät). */
  waiting(): { packet: Ipv4Packet | Ipv6Packet; port: number; nextHop: string }[] {
    const out: { packet: Ipv4Packet | Ipv6Packet; port: number; nextHop: string }[] = [];
    for (const [nextHop, p] of this.pending) for (const packet of p.packets) out.push({ packet, port: p.port, nextHop });
    for (const [nextHop, p] of this.pending6) for (const packet of p.packets) out.push({ packet, port: p.port, nextHop });
    return out;
  }

  nextEphemeral(): number {
    const p = this.ephemeral;
    this.ephemeral = p >= 65000 ? 49152 : p + 1;
    return p;
  }

  /** Ist die Schnittstelle „up“ (steckt ein Kabel – bei Subinterfaces am physischen Port)? */
  portUp(i: number): boolean {
    const p = this.cfg.ports[i];
    return !!p && !!this.engine.peerOf(this.cfg.id, p.parent ?? i);
  }

  protected portConfigured(i: number): boolean {
    const p = this.cfg.ports[i];
    return !!p && isValidIp(p.ip) && isValidMask(p.mask);
  }

  isLocalIp(ip: string): boolean {
    return ip !== '' && this.cfg.ports.some((p) => p.ip === ip);
  }

  protected routes(): RouteConfig[] {
    return [];
  }

  connectedPort(ip: string): number | null {
    for (let i = 0; i < this.cfg.ports.length; i++) {
      const p = this.cfg.ports[i];
      if (this.portConfigured(i) && sameSubnet(ip, p.ip, p.mask)) return i;
    }
    return null;
  }

  /**
   * Routing-Entscheidung wie bei echten Routern: die passendste Route gewinnt (Longest Prefix Match) –
   * über direkt verbundene Netze und Routen hinweg. Bei gleicher Präfixlänge gewinnt das direkt
   * verbundene Netz (Distanz 0), dann die Reihenfolge der Routen. Zuletzt das Default-Gateway.
   */
  route(dst: string): RouteResult | null {
    if (!isValidIp(dst)) return null;
    let best: (RouteResult & { len: number }) | null = null;
    for (let i = 0; i < this.cfg.ports.length; i++) {
      const p = this.cfg.ports[i];
      if (!this.portConfigured(i) || !sameSubnet(dst, p.ip, p.mask)) continue;
      const len = prefixLength(p.mask);
      if (!best || len > best.len) best = { port: i, nextHop: dst, len };
    }
    for (const r of this.routes()) {
      if (!isValidIp(r.network) || !isValidMask(r.mask) || !isValidIp(r.nextHop) || !sameSubnet(dst, r.network, r.mask)) continue;
      const len = prefixLength(r.mask);
      if (best && len <= best.len) continue;
      const p = this.connectedPort(r.nextHop);
      if (p !== null) best = { port: p, nextHop: r.nextHop, len };
    }
    if (best) return { port: best.port, nextHop: best.nextHop };
    if (isValidIp(this.cfg.gateway)) {
      const p = this.connectedPort(this.cfg.gateway);
      if (p !== null) return { port: p, nextHop: this.cfg.gateway };
    }
    return null;
  }

  /**
   * Senden: Subinterfaces (z. B. Gi0/0.10) senden über ihren physischen Port mit 802.1Q-Tag.
   */
  protected send(port: number, frame: Frame): boolean {
    const p = this.cfg.ports[port];
    if (p?.parent !== undefined) return super.send(p.parent, { ...frame, vlan: p.vlan });
    return super.send(port, frame);
  }

  receive(frame: Frame, physPort: number): void {
    // Getaggte Frames gehören zum Subinterface mit dieser VLAN-ID; ungetaggte zum physischen Port
    let port = physPort;
    if (frame.vlan !== undefined) {
      const sub = this.cfg.ports.findIndex((p) => p.parent === physPort && p.vlan === frame.vlan);
      if (sub < 0) {
        this.drop(t('l3.taggedNoSubif', { vlan: frame.vlan ?? '' }));
        return;
      }
      port = sub;
    }
    const me = this.cfg.ports[port];
    if (!me) return;
    // IPv6-Multicast: Die Netzwerkkarte nimmt nur MACs der Gruppen an, in denen sie Mitglied ist
    // (z. B. Solicited-Node der eigenen Adressen). Alle anderen verwirft sie schon auf Schicht 2.
    if (this.v6 && isMulticastMac(frame.dst) && !this.joinsMulticastMac(frame.dst, port)) {
      this.drop(t('l3.mcastMacNotJoined', { mac: frame.dst }));
      return;
    }
    const ipv6Multicast = this.v6 && isMulticastMac(frame.dst);
    if (frame.dst !== me.mac && frame.dst !== BROADCAST_MAC && !ipv6Multicast && !this.acceptsMulticast(frame.dst)) {
      this.drop(t('l3.notMyMac', { mac: frame.dst }));
      return;
    }
    const p = frame.payload;
    if (p.kind === 'ARP') this.handleArp(p, port);
    else if (p.kind === 'IPv4') this.handleIp(p, port);
    else if (p.kind === 'IPv6') {
      if (this.v6) this.handleIp6(p, port);
      else this.drop(t('l3.ipv6Off'));
    } else this.drop(t('l3.bpduOnlySwitch'));
  }

  // =====================================================================
  // IPv6: Adressen, Neighbor Discovery (NDP), Routing, Zustellung
  // =====================================================================

  /** Neighbor Cache (entspricht der ARP-Tabelle bei IPv4) */
  readonly nd = new Map<string, { mac: string; port: number }>();
  private readonly pending6 = new Map<string, { port: number; packets: Ipv6Packet[]; timer: number }>();
  protected defaultHopLimit = 128;

  /** Ist IPv6 in diesem Netz eingeschaltet? */
  get v6(): boolean {
    return !!this.engine.topo.ipv6;
  }

  clearCaches6(): void {
    for (const p of this.pending6.values()) this.engine.clearTimer(p.timer);
    this.pending6.clear();
    this.nd.clear();
  }

  linkLocalOf(i: number): string {
    return linkLocal(this.cfg.ports[i]?.mac ?? '00:00:00:00:00:00');
  }

  /** Globale IPv6-Adresse einer Schnittstelle (oder null) */
  global6(i: number): string | null {
    const p = this.cfg.ports[i];
    return p && isValidIp6(p.ip6) && !isLinkLocal(p.ip6) ? norm6(p.ip6) : null;
  }

  prefixLen6(i: number): number {
    return this.cfg.ports[i]?.prefix6 ?? 64;
  }

  /** Gehört die Adresse zu dieser Schnittstelle (Link-Local oder global)? */
  protected ownsAddr6(ip: string, i: number): boolean {
    return eq6(ip, this.linkLocalOf(i)) || eq6(ip, this.global6(i) ?? undefined);
  }

  /** Eigene Adresse oder abonnierte Multicast-Gruppe (all-nodes, all-routers, solicited-node) */
  isLocalIp6(ip: string): boolean {
    if (!isValidIp6(ip)) return false;
    if (eq6(ip, ALL_NODES)) return true;
    if (eq6(ip, ALL_ROUTERS)) return this.isRouter6();
    if (eq6(ip, ALL_DHCP6_SERVERS)) return this.servesDhcp6();
    return this.cfg.ports.some((_, i) => {
      const own = [this.linkLocalOf(i), this.global6(i)].filter((x): x is string => !!x);
      return own.some((a) => eq6(ip, a) || eq6(ip, solicitedNode(a)));
    });
  }

  /** Eigene IPv6-Adressen einer Schnittstelle (Link-Local, global; Endgeräte auch die noch vorläufige bei DAD) */
  protected ownAddrs6(i: number): string[] {
    return [this.linkLocalOf(i), this.global6(i)].filter((x): x is string => !!x);
  }

  /**
   * MAC-Filter der Netzwerkkarte bei IPv6 (Whitelist): eigene MAC, Broadcast und die Multicast-MACs
   * aller abonnierten Gruppen. Mehrere eigene Adressen können dieselbe Solicited-Node-Gruppe teilen.
   */
  macFilter6(i: number): MacFilterEntry[] {
    const me = this.cfg.ports[i];
    if (!me) return [];
    const list: MacFilterEntry[] = [
      { mac: me.mac.toUpperCase(), kind: 'own' },
      { mac: BROADCAST_MAC, kind: 'broadcast' },
      { mac: multicastMac(ALL_NODES), kind: 'allNodes', group: ALL_NODES },
    ];
    if (this.isRouter6()) list.push({ mac: multicastMac(ALL_ROUTERS), kind: 'allRouters', group: ALL_ROUTERS });
    if (this.servesDhcp6()) list.push({ mac: multicastMac(ALL_DHCP6_SERVERS), kind: 'dhcp6', group: ALL_DHCP6_SERVERS });
    for (const a of this.ownAddrs6(i)) {
      const group = solicitedNode(a);
      const known = list.find((x) => x.kind === 'solicited' && x.group === group);
      if (known) known.addrs!.push(a);
      else list.push({ mac: multicastMac(group), kind: 'solicited', group, addrs: [a] });
    }
    return list;
  }

  /** Nimmt die Schnittstelle diese IPv6-Multicast-MAC (33:33:…) an? Nur für abonnierte Gruppen. */
  joinsMulticastMac(mac: string, i: number): boolean {
    return this.macFilter6(i).some((x) => x.group && x.mac === mac.toUpperCase());
  }

  protected isRouter6(): boolean {
    return false;
  }

  /** Läuft hier ein DHCPv6-Server? (dann Mitglied der Gruppe ff02::1:2) */
  protected servesDhcp6(): boolean {
    return false;
  }

  protected routes6(): Route6Config[] {
    return [];
  }

  /** Quelladresse für ein Ziel: Link-Local für Link-Local-Ziele, sonst die globale Adresse der Schnittstelle */
  protected srcFor6(port: number, dst: string): string {
    if (isLinkLocal(dst) || isMulticast6(dst)) return this.linkLocalOf(port);
    return this.global6(port) ?? this.linkLocalOf(port);
  }

  /** IPv6-Routing: direkt verbunden → statische Routen (längster Präfix) → Default-Gateway */
  route6(dst: string): RouteResult | null {
    if (!isValidIp6(dst)) return null;
    if (isLinkLocal(dst)) {
      const n = this.nd.get(norm6(dst));
      return { port: n?.port ?? this.firstLinkedPort(), nextHop: norm6(dst) };
    }
    for (let i = 0; i < this.cfg.ports.length; i++) {
      const g = this.global6(i);
      if (g && sameNet6(dst, g, this.prefixLen6(i))) return { port: i, nextHop: norm6(dst) };
    }
    const routes = this.routes6()
      .filter((r) => isValidIp6(r.prefix) && isValidIp6(r.nextHop))
      .sort((a, b) => b.len - a.len);
    for (const r of routes) {
      if (sameNet6(dst, r.prefix, r.len)) {
        const hop = this.resolveNextHop6(r.nextHop);
        if (hop) return hop;
      }
    }
    const gw = this.cfg.gateway6;
    if (isValidIp6(gw)) return this.resolveNextHop6(gw);
    return null;
  }

  private resolveNextHop6(nextHop: string): RouteResult | null {
    if (isLinkLocal(nextHop)) {
      const n = this.nd.get(norm6(nextHop));
      return { port: n?.port ?? this.firstLinkedPort(), nextHop: norm6(nextHop) };
    }
    for (let i = 0; i < this.cfg.ports.length; i++) {
      const g = this.global6(i);
      if (g && sameNet6(nextHop, g, this.prefixLen6(i))) return { port: i, nextHop: norm6(nextHop) };
    }
    return null;
  }

  private firstLinkedPort(): number {
    const i = this.cfg.ports.findIndex((_, k) => this.portUp(k));
    return i < 0 ? 0 : i;
  }

  /** Versendet ein IPv6-Paket (inkl. NDP-Auflösung des nächsten Hops). */
  sendIp6(pkt: Ipv6Packet, outPort?: number): boolean {
    if (!this.v6) return false;
    if (isMulticast6(pkt.dst)) {
      const port = outPort ?? this.firstLinkedPort();
      if (!pkt.src) pkt.src = this.linkLocalOf(port);
      this.sendFrame(port, multicastMac(pkt.dst), pkt);
      return true;
    }
    if (this.isLocalIp6(pkt.dst)) {
      this.engine.setTimer(1, () => this.handleIp6(pkt, 0));
      return true;
    }
    const r = outPort !== undefined && isLinkLocal(pkt.dst) ? { port: outPort, nextHop: norm6(pkt.dst) } : this.route6(pkt.dst);
    if (!r) {
      this.noRoute(pkt.dst);
      return false;
    }
    if (!pkt.src) pkt.src = this.srcFor6(r.port, pkt.dst);
    const known = this.nd.get(r.nextHop);
    if (known && known.port === r.port) {
      this.sendFrame(r.port, known.mac, pkt);
      return true;
    }
    let p = this.pending6.get(r.nextHop);
    if (!p) {
      const nextHop = r.nextHop;
      const timer = this.engine.setTimer(ARP_TIMEOUT, () => {
        const q = this.pending6.get(nextHop);
        if (!q) return;
        this.pending6.delete(nextHop);
        this.note(t('l3.ndpNoAnswer', { hop: nextHop, n: q.packets.length }));
      });
      p = { port: r.port, packets: [], timer };
      this.pending6.set(nextHop, p);
      // Neighbor Solicitation an die Solicited-Node-Multicast-Adresse des Ziels
      const sn = solicitedNode(nextHop);
      this.sendFrame(r.port, multicastMac(sn), {
        kind: 'IPv6',
        src: isLinkLocal(nextHop) ? this.linkLocalOf(r.port) : this.srcFor6(r.port, nextHop),
        dst: sn,
        hopLimit: 255,
        payload: { kind: 'ICMPv6', type: 'ns', target: nextHop, mac: this.cfg.ports[r.port].mac },
      });
    }
    p.packets.push(pkt);
    return true;
  }

  protected learn6(ip: string, mac: string, port: number): void {
    if (!isValidIp6(ip) || eq6(ip, UNSPECIFIED)) return;
    const key = norm6(ip);
    this.nd.set(key, { mac, port });
    const p = this.pending6.get(key);
    if (p) {
      this.pending6.delete(key);
      this.engine.clearTimer(p.timer);
      for (const pkt of p.packets) this.sendFrame(port, mac, pkt);
    }
  }

  protected handleIp6(pkt: Ipv6Packet, port: number): void {
    if (this.isLocalIp6(pkt.dst)) this.deliver6(pkt, port);
    else if (isMulticast6(pkt.dst)) this.drop(t('l3.mcastNotJoined', { group: pkt.dst }));
    else this.forward6(pkt, port);
  }

  /** Endgeräte leiten nicht weiter – nur der Router überschreibt das. */
  protected forward6(pkt: Ipv6Packet, _inPort: number): void {
    this.drop(t('l3.notMyIpHost', { ip: pkt.dst }));
  }

  protected deliver6(pkt: Ipv6Packet, port: number): void {
    const m = pkt.payload;
    if (m.kind === 'UDP') {
      this.onUdp(pkt, m, port);
      return;
    }
    if (m.kind === 'TCP') {
      this.onTcp(pkt, m, port);
      return;
    }
    const me = this.cfg.ports[port];
    switch (m.type) {
      case 'ns':
        if (!m.target || !this.ownsAddr6(m.target, port)) {
          this.drop(t('l3.ndpNotMine', { target: m.target }));
          return;
        }
        if (m.mac && !eq6(pkt.src, UNSPECIFIED)) this.learn6(pkt.src, m.mac, port);
        this.sendFrame(port, m.mac ?? multicastMac(ALL_NODES), {
          kind: 'IPv6',
          src: norm6(m.target),
          dst: eq6(pkt.src, UNSPECIFIED) ? ALL_NODES : pkt.src,
          hopLimit: 255,
          payload: { kind: 'ICMPv6', type: 'na', target: norm6(m.target), mac: me.mac },
        });
        return;
      case 'na':
        if (m.target) this.onNeighborAdvert(m.target);
        if (m.target && m.mac) this.learn6(m.target, m.mac, port);
        return;
      case 'rs':
        this.onRouterSolicit(pkt, port);
        return;
      case 'ra':
        this.onRouterAdvert(pkt, m, port);
        return;
      case 'echo-request':
        this.sendIp6(
          {
            kind: 'IPv6',
            src: isMulticast6(pkt.dst) ? this.srcFor6(port, pkt.src) : norm6(pkt.dst),
            dst: pkt.src,
            hopLimit: this.defaultHopLimit,
            payload: { kind: 'ICMPv6', type: 'echo-reply', id: m.id, seq: m.seq },
          },
          isLinkLocal(pkt.src) ? port : undefined,
        );
        return;
      default:
        this.onIcmp6(pkt, m, port);
    }
  }

  /** Neighbor Advertisement empfangen (Endgeräte prüfen damit ihre vorläufige Adresse bei DAD) */
  protected onNeighborAdvert(_target: string): void {}

  protected onRouterSolicit(_pkt: Ipv6Packet, _port: number): void {
    this.drop(t('l3.rsOnlyRouters'));
  }

  protected onRouterAdvert(pkt: Ipv6Packet, m: Icmp6Message, port: number): void {
    if (m.mac) this.learn6(pkt.src, m.mac, port);
  }

  protected onIcmp6(pkt: Ipv6Packet, m: Icmp6Message, _port: number): void {
    this.matchEcho(pkt, m);
  }

  protected handleArp(a: ArpPacket, port: number): void {
    const me = this.cfg.ports[port];
    if (me.ip && a.senderIp === me.ip && a.senderMac !== me.mac) {
      this.alert(t('l3.ipConflict', { ip: a.senderIp, mac: a.senderMac }));
      return;
    }
    // Vorhandene Einträge werden durch jede ARP-Nachricht aktualisiert (z. B. Gratuitous ARP),
    // neue Einträge entstehen aber nur, wenn die Anfrage an uns gerichtet ist.
    const known = this.arp.has(a.senderIp);
    if (known) this.arp.set(a.senderIp, { mac: a.senderMac, port });
    if (a.senderIp === a.targetIp) {
      if (!known) this.drop(t('l3.gratuitousIgnored'));
      return;
    }
    if (!me.ip || a.targetIp !== me.ip) {
      this.drop(a.op === 'request' ? t('sim.arpNotMe', { ip: a.targetIp }) : t('sim.arpReplyNotMe'));
      return;
    }
    this.learn(a.senderIp, a.senderMac, port);
    if (a.op === 'request') {
      this.send(port, {
        src: me.mac,
        dst: a.senderMac,
        payload: {
          kind: 'ARP',
          op: 'reply',
          senderMac: me.mac,
          senderIp: me.ip,
          targetMac: a.senderMac,
          targetIp: a.senderIp,
        },
      });
    }
  }

  protected learn(ip: string, mac: string, port: number): void {
    if (!isValidIp(ip) || ip === '0.0.0.0') return;
    this.arp.set(ip, { mac, port });
    const p = this.pending.get(ip);
    if (p) {
      this.pending.delete(ip);
      this.engine.clearTimer(p.timer);
      for (const pkt of p.packets) this.sendFrame(port, mac, pkt);
    }
  }

  protected handleIp(pkt: Ipv4Packet, port: number): void {
    if (pkt.dst === BROADCAST_IP || this.isLocalIp(pkt.dst)) this.deliver(pkt, port);
    else this.forward(pkt, port);
  }

  /** Endgeräte leiten nicht weiter – nur der Router überschreibt das. */
  protected forward(pkt: Ipv4Packet, _inPort: number): void {
    this.drop(t('l3.notMyIpHost', { ip: pkt.dst }));
  }

  /** VPN: Paket statt direkt verschlüsselt durch einen Tunnel schicken? (true = übernommen) */
  protected tunnelOut(_pkt: Ipv4Packet): boolean {
    return false;
  }

  /** Versendet ein IP-Paket (inkl. ARP-Auflösung des nächsten Hops). */
  sendIp(pkt: Ipv4Packet, outPort?: number): boolean {
    if (this.tunnelOut(pkt)) return true;
    if (pkt.dst === BROADCAST_IP) {
      this.sendFrame(outPort ?? 0, BROADCAST_MAC, pkt);
      return true;
    }
    if (this.isLocalIp(pkt.dst)) {
      // Loopback: an sich selbst
      this.engine.setTimer(1, () => this.handleIp(pkt, 0));
      return true;
    }
    const r = this.route(pkt.dst);
    if (!r) {
      this.noRoute(pkt.dst);
      return false;
    }
    const known = this.arp.get(r.nextHop);
    if (known && known.port === r.port) {
      this.sendFrame(r.port, known.mac, pkt);
      return true;
    }
    let p = this.pending.get(r.nextHop);
    if (!p) {
      const nextHop = r.nextHop;
      const timer = this.engine.setTimer(ARP_TIMEOUT, () => {
        const q = this.pending.get(nextHop);
        if (!q) return;
        this.pending.delete(nextHop);
        this.note(t('l3.arpNoAnswer', { hop: nextHop, n: q.packets.length }));
      });
      p = { port: r.port, packets: [], timer };
      this.pending.set(nextHop, p);
      const me = this.cfg.ports[r.port];
      this.send(r.port, {
        src: me.mac,
        dst: BROADCAST_MAC,
        payload: {
          kind: 'ARP',
          op: 'request',
          senderMac: me.mac,
          senderIp: me.ip,
          targetMac: ZERO_MAC,
          targetIp: nextHop,
        },
      });
    }
    p.packets.push(pkt);
    return true;
  }

  protected noRoute(dst: string): void {
    this.note(t('l3.noRoute', { dst }));
  }

  protected sendFrame(port: number, dstMac: string, pkt: Ipv4Packet | Ipv6Packet): void {
    const me = this.cfg.ports[port];
    if (!me) return;
    if (!this.send(port, { src: me.mac, dst: dstMac, payload: pkt })) {
      this.note(t('l3.portDown', { port: me.name }));
    }
  }

  protected deliver(pkt: Ipv4Packet, port: number): void {
    const pl = pkt.payload;
    if (pl.kind === 'ICMP') {
      if (pl.type === 'echo-request') {
        if (pkt.dst === BROADCAST_IP) return;
        this.sendIp({
          kind: 'IPv4',
          src: pkt.dst,
          dst: pkt.src,
          ttl: this.defaultTtl,
          payload: { kind: 'ICMP', type: 'echo-reply', id: pl.id, seq: pl.seq },
        });
      } else {
        this.onIcmp(pkt, pl, port);
      }
    } else if (pl.kind === 'UDP') {
      this.onUdp(pkt, pl, port);
    } else if (pl.kind === 'ESP') {
      this.onEsp(pkt, pl, port);
    } else {
      this.onTcp(pkt, pl, port);
    }
  }

  /** IPsec ESP: nur Router mit VPN-Tunnel verstehen es */
  protected onEsp(_pkt: Ipv4Packet, _esp: EspPacket, _port: number): void {
    this.drop(t('l3.noEsp'));
  }

  protected onIcmp(pkt: Ipv4Packet, msg: IcmpMessage, _port: number): void {
    this.matchEcho(pkt, msg);
  }

  protected onUdp(_pkt: IpPacket, udp: UdpDatagram, _port: number): void {
    this.drop(t('l3.noUdpService', { port: udp.dstPort }));
  }

  /** Standard: kein Dienst auf dem Port → Verbindung mit RST ablehnen. */
  protected onTcp(pkt: IpPacket, seg: TcpSegment, _port: number): void {
    if (seg.flags.includes('RST')) return;
    this.reply(pkt, { kind: 'TCP', srcPort: seg.dstPort, dstPort: seg.srcPort, flags: ['RST', 'ACK'], seq: 0, ack: seg.seq + 1 });
  }

  /** Antwort auf ein empfangenes Paket – automatisch mit derselben IP-Version (Quelle/Ziel vertauscht). */
  reply(pkt: IpPacket, payload: UdpDatagram | TcpSegment): boolean {
    if (pkt.kind === 'IPv4') return this.sendIp({ kind: 'IPv4', src: pkt.dst, dst: pkt.src, ttl: this.defaultTtl, payload });
    return this.sendIp6({
      kind: 'IPv6',
      src: isMulticast6(pkt.dst) ? '' : norm6(pkt.dst),
      dst: pkt.src,
      hopLimit: this.defaultHopLimit,
      payload,
    });
  }

  /** UDP/TCP an eine Adresse senden – IPv4 oder IPv6 je nach Zieladresse. */
  sendL4(dst: string, payload: UdpDatagram | TcpSegment, src4 = ''): boolean {
    if (isValidIp6(dst)) return this.sendIp6({ kind: 'IPv6', src: '', dst: norm6(dst), hopLimit: this.defaultHopLimit, payload });
    const r = this.route(dst);
    const src = src4 || (r ? this.cfg.ports[r.port]?.ip ?? '' : '');
    return this.sendIp({ kind: 'IPv4', src, dst, ttl: this.defaultTtl, payload });
  }

  status(): StatusTable[] {
    const tables: StatusTable[] = [
      {
        title: t('l3.arpTable'),
        head: [t('l3.colIp'), t('l3.colMac'), t('l3.colIface')],
        rows: [...this.arp].map(([ip, e]) => [ip, e.mac, this.cfg.ports[e.port]?.name ?? '?']),
      },
    ];
    if (this.v6) {
      tables.push({
        title: t('l3.ndCache'),
        head: [t('l3.colIp6'), t('l3.colMac'), t('l3.colIface')],
        rows: [...this.nd].map(([ip, e]) => [ip, e.mac, this.cfg.ports[e.port]?.name ?? '?']),
      });
    }
    return tables;
  }
}

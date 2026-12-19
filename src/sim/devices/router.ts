// Router: Weiterleitung zwischen Netzen, statische Routen, Default-Route, NAT (PAT) und Portweiterleitung am WAN-Port, DHCP-Server.
import { L3Device, type EchoResult } from '../l3';
import type { StatusTable } from '../device';
import { RIP_INFINITY, RIP_IP, RIP_MAC, RIP_PORT, type DhcpMessage, type IcmpType, type IpPacket, type Ipv4Packet, type Ipv6Packet, type RipEntry, type RipMessage, type TcpSegment, type UdpDatagram, type EspPacket, type IkeMessage, IKE_PORT, NATT_PORT } from '../../net/packets';
import { defaultRouteOf, type PortForward, type Route6Config, type RouteConfig } from '../../model/topology';
import { ALL_NODES, eq6, isLinkLocal, isValidIp6, network6, norm6, sameNet6 } from '../../net/ipv6';
import { BROADCAST_IP, isPrivateIp, isValidIp, isValidMask, networkAddress, prefixLength, prefixToMask, sameSubnet } from '../../net/addr';
import { DhcpServer, Dhcp6Server, serveDhcp, serveDhcp6 } from '../services';
import { decide, describeRule, flowKey, type FirewallDecision } from '../firewall';
import { DH_GROUP, IpsecTunnel, normNet, PROPOSAL, vpnConfigured } from '../vpn';
import { RaServer, type RaSession } from '../vpn-ra';
import { t, tDyn } from '../../i18n';

type Print = (line: string) => void;
/** Wie viele Hops traceroute höchstens verfolgt */
const TRACE_MAX_HOPS = 15;

export const WAN = 2;
/** Eingangs-„Port“ für Pakete, die aus einem VPN-Tunnel kommen (nicht WAN – sie dürfen z. B. per NAT ins Internet) */
export const VPN_IN = -1;

/** Wer übernimmt ein VPN-Paket an die eigene WAN-Adresse? */
export interface VpnOwner {
  kind: 's2s' | 'ra';
  esp: EspPacket | null;
  ike: IkeMessage | null;
  /** NAT-Traversal: das UDP-Datagramm (Port 500/4500) um IKE bzw. ESP */
  udp: UdpDatagram | null;
}

/** Nach dem Start wird das erste RIP-Update einmal wiederholt (falls Switches noch im STP-Learning sind) */
export const RIP_REPEAT = 22;

/** Netz und Maske der Default-Route (0.0.0.0/0) */
const DEFAULT_NET = '0.0.0.0';

/** Von einem Nachbarn per RIP gelernte Route */
export interface RipRoute {
  network: string;
  mask: string;
  /** Entfernung in Hops (1 = Netz liegt direkt am Nachbarn) */
  metric: number;
  nextHop: string;
  port: number;
}

interface NatEntry {
  proto: string;
  insideIp: string;
  insidePort: number;
  publicPort: number;
  /** Ziel im Internet (Outside global) */
  outsideIp: string;
  outsidePort: number | null;
  /** übersetzte Pakete: hinaus / zurück */
  packetsOut: number;
  packetsIn: number;
  /** Verbindung über eine Portweiterleitung (Destination NAT) statt dynamischem PAT */
  static?: boolean;
}

export class RouterDevice extends L3Device {
  protected defaultTtl = 255;
  readonly dhcpServer = new DhcpServer(() => this.engine.clock);
  readonly dhcp6Server = new Dhcp6Server();
  private natOut = new Map<string, NatEntry>();
  private natIn = new Map<string, NatEntry>();
  /** Firewall: erlaubte Verbindungen (Hinrichtung) und Trefferzähler je Regel */
  private fwFlows = new Set<string>();
  readonly fwHits = new Map<number, number>();
  /** IPsec-Tunnel (Site-to-Site) – Zustand des IKEv2-Aufbaus und der ESP-Verbindung */
  readonly tunnel = new IpsecTunnel(
    {
      wanIp: () => this.cfg.ports[WAN]?.ip ?? '',
      vpn: () => this.cfg.vpn,
      sendIp: (pkt) => this.sendIp(pkt),
      deliverInner: (pkt) => this.forward(pkt, WAN),
      note: (text) => this.note(text),
      drop: (reason) => this.drop(reason),
      setTimer: (delay, fn) => this.engine.setTimer(delay, fn),
      clearTimer: (id) => this.engine.clearTimer(id),
    },
    this.cfg.id,
  );
  /** VPN-Einwahl (End-to-Site): eingewählte Clients mit ihren Adressen */
  readonly ra = new RaServer(
    {
      wanIp: () => this.cfg.ports[WAN]?.ip ?? '',
      name: () => this.cfg.name,
      config: () => this.cfg.remoteAccess,
      sendIp: (pkt) => this.sendIp(pkt),
      deliverInner: (pkt) => this.forward(pkt, VPN_IN),
      note: (text) => this.note(text),
      drop: (reason) => this.drop(reason),
      setTimer: (delay, fn) => this.engine.setTimer(delay, fn),
      clearTimer: (id) => this.engine.clearTimer(id),
    },
    this.cfg.id,
  );
  private vpnSig = '';
  private raSig = '';

  reset(): void {
    this.ripFlush();
    this.tunnel.reset();
    this.ra.reset();
    this.fwFlows.clear();
    this.fwHits.clear();
    super.reset();
    this.dhcpServer.reset();
    this.dhcp6Server.reset();
    this.natOut.clear();
    this.natIn.clear();
  }

  /** Statische Routen zuerst: Bei gleicher Präfixlänge gewinnt die statische Route (Administrative Distanz 1 < RIP 120) */
  protected routes(): RouteConfig[] {
    const rip = [...this.ripTable.values()].map((r) => ({ network: r.network, mask: r.mask, nextHop: r.nextHop }));
    return [...(this.cfg.routes ?? []), ...rip];
  }

  // ---------- RIP (Version 2, vereinfacht) ----------
  // Updates gehen beim Start, nach jeder Änderung im Netz und bei neuen Routen an alle Nachbarn
  // (getriggerte Updates). Auf die regelmäßigen Updates alle 30 s wird verzichtet, damit die Simulation zur Ruhe kommt.

  readonly ripTable = new Map<string, RipRoute>();
  readonly ripNeighbors = new Map<string, string>();
  private ripTimers: number[] = [];
  private ripPending: number | null = null;

  get ripEnabled(): boolean {
    return !!this.cfg.rip?.enabled;
  }

  /** Gelernte Routen und Nachbarn vergessen (vor einem Neustart oder beim Zurücksetzen) */
  ripFlush(): void {
    for (const id of this.ripTimers) this.engine.clearTimer(id);
    if (this.ripPending !== null) this.engine.clearTimer(this.ripPending);
    this.ripTimers = [];
    this.ripPending = null;
    this.ripTable.clear();
    this.ripNeighbors.clear();
  }

  /** RIP starten: eigene Netze an alle Nachbarn melden, einmal wiederholen */
  ripStart(): void {
    if (!this.ripEnabled) return;
    this.ripUpdateAll();
    this.ripTimers.push(this.engine.setTimer(RIP_REPEAT, () => this.ripUpdateAll()));
  }

  /** Eigene Default-Route, die per RIP weitergegeben wird: nur wenn eingeschaltet und das Gateway erreichbar ist */
  private ripDefaultPort(): number | null {
    const gw = defaultRouteOf(this.cfg) || this.cfg.gateway;
    if (!this.cfg.rip?.defaultOriginate || !isValidIp(gw)) return null;
    return this.connectedPort(gw);
  }

  /** Schnittstellen, an denen RIP spricht: mit IP-Adresse und Kabel */
  private ripPorts(): number[] {
    return this.cfg.ports.map((_, i) => i).filter((i) => this.portConfigured(i) && this.portUp(i));
  }

  private ripUpdateAll(): void {
    for (const i of this.ripPorts()) this.ripSend(i);
  }

  /** Getriggertes Update (mehrere Änderungen im selben Schritt werden zusammengefasst) */
  private ripTrigger(): void {
    if (this.ripPending !== null) return;
    this.ripPending = this.engine.setTimer(1, () => {
      this.ripPending = null;
      this.ripUpdateAll();
    });
  }

  /** Was dieser Router über eine Schnittstelle meldet: eigene Netze (Metrik 1) und gelernte Routen (Metrik + 1) – Split Horizon */
  ripEntries(port: number): RipEntry[] {
    const out: RipEntry[] = [];
    const seen = new Set<string>();
    this.cfg.ports.forEach((p, i) => {
      if (i === port || !this.portConfigured(i)) return;
      const network = networkAddress(p.ip, p.mask);
      const key = `${network}/${p.mask}`;
      if (seen.has(key) || sameSubnet(network, this.cfg.ports[port].ip, this.cfg.ports[port].mask)) return;
      seen.add(key);
      out.push({ network, mask: p.mask, metric: 1 });
    });
    // Default-Route weitergeben (nicht zurück in Richtung Gateway)
    const dp = this.ripDefaultPort();
    if (dp !== null && dp !== port) {
      seen.add(`${DEFAULT_NET}/${DEFAULT_NET}`);
      out.push({ network: DEFAULT_NET, mask: DEFAULT_NET, metric: 1 });
    }
    for (const r of this.ripTable.values()) {
      const key = `${r.network}/${r.mask}`;
      if (r.port === port || seen.has(key) || r.metric + 1 >= RIP_INFINITY) continue; // Split Horizon
      seen.add(key);
      out.push({ network: r.network, mask: r.mask, metric: r.metric + 1 });
    }
    return out;
  }

  private ripSend(port: number): void {
    const routes = this.ripEntries(port);
    if (!routes.length) return;
    const pkt: Ipv4Packet = {
      kind: 'IPv4',
      src: this.cfg.ports[port].ip,
      dst: RIP_IP,
      ttl: 1,
      payload: { kind: 'UDP', srcPort: RIP_PORT, dstPort: RIP_PORT, payload: { kind: 'RIP', command: 'response', routes } },
    };
    this.sendFrame(port, RIP_MAC, pkt);
  }

  protected acceptsMulticast(mac: string): boolean {
    return mac === RIP_MAC;
  }

  /** RIP-Update eines Nachbarn auswerten (Distanzvektor: Metrik des Nachbarn, bessere Wege übernehmen) */
  private ripReceive(pkt: Ipv4Packet, m: RipMessage, port: number): void {
    if (!this.ripEnabled) {
      this.drop(t('sim.rip.off'));
      return;
    }
    if (this.connectedPort(pkt.src) !== port) {
      this.drop(t('sim.rip.foreign', { src: pkt.src }));
      return;
    }
    const newNeighbor = !this.ripNeighbors.has(pkt.src);
    this.ripNeighbors.set(pkt.src, this.cfg.ports[port].name);
    const learned: string[] = [];
    for (const e of m.routes) {
      if (!isValidIp(e.network) || !isValidMask(e.mask)) continue;
      if (e.mask === DEFAULT_NET) {
        // Default-Route: nur übernehmen, wenn der Router keine eigene hat (statisch hat Vorrang)
        if (e.network !== DEFAULT_NET || isValidIp(defaultRouteOf(this.cfg) || this.cfg.gateway)) continue;
      } else if (this.connectedPort(e.network) !== null) continue; // eigenes Netz: direkt verbunden ist immer besser
      const key = `${e.network}/${e.mask}`;
      const metric = Math.min(e.metric, RIP_INFINITY);
      const old = this.ripTable.get(key);
      const route: RipRoute = { network: e.network, mask: e.mask, metric, nextHop: pkt.src, port };
      if (!old) {
        if (metric >= RIP_INFINITY) continue;
        this.ripTable.set(key, route);
      } else if (old.nextHop === pkt.src) {
        if (old.metric === metric) continue;
        if (metric >= RIP_INFINITY) this.ripTable.delete(key);
        else this.ripTable.set(key, route);
      } else if (metric < old.metric) {
        this.ripTable.set(key, route);
      } else continue;
      learned.push(`${e.network}/${prefixLength(e.mask)}`);
    }
    if (learned.length) {
      this.note(t('sim.rip.learned', { routes: learned.join(', '), from: pkt.src }));
      this.ripTrigger();
    } else {
      this.drop(t('sim.rip.nothingNew'));
      // Neuer Nachbar: ihm sofort die eigenen Routen melden (falls er unser erstes Update verpasst hat)
      if (newNeighbor) this.ripSend(port);
    }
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
      if (p.ra && this.global6(i) && this.portUp(i)) this.sendRA(i);
    });
  }

  protected onIpv6Changed(): void {
    this.announceRA();
  }

  protected onRouterSolicit(pkt: Ipv6Packet, port: number): void {
    const m = pkt.payload;
    if (m.kind === 'ICMPv6' && m.mac && !eq6(pkt.src, '::')) this.learn6(pkt.src, m.mac, port);
    if (!this.cfg.ports[port]?.ra || !this.global6(port)) {
      this.drop(t('sim.router.rsNoRa', { port: this.cfg.ports[port]?.name ?? '?' }));
      return;
    }
    this.sendRA(port);
  }

  protected forward6(pkt: Ipv6Packet, inPort: number): void {
    if (isLinkLocal(pkt.dst) || isLinkLocal(pkt.src)) {
      this.drop(t('sim.router.llNotRouted'));
      return;
    }
    if (pkt.hopLimit <= 1) {
      this.note(t('sim.router.hopLimitNote', { dst: pkt.dst }));
      this.drop(t('sim.router.hopLimit'));
      this.icmp6Error(pkt, inPort, 'time-exceeded');
      return;
    }
    pkt.hopLimit -= 1;
    if (!this.route6(pkt.dst)) {
      this.noRoute(pkt.dst);
      this.drop(t('sim.router.noRoute6', { dst: pkt.dst }));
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
    if (pkt.dst === RIP_IP) {
      // RIP-Multicast: nur für Router im selben Netz, wird nie weitergeleitet
      this.deliver(pkt, port);
      return;
    }
    // VPN: IKE (UDP 500) und ESP an die eigene WAN-Adresse übernimmt der Tunnel – an NAT und Firewall vorbei
    // (wie „sysopt connection permit-vpn“ bei Cisco: Tunnelverkehr gilt als erlaubt)
    if (this.vpnFor(pkt)) return;
    // NAT zuerst (Rückweg → innere Adresse), dann Firewall: Regeln sehen die echten Ziel-Adressen im LAN
    const natted = this.natEnabled && port === WAN && pkt.dst === this.cfg.ports[WAN].ip && this.natInbound(pkt);
    const fw = this.firewallDecision(pkt, port);
    if (fw && !fw.allow) {
      this.fwHits.set(fw.rule, (this.fwHits.get(fw.rule) ?? 0) + 1);
      this.note(t('sim.router.fwNote', { src: pkt.src, dst: pkt.dst, reason: fw.reason }));
      this.drop(t('sim.router.fwDrop', { reason: fw.reason }));
      return;
    }
    if (fw) this.fwHits.set(fw.rule, (this.fwHits.get(fw.rule) ?? 0) + 1);
    if (natted) {
      this.forward(pkt, port);
      return;
    }
    super.handleIp(pkt, port);
  }

  /**
   * Ist das Paket VPN-Verkehr an die eigene WAN-Adresse – und wer übernimmt es: der Site-to-Site-Tunnel
   * (Absender = Gegenstelle bzw. dessen SPI) oder die Einwahl? IKE kommt über UDP 500, bei NAT-Traversal über 4500,
   * ESP direkt (Protokoll 50) oder in UDP 4500.
   */
  vpnOwner(pkt: Ipv4Packet): VpnOwner | null {
    const s2s = vpnConfigured(this.cfg.vpn);
    const ra = this.ra.enabled;
    if ((!s2s && !ra) || pkt.dst !== this.cfg.ports[WAN]?.ip) return null;
    const pl = pkt.payload;
    const udp = pl.kind === 'UDP' && (pl.dstPort === IKE_PORT || pl.dstPort === NATT_PORT) ? pl : null;
    const esp = pl.kind === 'ESP' ? pl : udp?.payload.kind === 'ESP' ? udp.payload : null;
    const ike = udp?.payload.kind === 'IKE' ? udp.payload : null;
    if (!esp && !ike) return null;
    const fromPeer = s2s && pkt.src === this.cfg.vpn!.peer;
    const kind = !ra ? 's2s' : !s2s ? 'ra' : esp ? (this.ra.ownsSpi(esp.spi) || !fromPeer ? 'ra' : 's2s') : fromPeer ? 's2s' : 'ra';
    return { kind, esp, ike, udp };
  }

  /** VPN-Paket (IKE oder ESP) an die eigene WAN-Adresse an den Tunnel bzw. die Einwahl geben */
  private vpnFor(pkt: Ipv4Packet): boolean {
    const o = this.vpnOwner(pkt);
    if (!o) return false;
    if (o.kind === 's2s') {
      if (o.esp) this.tunnel.receiveEsp(pkt, o.esp);
      else this.tunnel.receiveIke(pkt, o.ike!);
    } else if (o.esp) {
      this.ra.receiveEsp(pkt, o.udp, o.esp);
    } else {
      this.ra.receiveIke(pkt, o.udp!, o.ike!);
    }
    return true;
  }

  /** Vom Router selbst erzeugte Pakete (z. B. ping) an einen eingewählten Client gehen durch dessen Tunnel */
  protected tunnelOut(pkt: Ipv4Packet): boolean {
    const s = this.ra.sessionFor(pkt.dst);
    if (!s) return false;
    this.ra.send(s, pkt);
    return true;
  }

  protected onEsp(_pkt: Ipv4Packet, esp: EspPacket): void {
    this.drop(t('sim.vpn.noTunnel', { spi: esp.spi }));
  }

  /** Neue VPN-Einstellungen: Tunnel neu aufbauen lassen */
  configUpdated(): void {
    const v = this.cfg.vpn;
    const sig = v ? JSON.stringify(v) + (this.cfg.ports[WAN]?.ip ?? '') : '';
    if (sig !== this.vpnSig) {
      this.vpnSig = sig;
      this.tunnel.reset();
    }
    const ra = this.cfg.remoteAccess;
    const raSig = ra ? JSON.stringify(ra) + (this.cfg.ports[WAN]?.ip ?? '') : '';
    if (raSig !== this.raSig) {
      this.raSig = raSig;
      this.ra.reset();
    }
    super.configUpdated();
  }

  /** Firewall-Entscheidung für ein eingehendes IPv4-Paket (null = Firewall aus) – ohne Nebenwirkungen */
  firewallDecision(pkt: Ipv4Packet, port: number): FirewallDecision | null {
    const fw = this.cfg.firewall;
    if (!fw?.enabled) return null;
    return decide(fw, pkt, this.cfg.ports[port]?.name ?? '', this.fwFlows);
  }

  /**
   * Geht ein Paket an die WAN-Adresse per NAT weiter ins LAN (Antwort auf eine NAT-Verbindung oder Portweiterleitung)?
   * Dann ist der Router nicht das Ziel, sondern übersetzt nur. Ohne Nebenwirkungen.
   */
  natForwards(pkt: Ipv4Packet, port: number): boolean {
    if (!this.natEnabled || port !== WAN || pkt.dst !== this.cfg.ports[WAN].ip || this.vpnOwner(pkt)) return false;
    return this.natInbound(structuredClone(pkt), false);
  }

  /** Für die OSI-Ansicht: Wie würde die Firewall ein empfangenes Paket behandeln? (inkl. NAT-Rückübersetzung) */
  firewallPreview(pkt: Ipv4Packet, port: number): FirewallDecision | null {
    if (!this.cfg.firewall?.enabled) return null;
    const copy = structuredClone(pkt);
    if (this.natEnabled && port === WAN && copy.dst === this.cfg.ports[WAN].ip) this.natInbound(copy, false);
    return this.firewallDecision(copy, port);
  }

  protected forward(pkt: Ipv4Packet, inPort: number): void {
    if (pkt.ttl <= 1) {
      this.note(t('sim.router.ttlNote', { dst: pkt.dst }));
      this.drop(t('sim.router.ttl'));
      this.icmpError(pkt, inPort, 'time-exceeded');
      return;
    }
    pkt.ttl -= 1;
    // VPN-Einwahl: Ziel ist ein eingewählter Client → verschlüsselt zu seiner öffentlichen Adresse
    const client = this.ra.sessionFor(pkt.dst);
    if (client) {
      this.ra.send(client, pkt);
      return;
    }
    const r = this.route(pkt.dst);
    if (!r) {
      this.noRoute(pkt.dst);
      this.drop(t('sim.router.noRoute', { dst: pkt.dst }));
      this.icmpError(pkt, inPort, 'unreachable');
      return;
    }
    // VPN: Pakete vom eigenen ins entfernte Netz gehen verschlüsselt durch den Tunnel (ohne NAT)
    if (r.port === WAN && inPort !== WAN && this.tunnel.matches(pkt)) {
      this.tunnel.send(pkt);
      return;
    }
    // Stateful: weitergeleitete Verbindung merken (vor NAT – mit den inneren Adressen)
    if (this.cfg.firewall?.enabled) {
      const k = flowKey(pkt);
      if (k) this.fwFlows.add(k);
    }
    // NAT übersetzt nur private Absender (das LAN); öffentliche Adressen, z. B. ein Server in der DMZ, gehen unverändert hinaus.
    // Antworten eines Servers hinter einer Portweiterleitung bekommen immer die WAN-Adresse.
    if (this.natEnabled && inPort !== WAN && r.port === WAN && (isPrivateIp(pkt.src) || this.forwardFrom(pkt))) this.natOutbound(pkt);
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

  // ---------- Konsole: ping / traceroute (Ausgabe wie Cisco IOS, unübersetzt) ----------

  /** Ziel für ping/traceroute prüfen: Der Router kennt keinen DNS-Resolver, nur Adressen. */
  private consoleTarget(target: string, print: Print): string | null {
    const s = target.trim();
    if (isValidIp(s)) return s;
    if (isValidIp6(s) && this.v6) return norm6(s);
    print('% Unrecognized host or address, or protocol not running.');
    return null;
  }

  /**
   * Absenderadresse für „ping … source <Schnittstelle|Adresse>“. Ohne Angabe nimmt der Router die Adresse der
   * Schnittstelle, über die das Paket hinausgeht – die muss das Ziel für seine Antwort aber auch kennen.
   * Ergebnis: Adresse, '' (keine Angabe) oder null (ungültig, Fehlermeldung ausgegeben).
   */
  private consoleSource(source: string | undefined, print: Print): string | null {
    if (!source) return '';
    const s = source.trim().toLowerCase();
    const i = this.cfg.ports.findIndex((p, idx) => this.portConfigured(idx) && (p.name.toLowerCase() === s || p.ip === s));
    if (i < 0) {
      print(`% Invalid source address or interface "${source}".`);
      return null;
    }
    return this.cfg.ports[i].ip;
  }

  /** ping wie bei Cisco: „!“ = Antwort, „.“ = Zeitüberschreitung, „U“ = unerreichbar, „&“ = TTL abgelaufen */
  ping(target: string, print: Print, done: () => void, count = 5, source?: string): void {
    const ip = this.consoleTarget(target, print);
    const src = ip ? this.consoleSource(source, print) : null;
    if (!ip || src === null || (src && isValidIp6(ip))) {
      if (ip && src && isValidIp6(ip)) print('% Source option is only supported for IPv4.');
      done();
      return;
    }
    print('Type escape sequence to abort.');
    print(`Sending ${count}, 100-byte ICMP Echos to ${ip}, timeout is 2 seconds:`);
    if (src) print(`Packet sent with a source address of ${src}`);
    const id = this.nextEchoId();
    const proto = isValidIp6(ip) ? 'ICMPv6' : 'ICMP';
    let marks = '';
    const times: number[] = [];
    let seq = 0;
    const sendOne = () => {
      seq++;
      this.echo(ip, id, seq, this.defaultTtl, (r: EchoResult) => {
        if (r.kind === 'reply') times.push(r.time);
        marks += r.kind === 'reply' ? '!' : r.kind === 'unreachable' ? 'U' : r.kind === 'ttl' ? '&' : '.';
        if (seq < count) {
          this.engine.setTimer(1, sendOne);
          return;
        }
        print(marks);
        const ok = times.length;
        const rtt = ok ? `, round-trip min/avg/max = ${Math.min(...times)}/${Math.round(times.reduce((a, b) => a + b, 0) / ok)}/${Math.max(...times)} ms` : '';
        print(`Success rate is ${Math.round((ok / count) * 100)} percent (${ok}/${count})${rtt}`);
        this.engine.result(this.cfg.id, t(ok ? 'host.pingOk' : 'host.pingTimeout', { target: ip }), ok ? 'ok' : 'fail', proto);
        this.engine.userTest({ kind: 'ping', from: this.cfg.id, target, ip, ok: ok > 0 });
        done();
      }, src);
    };
    sendOne();
  }

  /** traceroute wie bei Cisco: eine Probe je Hop, „*“ = keine Antwort, „!H“ = Ziel unerreichbar */
  traceroute(target: string, print: Print, done: () => void, source?: string): void {
    const ip = this.consoleTarget(target, print);
    const src = ip ? this.consoleSource(source, print) : null;
    if (!ip || src === null || (src && isValidIp6(ip))) {
      if (ip && src && isValidIp6(ip)) print('% Source option is only supported for IPv4.');
      done();
      return;
    }
    print('Type escape sequence to abort.');
    print(`Tracing the route to ${ip}`);
    print('');
    const id = this.nextEchoId();
    let hop = 0;
    const step = () => {
      hop++;
      this.echo(ip, id, hop, hop, (r: EchoResult) => {
        const n = String(hop).padStart(3);
        if (r.kind === 'noroute') {
          print(`${n}  *  (no route)`);
          done();
          return;
        }
        if (r.kind === 'timeout') print(`${n}  *`);
        else print(`${n} ${r.from} ${r.time} msec${r.kind === 'unreachable' ? ' !H' : ''}`);
        if (r.kind === 'reply' || r.kind === 'unreachable' || hop >= TRACE_MAX_HOPS) done();
        else this.engine.setTimer(1, step);
      }, src);
    };
    step();
  }

  /** „show …“-Befehle der Router-Konsole (Cisco-Format, unübersetzt); null = unbekannt */
  show(what: string): string[] | null {
    const w = what.toLowerCase().trim().split(/\s+/).join(' ');
    const ports = this.cfg.ports;
    if (/^ip ro(u(te?)?)?$/.test(w)) {
      const lines: string[] = [];
      const via = (nh: string) => {
        const p = this.connectedPort(nh);
        return p !== null ? `, ${ports[p].name}` : '';
      };
      ports.forEach((p, i) => {
        if (this.portConfigured(i)) lines.push(`C    ${networkAddress(p.ip, p.mask)}/${prefixLength(p.mask)} is directly connected, ${p.name}`);
      });
      let lastResort = '';
      for (const r of this.cfg.routes ?? []) {
        if (!isValidIp(r.network) || !isValidMask(r.mask) || !isValidIp(r.nextHop)) continue;
        const def = prefixLength(r.mask) === 0;
        if (def && !lastResort) lastResort = r.nextHop;
        lines.push(`${def ? 'S*' : 'S '}   ${r.network}/${prefixLength(r.mask)} [1/0] via ${r.nextHop}${via(r.nextHop)}`);
      }
      if (isValidIp(this.cfg.gateway)) {
        lastResort ||= this.cfg.gateway;
        lines.push(`S*   0.0.0.0/0 [1/0] via ${this.cfg.gateway}${via(this.cfg.gateway)}`);
      }
      for (const r of this.ripTable.values()) {
        const def = r.mask === DEFAULT_NET;
        if (def && !lastResort) lastResort = r.nextHop;
        lines.push(`${def ? 'R*' : 'R '}   ${r.network}/${prefixLength(r.mask)} [120/${r.metric}] via ${r.nextHop}, ${ports[r.port]?.name ?? '?'}`);
      }
      return [
        'Codes: C - connected, S - static, R - RIP, * - candidate default',
        '',
        lastResort ? `Gateway of last resort is ${lastResort} to network 0.0.0.0` : 'Gateway of last resort is not set',
        '',
        ...lines,
      ];
    }
    if (/^(ip )?arp$/.test(w)) {
      const row = (ip: string, age: string, mac: string, port: string) => `Internet  ${ip.padEnd(16)} ${age.padStart(8)}   ${mac.padEnd(18)} ARPA   ${port}`;
      const lines = ['Protocol  Address          Age (min)   Hardware Addr      Type   Interface'];
      ports.forEach((p, i) => {
        if (this.portConfigured(i)) lines.push(row(p.ip, '-', p.mac, p.name));
      });
      for (const [ip, e] of this.arp) lines.push(row(ip, '0', e.mac, ports[e.port]?.name ?? '?'));
      return lines;
    }
    if (/^cry(p(to?)?)? ikev2 sa$/.test(w)) {
      const tu = this.tunnel;
      if (!this.cfg.vpn?.enabled && !this.cfg.remoteAccess?.enabled) return ['% No IKEv2 profile configured.'];
      const lines: string[] = [];
      let id = 0;
      const row = (local: string, remote: string, st: string) => `${String(++id).padEnd(10)}${local.padEnd(22)}${remote.padEnd(22)}none/none            ${st}`;
      if (this.cfg.vpn?.enabled && tu.spiI) {
        lines.push(
          row(`${ports[WAN]?.ip}/500`, `${this.cfg.vpn.peer}/500`, tu.state === 'up' ? 'READY' : tu.state === 'failed' ? 'DELETE' : 'IN-NEG'),
          `      Encr: AES-GCM, keysize: 256, PRF: SHA256, Hash: None, DH Grp:${DH_GROUP}, Auth sign: PSK, Auth verify: PSK`,
          `      SPI ${tu.spiI}/${tu.spiR}, Role: ${tu.role === 'initiator' ? 'Initiator' : 'Responder'}`,
        );
      }
      for (const x of this.ra.sessions.values()) {
        const port = x.natT ? NATT_PORT : IKE_PORT;
        lines.push(
          row(`${ports[WAN]?.ip}/${port}`, `${x.peerIp}/${x.peerPort}`, x.state === 'up' ? 'READY' : 'IN-NEG'),
          `      Encr: AES-GCM, keysize: 256, PRF: SHA256, Hash: None, DH Grp:${DH_GROUP}, Auth sign: RSA, Auth verify: EAP`,
          `      SPI ${x.spiI}/${x.spiR}, Role: Responder, User: ${x.user || '?'}${x.virtIp ? `, Assigned host addr: ${x.virtIp}` : ''}${x.natT ? ', NAT-T detected outside' : ''}`,
        );
      }
      if (!lines.length) return ['IKEv2 SAs: none'];
      return [' IPv4 Crypto IKEv2  SA', '', 'Tunnel-id Local                 Remote                fvrf/ivrf            Status', ...lines];
    }
    if (/^cry(p(to?)?)? ipsec sa$/.test(w)) {
      const tu = this.tunnel;
      const v = this.cfg.vpn;
      const ra = this.cfg.remoteAccess;
      if (!v?.enabled && !ra?.enabled) return ['% No IPsec SAs configured.'];
      // Cisco-Schreibweise: (Netz/Maske/Protokoll/Port)
      const ident = (net: string) => {
        const [ip, len] = normNet(net).split('/');
        return ip ? `${ip}/${prefixToMask(Number(len))}/0/0` : '?';
      };
      // Eingewählte Clients: je eine Child SA mit ihrer Adresse (/32)
      const clients = [...this.ra.sessions.values()]
        .filter((x) => x.state === 'up')
        .flatMap((x) => [
          '',
          `   local  ident (addr/mask/prot/port): (${ident(ra?.nets ?? '')})`,
          `   remote ident (addr/mask/prot/port): (${x.virtIp}/255.255.255.255/0/0)   user ${x.user}`,
          `   current_peer ${x.peerIp} port ${x.peerPort}${x.natT ? '  (UDP encaps, NAT-T)' : ''}`,
          `    #pkts encaps: ${x.packetsOut}, #pkts encrypt: ${x.packetsOut}`,
          `    #pkts decaps: ${x.packetsIn}, #pkts decrypt: ${x.packetsIn}`,
          `     inbound esp sas:  spi: 0x${x.childIn}  Status: ACTIVE`,
          `     outbound esp sas: spi: 0x${x.childOut}  Status: ACTIVE`,
        ]);
      if (!v?.enabled) return clients.length ? ['interface: WAN', ...clients] : ['IPsec SAs: none'];
      return [
        'interface: WAN',
        `   local  ident (addr/mask/prot/port): (${ident(v.localNet)})`,
        `   remote ident (addr/mask/prot/port): (${ident(v.remoteNet)})`,
        `   current_peer ${v.peer} port 500`,
        `    #pkts encaps: ${tu.packetsOut}, #pkts encrypt: ${tu.packetsOut}`,
        `    #pkts decaps: ${tu.packetsIn}, #pkts decrypt: ${tu.packetsIn}`,
        '',
        `     inbound esp sas:  spi: 0x${tu.childIn || '0'}  ${tu.state === 'up' ? 'Status: ACTIVE' : ''}`,
        `     outbound esp sas: spi: 0x${tu.childOut || '0'}  ${tu.state === 'up' ? 'Status: ACTIVE' : ''}`,
        ...clients,
      ];
    }
    if (/^ip nat tr(a(n(s(l(a(t(i(o(ns?)?)?)?)?)?)?)?)?)?$/.test(w)) {
      if (!this.cfg.nat) return ['% NAT is not configured on this router.'];
      const wan = ports[WAN]?.ip || '?';
      const sock = (ip: string, port: number | null) => (port === null ? ip : `${ip}:${port}`);
      const col = (x: string) => x.padEnd(22);
      return [
        `Pro  ${col('Inside global')}${col('Inside local')}${col('Outside local')}Outside global`,
        // Statische Einträge (Portweiterleitungen) stehen immer in der Tabelle
        ...this.forwards().map((f) => `${f.proto.padEnd(5)}${col(sock(wan, f.port))}${col(sock(f.insideIp, f.insidePort))}${col('---')}---`),
        ...[...this.natOut.values()].map((e) => {
          // ICMP: Cisco zeigt bei „outside“ dieselbe ID wie innen global
          const out = sock(e.outsideIp, e.outsidePort ?? e.publicPort);
          return `${e.proto.toLowerCase().padEnd(5)}${col(sock(wan, e.publicPort))}${col(sock(e.insideIp, e.insidePort))}${col(out)}${out}`;
        }),
      ];
    }
    return null;
  }

  // ---------- NAT / PAT ----------

  private natOutbound(pkt: Ipv4Packet): void {
    const pl = pkt.payload;
    let proto: string;
    let insidePort: number;
    if (pl.kind === 'ESP') return; // ESP hat keine Ports (VPN-Pakete gehen ohnehin unübersetzt hinaus)
    if (pl.kind === 'ICMP') {
      if (pl.type !== 'echo-request') return;
      proto = 'ICMP';
      insidePort = pl.id;
    } else {
      proto = pl.kind;
      insidePort = pl.srcPort;
    }
    const outsidePort = pl.kind === 'ICMP' ? null : pl.dstPort;
    // Eine Übersetzung je Verbindung (innen → Ziel), wie „show ip nat translations“
    const outKey = `${proto}:${pkt.src}:${insidePort}:${pkt.dst}:${outsidePort ?? ''}`;
    let e = this.natOut.get(outKey);
    if (!e) {
      const f = this.forwardFrom(pkt);
      if (f) {
        // Server hinter einer Portweiterleitung: fester öffentlicher Port statt PAT
        e = { proto, insideIp: pkt.src, insidePort, publicPort: f.port, outsideIp: pkt.dst, outsidePort, packetsOut: 0, packetsIn: 0, static: true };
        this.natOut.set(outKey, e);
      } else {
        e = { proto, insideIp: pkt.src, insidePort, publicPort: this.patPort(proto, insidePort), outsideIp: pkt.dst, outsidePort, packetsOut: 0, packetsIn: 0 };
        this.natOut.set(outKey, e);
        this.natIn.set(`${proto}:${e.publicPort}`, e);
      }
    }
    e.packetsOut++;
    pkt.src = this.cfg.ports[WAN].ip;
    if (pl.kind === 'ICMP') pl.id = e.publicPort;
    else pl.srcPort = e.publicPort;
  }

  /**
   * PAT wie bei Cisco und Linux: Der innere Port (bzw. die Ping-ID) bleibt erhalten, solange er außen frei ist.
   * Ist er schon vergeben (anderer Client mit demselben Port) oder durch eine Portweiterleitung belegt,
   * nimmt der Router den nächsten freien Port darüber – oberhalb von 65535 weiter ab 49152 (dynamischer Bereich).
   */
  private patPort(proto: string, port: number): number {
    const taken = (p: number) => this.natIn.has(`${proto}:${p}`) || !!this.forwardTo(proto, p);
    let p = port;
    for (let i = 0; i < 65536 && taken(p); i++) p = p >= 65535 ? 49152 : p + 1;
    return p;
  }

  private natInbound(pkt: Ipv4Packet, count = true): boolean {
    const pl = pkt.payload;
    let key: string;
    if (pl.kind === 'ESP') return false;
    if (pl.kind === 'ICMP') {
      if (pl.type === 'echo-reply') key = `ICMP:${pl.id}`;
      else if (pl.original) key = `ICMP:${pl.original.id}`;
      else return false;
    } else {
      key = `${pl.kind}:${pl.dstPort}`;
    }
    const e = this.natIn.get(key);
    if (!e) return pl.kind !== 'ICMP' && this.dnat(pkt, pl, count);
    if (count) e.packetsIn++;
    pkt.dst = e.insideIp;
    if (pl.kind === 'ICMP') {
      if (pl.type === 'echo-reply') pl.id = e.insidePort;
      else if (pl.original) pl.original.id = e.insidePort;
    } else {
      pl.dstPort = e.insidePort;
    }
    return true;
  }

  /** Gültige Portweiterleitungen */
  private forwards(): PortForward[] {
    return (this.cfg.portForwards ?? []).filter((f) => isValidIp(f.insideIp) && f.port > 0 && f.insidePort > 0);
  }

  /** Portweiterleitung für ein Paket an WAN-Adresse:port */
  private forwardTo(proto: string, port: number): PortForward | undefined {
    return this.forwards().find((f) => f.proto.toUpperCase() === proto && f.port === port);
  }

  /** Portweiterleitung, hinter der der Absender (Server:Port) steht – für dessen Antworten */
  private forwardFrom(pkt: Ipv4Packet): PortForward | undefined {
    const pl = pkt.payload;
    if (pl.kind === 'ICMP' || pl.kind === 'ESP') return undefined;
    return this.forwards().find((f) => f.proto.toUpperCase() === pl.kind && f.insideIp === pkt.src && f.insidePort === pl.srcPort);
  }

  /** Destination NAT: Paket an WAN-Adresse:port an den inneren Server umleiten; die Verbindung kommt in die NAT-Tabelle */
  private dnat(pkt: Ipv4Packet, pl: TcpSegment | UdpDatagram, count: boolean): boolean {
    const f = this.forwardTo(pl.kind, pl.dstPort);
    if (!f) return false;
    if (count) {
      const key = `${pl.kind}:${f.insideIp}:${f.insidePort}:${pkt.src}:${pl.srcPort}`;
      let e = this.natOut.get(key);
      if (!e) {
        e = { proto: pl.kind, insideIp: f.insideIp, insidePort: f.insidePort, publicPort: f.port, outsideIp: pkt.src, outsidePort: pl.srcPort, packetsOut: 0, packetsIn: 0, static: true };
        this.natOut.set(key, e);
      }
      e.packetsIn++;
    }
    pkt.dst = f.insideIp;
    pl.dstPort = f.insidePort;
    return true;
  }

  // ---------- DHCP-Server ----------

  protected servesDhcp6(): boolean {
    return !!this.cfg.dhcp6Pool?.enabled;
  }

  protected onUdp(pkt: IpPacket, udp: UdpDatagram, port: number): void {
    const m = udp.payload;
    if (m.kind === 'RIP' && udp.dstPort === RIP_PORT && pkt.kind === 'IPv4') {
      this.ripReceive(pkt, m, port);
      return;
    }
    // DHCPv6-Server des Routers: bedient die Schnittstelle, in deren Netz der Bereich liegt
    if (m.kind === 'DHCPv6' && udp.dstPort === 547 && pkt.kind === 'IPv6') {
      const pool = this.cfg.dhcp6Pool;
      const g = this.global6(port);
      if (pool?.enabled && g && sameNet6(pool.prefix, g, this.prefixLen6(port))) serveDhcp6(this, this.dhcp6Server, pool, pkt, m, port);
      else this.drop(t('sim.router.noDhcp6Range', { op: m.op, port: this.cfg.ports[port]?.name ?? '?' }));
      return;
    }
    if (pkt.kind !== 'IPv4' || m.kind !== 'DHCP' || udp.dstPort !== 67) {
      this.drop(t('l3.noUdpService', { port: udp.dstPort }));
      return;
    }

    // 1) Antwort eines DHCP-Servers an dieses Relay → als Broadcast ins Netz des Clients
    if ((m.op === 'OFFER' || m.op === 'ACK' || m.op === 'NAK') && m.relayIp && this.isLocalIp(m.relayIp)) {
      const out = this.cfg.ports.findIndex((p) => p.ip === m.relayIp);
      if (out < 0) return;
      this.note(t('sim.router.relayBack', { op: m.op, server: pkt.src, port: this.cfg.ports[out].name }));
      this.sendIp(
        { kind: 'IPv4', src: m.relayIp, dst: BROADCAST_IP, ttl: 64, payload: { kind: 'UDP', srcPort: 67, dstPort: 68, payload: m } },
        out,
      );
      return;
    }

    if (!this.portConfigured(port) || (m.op !== 'DISCOVER' && m.op !== 'REQUEST' && m.op !== 'DECLINE' && m.op !== 'RELEASE')) {
      this.drop(t('sim.router.dhcpIgnored', { op: m.op }));
      return;
    }
    const iface = this.cfg.ports[port];

    // 2) Eigener DHCP-Server: bedient nur das Netz, in dem der Pool liegt
    const pool = this.cfg.dhcpPool;
    if (pool?.enabled && isValidIp(pool.start) && sameSubnet(pool.start, iface.ip, iface.mask)) {
      serveDhcp(this, this.dhcpServer, [pool], m, port, iface.ip, pkt.dst !== BROADCAST_IP);
      return;
    }

    // 3) DHCP-Relay (ip helper-address): Broadcast des Clients als Unicast an den DHCP-Server
    const helper = iface.helper?.trim() ?? '';
    if (pkt.dst === BROADCAST_IP && iface.relay && isValidIp(helper) && (m.hops ?? 0) < 4) {
      const fwd: DhcpMessage = { ...m, relayIp: m.relayIp ?? iface.ip, hops: (m.hops ?? 0) + 1 };
      this.note(t('sim.router.relayFwd', { op: m.op, port: iface.name, server: helper }));
      this.sendIp({ kind: 'IPv4', src: iface.ip, dst: helper, ttl: 64, payload: { kind: 'UDP', srcPort: 67, dstPort: 67, payload: fwd } });
      return;
    }
    this.drop(t('sim.router.noDhcpHere', { op: m.op }));
  }

  /** NAT: Schnittstellen (inside/outside) und Übersetzungstabelle wie „show ip nat translations“ */
  private natStatus(): StatusTable[] {
    const ports = this.cfg.ports;
    const wanIp = ports[WAN]?.ip || '';
    const sock = (ip: string, port: number | null) => (port === null ? ip : `${ip}:${port}`);
    const inside = ports.filter((_, i) => i !== WAN && this.portConfigured(i));
    return [
      {
        title: t('sim.router.natIfaces'),
        head: [t('sim.common.iface'), t('sim.router.colRole'), t('sim.common.address')],
        rows: [
          ...inside.map((p) => [p.name, t('sim.router.natInside'), `${networkAddress(p.ip, p.mask)}/${prefixLength(p.mask)}`]),
          [ports[WAN]?.name ?? 'WAN', t('sim.router.natOutside'), wanIp || '–'],
        ],
        ...(this.natEnabled ? {} : { note: t('sim.router.natNoWan') }),
      },
      {
        title: t('sim.router.natTable'),
        note: t('sim.router.natTableNote', { wan: wanIp || 'WAN' }),
        head: [
          t('sim.router.colProto'),
          t('sim.router.colInsideLocal'),
          t('sim.router.colInsideGlobal'),
          t('sim.router.colOutsideGlobal'),
          t('sim.router.colPackets'),
        ],
        rows: [
          ...this.forwards().map((f) => [
            `${f.proto.toUpperCase()} (${t('sim.router.natStatic')})`,
            sock(f.insideIp, f.insidePort),
            sock(wanIp, f.port),
            '–',
            '–',
          ]),
          ...[...this.natOut.values()].map((e) => [
            e.static ? `${e.proto} (${t('sim.router.natForward')})` : e.proto,
            sock(e.insideIp, e.insidePort),
            sock(wanIp, e.publicPort),
            sock(e.outsideIp, e.outsidePort),
            `${e.packetsOut} / ${e.packetsIn}`,
          ]),
        ],
      },
    ];
  }

  /** VPN-Tunnel: Zustand, IKE SA, gemeinsamer Schlüssel, Child SA (ESP) */
  private vpnStatus(): StatusTable {
    const v = this.cfg.vpn!;
    const tu = this.tunnel;
    const state = tDyn(`sim.vpn.state.${tu.state}`) + (tu.error ? ` – ${tu.error}` : '');
    const dash = (x: string) => x || '–';
    const rows: string[][] = [
      [t('sim.vpn.colState'), state],
      [t('sim.vpn.colPeer'), dash(v.peer)],
      [t('sim.vpn.colNets'), `${dash(normNet(v.localNet))} ↔ ${dash(normNet(v.remoteNet))}`],
      [t('sim.vpn.colRole'), tu.role ? tDyn(`sim.vpn.role.${tu.role}`) : '–'],
      ['IKE SA (SPI i / r)', tu.spiI ? `${tu.spiI} / ${tu.spiR}` : '–'],
      [t('sim.vpn.colProposal'), PROPOSAL],
      [t('sim.vpn.colKey', { group: DH_GROUP }), dash(tu.keyFingerprint)],
      ['Child SA ESP (SPI ein / aus)', tu.childIn ? `0x${tu.childIn} / 0x${dash(tu.childOut)}` : '–'],
      [t('sim.vpn.colPackets'), `${tu.packetsOut} / ${tu.packetsIn}`],
    ];
    if (!vpnConfigured(v)) rows.unshift([t('sim.vpn.colState'), t('sim.vpn.incomplete')]);
    return { title: t('sim.vpn.title'), note: t('sim.vpn.note'), head: [t('sim.vpn.colWhat'), t('sim.vpn.colValue')], rows };
  }

  /** VPN-Einwahl: wer ist mit welcher Adresse verbunden? */
  private raStatus(): StatusTable {
    const c = this.cfg.remoteAccess!;
    const rows = [...this.ra.sessions.values()].map((x: RaSession) => [
      x.user || '…',
      `${x.peerIp}:${x.peerPort}${x.natT ? ' (NAT-T, UDP 4500)' : ''}`,
      x.virtIp || '–',
      tDyn(`sim.ra.state.${x.state}`),
      x.childIn ? `0x${x.childIn} / 0x${x.childOut}` : '–',
      `${x.packetsOut} / ${x.packetsIn}`,
    ]);
    return {
      title: t('sim.ra.title'),
      note: this.ra.enabled
        ? t('sim.ra.note', { pool: normNet(c.pool), nets: normNet(c.nets), gw: this.ra.gatewayId() })
        : t('sim.ra.incomplete'),
      head: [t('sim.ra.colUser'), t('sim.ra.colPublic'), t('sim.ra.colIp'), t('sim.vpn.colState'), 'ESP SPI (ein / aus)', t('sim.vpn.colPackets')],
      rows,
    };
  }

  /** Firewall-Regeln mit Trefferzähler */
  private firewallStatus(): StatusTable[] {
    const fw = this.cfg.firewall;
    if (!fw?.enabled) return [];
    const hits = (i: number) => String(this.fwHits.get(i) ?? 0);
    return [
      {
        title: t('sim.router.fwTitle'),
        head: ['#', t('sim.router.colRule'), t('sim.router.colHits')],
        rows: [
          ...fw.rules.map((r, i) => [String(i + 1), describeRule(r), hits(i)]),
          ...(fw.stateful ? [['–', t('sim.router.statefulRow'), hits(-2)]] : []),
          ['–', t('sim.router.otherwise', { action: fw.defaultAction === 'allow' ? t('sim.common.allow') : t('sim.common.deny') }), hits(-1)],
        ],
      },
    ];
  }

  status(): StatusTable[] {
    const ports = this.cfg.ports;
    const rows: string[][] = [];
    ports.forEach((p, i) => {
      if (this.portConfigured(i)) rows.push(['C', `${networkAddress(p.ip, p.mask)}/${prefixLength(p.mask)}`, t('sim.common.direct'), p.name]);
    });
    // Nur die eingetragenen statischen Routen – die per RIP gelernten folgen unten als „R“
    for (const r of this.cfg.routes ?? []) {
      if (!isValidIp(r.network) || !isValidMask(r.mask) || !isValidIp(r.nextHop)) continue;
      const p = this.connectedPort(r.nextHop);
      // 0.0.0.0/0 als statische Route ist eine Default-Route (wie „ip route 0.0.0.0 0.0.0.0 …“ bei Cisco)
      rows.push([prefixLength(r.mask) === 0 ? 'S*' : 'S', `${r.network}/${prefixLength(r.mask)}`, r.nextHop, p !== null ? ports[p].name : t('sim.router.nhUnreachable')]);
    }
    for (const r of this.ripTable.values()) {
      rows.push([r.mask === DEFAULT_NET ? 'R*' : 'R', `${r.network}/${prefixLength(r.mask)}`, `${r.nextHop} (${t('sim.rip.hops', { n: r.metric })})`, ports[r.port]?.name ?? '?']);
    }
    if (isValidIp(this.cfg.gateway)) {
      const p = this.connectedPort(this.cfg.gateway);
      rows.push(['S*', '0.0.0.0/0', this.cfg.gateway, p !== null ? ports[p].name : t('sim.router.nhUnreachable')]);
    }
    const tables: StatusTable[] = [
      { title: t('sim.router.routingTable'), head: [t('sim.common.type'), t('sim.common.network'), 'Next Hop', t('sim.common.iface')], rows },
    ];
    if (this.ripEnabled) {
      tables.push({
        title: t('sim.rip.neighbors'),
        head: [t('sim.rip.neighbor'), t('sim.common.iface')],
        rows: [...this.ripNeighbors].map(([ip, port]) => [ip, port]),
      });
    }
    if (this.cfg.nat) tables.push(...this.natStatus());
    if (this.cfg.vpn?.enabled) tables.push(this.vpnStatus());
    if (this.cfg.remoteAccess?.enabled) tables.push(this.raStatus());
    if (this.v6) {
      const rows6: string[][] = [];
      ports.forEach((p, i) => {
        const g = this.global6(i);
        if (g) rows6.push(['C', `${network6(g, this.prefixLen6(i))}/${this.prefixLen6(i)}`, t('sim.common.direct'), p.name]);
      });
      for (const r of this.routes6()) {
        if (!isValidIp6(r.prefix) || !isValidIp6(r.nextHop)) continue;
        rows6.push([r.len === 0 ? 'S*' : 'S', `${norm6(r.prefix)}/${r.len}`, norm6(r.nextHop), '']);
      }
      tables.push({ title: t('sim.router.routing6'), head: [t('sim.common.type'), t('sim.common.prefix'), 'Next Hop', t('sim.common.iface')], rows: rows6 });
      tables.push({
        title: t('sim.router.addr6'),
        head: [t('sim.common.iface'), 'Link-Local', 'Global', 'RA'],
        rows: ports.map((p, i) => [p.name, this.linkLocalOf(i), this.global6(i) ? `${this.global6(i)}/${this.prefixLen6(i)}` : '–', p.ra ? t('sim.common.on') : t('sim.common.off')]),
      });
    }
    const relays = ports.filter((p) => p.relay);
    if (relays.length) {
      tables.push({
        title: t('sim.router.relayTable'),
        head: [t('sim.common.iface'), t('sim.common.dnsServer')],
        rows: relays.map((p) => [p.name, p.helper || t('sim.router.noServerIp')]),
      });
    }
    if (this.cfg.dhcpPool?.enabled) {
      tables.push({ title: t('sim.common.dhcpLeases'), head: [t('sim.common.mac'), t('sim.common.ip'), t('sim.common.leaseExpires')], rows: this.dhcpServer.rows() });
    }
    if (this.v6 && this.cfg.dhcp6Pool?.enabled) {
      tables.push({ title: t('sim.common.dhcp6Leases'), head: [t('sim.common.clientMac'), t('sim.common.ip6')], rows: [...this.dhcp6Server.leases] });
    }
    return [...tables, ...this.firewallStatus(), ...super.status()];
  }
}

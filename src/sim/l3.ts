// Gemeinsame Schicht-3-Logik für alle Geräte mit IP-Adressen (Endgeräte, Server, Router, Internet):
// ARP, Routing-Entscheidung, Versand, lokale Zustellung, Echo-Antworten.
import { SimDevice, type StatusTable } from './device';
import type { ArpPacket, Frame, IcmpMessage, Ipv4Packet, TcpSegment, UdpDatagram } from '../net/packets';
import {
  BROADCAST_IP,
  BROADCAST_MAC,
  ZERO_MAC,
  isValidIp,
  isValidMask,
  prefixLength,
  sameSubnet,
} from '../net/addr';
import type { RouteConfig } from '../model/topology';

export const ARP_TIMEOUT = 20;

export interface RouteResult {
  port: number;
  nextHop: string;
}

interface PendingArp {
  port: number;
  packets: Ipv4Packet[];
  timer: number;
}

export abstract class L3Device extends SimDevice {
  readonly arp = new Map<string, { mac: string; port: number }>();
  private readonly pending = new Map<string, PendingArp>();
  private ephemeral = 49152;
  protected defaultTtl = 128;
  /** Fingerabdruck der eigenen Adressen, um echte Adressänderungen zu erkennen */
  private ifaceSig = this.addressSignature();

  reset(): void {
    this.clearCaches();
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

  /**
   * Nach einer Konfigurationsänderung aufrufen. Wie bei einem echten Betriebssystem wird der
   * ARP-Cache nur geleert, wenn sich die eigene IP-Adresse oder Maske geändert hat. Anschließend
   * wird die neue Adresse per Gratuitous ARP bekannt gegeben.
   */
  configUpdated(): void {
    const sig = this.addressSignature();
    if (sig === this.ifaceSig) return;
    this.ifaceSig = sig;
    this.clearCaches();
    this.announce();
  }

  /** Gratuitous ARP: "Ich bin <IP> mit <MAC>" an alle im Netz. */
  announce(): void {
    this.cfg.ports.forEach((p, i) => {
      if (!this.portConfigured(i) || !this.engine.peerOf(this.cfg.id, p.parent ?? i)) return;
      this.send(i, {
        src: p.mac,
        dst: BROADCAST_MAC,
        payload: { kind: 'ARP', op: 'request', senderMac: p.mac, senderIp: p.ip, targetMac: ZERO_MAC, targetIp: p.ip },
      });
    });
  }

  /** Pakete, die auf die ARP-Auflösung des nächsten Hops warten (für die Anzeige am Gerät). */
  waiting(): { packet: Ipv4Packet; port: number; nextHop: string }[] {
    const out: { packet: Ipv4Packet; port: number; nextHop: string }[] = [];
    for (const [nextHop, p] of this.pending) for (const packet of p.packets) out.push({ packet, port: p.port, nextHop });
    return out;
  }

  nextEphemeral(): number {
    const p = this.ephemeral;
    this.ephemeral = p >= 65000 ? 49152 : p + 1;
    return p;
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

  /** Routing-Entscheidung: direkt verbunden → statische Route (längster Präfix) → Default-Gateway. */
  route(dst: string): RouteResult | null {
    if (!isValidIp(dst)) return null;
    const direct = this.connectedPort(dst);
    if (direct !== null) return { port: direct, nextHop: dst };
    const routes = this.routes()
      .filter((r) => isValidIp(r.network) && isValidMask(r.mask) && isValidIp(r.nextHop))
      .sort((a, b) => prefixLength(b.mask) - prefixLength(a.mask));
    for (const r of routes) {
      if (sameSubnet(dst, r.network, r.mask)) {
        const p = this.connectedPort(r.nextHop);
        if (p !== null) return { port: p, nextHop: r.nextHop };
      }
    }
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
        this.drop(`getaggter Frame (VLAN ${frame.vlan}) – kein Subinterface für dieses VLAN`);
        return;
      }
      port = sub;
    }
    const me = this.cfg.ports[port];
    if (!me) return;
    if (frame.dst !== me.mac && frame.dst !== BROADCAST_MAC) {
      this.drop(`Ziel-MAC ${frame.dst} ist nicht meine`);
      return;
    }
    const p = frame.payload;
    if (p.kind === 'ARP') this.handleArp(p, port);
    else if (p.kind === 'IPv4') this.handleIp(p, port);
    else this.drop('STP-BPDUs sind nur für Switches');
  }

  protected handleArp(a: ArpPacket, port: number): void {
    const me = this.cfg.ports[port];
    if (me.ip && a.senderIp === me.ip && a.senderMac !== me.mac) {
      this.alert(`IP-Adressenkonflikt: ${a.senderIp} wird auch von ${a.senderMac} verwendet!`);
      return;
    }
    // Vorhandene Einträge werden durch jede ARP-Nachricht aktualisiert (z. B. Gratuitous ARP),
    // neue Einträge entstehen aber nur, wenn die Anfrage an uns gerichtet ist.
    const known = this.arp.has(a.senderIp);
    if (known) this.arp.set(a.senderIp, { mac: a.senderMac, port });
    if (a.senderIp === a.targetIp) {
      if (!known) this.drop('Gratuitous ARP – kein Eintrag für diese Adresse, ignoriert');
      return;
    }
    if (!me.ip || a.targetIp !== me.ip) {
      this.drop(a.op === 'request' ? `ARP-Anfrage gilt nicht mir (gesucht: ${a.targetIp})` : 'ARP-Antwort ist nicht für mich');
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
    this.drop(`Ziel-IP ${pkt.dst} ist nicht meine – Endgeräte leiten nicht weiter`);
  }

  /** Versendet ein IP-Paket (inkl. ARP-Auflösung des nächsten Hops). */
  sendIp(pkt: Ipv4Packet, outPort?: number): boolean {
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
        this.note(`ARP-Anfrage für ${nextHop} blieb unbeantwortet – ${q.packets.length} Paket(e) verworfen`);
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
    this.note(`Keine Route zu ${dst} – Paket verworfen`);
  }

  protected sendFrame(port: number, dstMac: string, pkt: Ipv4Packet): void {
    const me = this.cfg.ports[port];
    if (!me) return;
    if (!this.send(port, { src: me.mac, dst: dstMac, payload: pkt })) {
      this.note(`Port ${me.name} ist nicht verbunden – Paket verworfen`);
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
    } else {
      this.onTcp(pkt, pl, port);
    }
  }

  protected onIcmp(_pkt: Ipv4Packet, _msg: IcmpMessage, _port: number): void {}

  protected onUdp(_pkt: Ipv4Packet, udp: UdpDatagram, _port: number): void {
    this.drop(`kein Dienst auf UDP-Port ${udp.dstPort}`);
  }

  /** Standard: kein Dienst auf dem Port → Verbindung mit RST ablehnen. */
  protected onTcp(pkt: Ipv4Packet, seg: TcpSegment, _port: number): void {
    if (seg.flags.includes('RST')) return;
    this.sendIp({
      kind: 'IPv4',
      src: pkt.dst,
      dst: pkt.src,
      ttl: this.defaultTtl,
      payload: { kind: 'TCP', srcPort: seg.dstPort, dstPort: seg.srcPort, flags: ['RST', 'ACK'], seq: 0, ack: seg.seq + 1 },
    });
  }

  status(): StatusTable[] {
    return [
      {
        title: 'ARP-Tabelle',
        head: ['IP-Adresse', 'MAC-Adresse', 'Schnittstelle'],
        rows: [...this.arp].map(([ip, e]) => [ip, e.mac, this.cfg.ports[e.port]?.name ?? '?']),
      },
    ];
  }
}

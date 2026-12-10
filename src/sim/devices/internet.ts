// Internet-Wolke: Gateway des Providers mit öffentlichen "virtuellen" Servern (DNS und Webseiten) – IPv4 und IPv6.
import { L3Device } from '../l3';
import type { StatusTable } from '../device';
import type { Frame, IpPacket, Ipv4Packet, Ipv6Packet, TcpSegment, UdpDatagram } from '../../net/packets';
import type { DnsRecord } from '../../model/topology';
import { BROADCAST_IP } from '../../net/addr';
import { eq6, isLinkLocal, isMulticast6, isValidIp6, norm6 } from '../../net/ipv6';
import { escapeHtml, lookupRecord, replyDns, serveHttp } from '../services';
import type { RouteResult } from '../l3';

export const PUBLIC_DNS = '8.8.8.8';
/** Öffentlicher DNS-Server über IPv6 */
export const PUBLIC_DNS6 = '2001:db8:53::53';

export class InternetDevice extends L3Device {
  protected defaultTtl = 64;
  protected defaultHopLimit = 64;
  /**
   * Rückweg für IPv6: Der Provider routet die Kundennetze zum Kunden-Router zurück. Vereinfacht merkt sich
   * die Wolke, über welchen Nachbarn (MAC) eine Quelladresse hereinkam – kein NAT bei IPv6.
   */
  private readonly returnPath6 = new Map<string, { mac: string; port: number }>();

  reset(): void {
    super.reset();
    this.returnPath6.clear();
  }

  private records(): DnsRecord[] {
    return this.cfg.services?.dns.records ?? [];
  }

  isLocalIp(ip: string): boolean {
    return super.isLocalIp(ip) || ip === PUBLIC_DNS || this.records().some((r) => r.ip === ip);
  }

  isLocalIp6(ip: string): boolean {
    return super.isLocalIp6(ip) || eq6(ip, PUBLIC_DNS6) || this.records().some((r) => isValidIp6(r.ip) && eq6(r.ip, ip));
  }

  receive(frame: Frame, port: number): void {
    const p = frame.payload;
    if (this.v6 && p.kind === 'IPv6' && !isLinkLocal(p.src) && !isMulticast6(p.dst) && isValidIp6(p.src)) {
      this.returnPath6.set(norm6(p.src), { mac: frame.src, port });
    }
    super.receive(frame, port);
  }

  route6(dst: string): RouteResult | null {
    const r = super.route6(dst);
    if (r) return r;
    const back = this.returnPath6.get(norm6(dst));
    if (!back) return null;
    // Nächster Hop = der Kunden-Router; seine MAC ist bekannt → direkt dorthin
    this.nd.set(norm6(dst), back);
    return { port: back.port, nextHop: norm6(dst) };
  }

  protected handleIp(pkt: Ipv4Packet, port: number): void {
    if (pkt.dst !== BROADCAST_IP && !this.isLocalIp(pkt.dst)) {
      this.note(`Ziel ${pkt.dst} ist im Internet nicht erreichbar – Paket verworfen`);
      this.drop(`Ziel ${pkt.dst} gibt es im Internet nicht`);
      return;
    }
    super.handleIp(pkt, port);
  }

  protected handleIp6(pkt: Ipv6Packet, port: number): void {
    if (!this.isLocalIp6(pkt.dst)) {
      this.drop(isMulticast6(pkt.dst) ? `Multicast-Gruppe ${pkt.dst} nicht abonniert` : `Ziel ${pkt.dst} gibt es im Internet nicht`);
      return;
    }
    super.handleIp6(pkt, port);
  }

  protected noRoute(dst: string): void {
    if (isValidIp6(dst)) this.note(`Antwort an ${dst} nicht zustellbar – keine Route zurück zum Kundennetz`);
    else this.note(`Antwort an ${dst} nicht zustellbar: Private Adressen werden im Internet nicht geroutet (NAT am Router aktivieren?)`);
  }

  protected onUdp(pkt: IpPacket, udp: UdpDatagram): void {
    const m = udp.payload;
    if (udp.dstPort === 53 && m.kind === 'DNS' && !m.response) replyDns(this, pkt, udp, m, lookupRecord(this.records(), m.name, m.qtype ?? 'A'));
    else this.drop(`kein Dienst auf UDP-Port ${udp.dstPort}`);
  }

  protected onTcp(pkt: IpPacket, seg: TcpSegment, port: number): void {
    const isDns = pkt.dst === PUBLIC_DNS || eq6(pkt.dst, PUBLIC_DNS6);
    if (seg.dstPort === 80 && !isDns) {
      serveHttp(this, pkt, seg, (host) => this.page(host, pkt.dst));
      return;
    }
    super.onTcp(pkt, seg, port);
  }

  private page(host: string, ip: string): string {
    const rec =
      this.records().find((r) => r.name.toLowerCase() === host.toLowerCase()) ??
      this.records().find((r) => r.ip === ip || (isValidIp6(r.ip) && eq6(r.ip, ip)));
    const name = escapeHtml(rec?.name ?? host);
    return `<!doctype html>
<html>
<body style="font-family: sans-serif">
  <h1>${name}</h1>
  <p>Diese Seite kommt aus dem simulierten Internet (Server ${escapeHtml(ip)}${isValidIp6(ip) ? ', über IPv6' : ''}).</p>
</body>
</html>`;
  }

  status(): StatusTable[] {
    return [
      {
        title: 'Öffentliche Server (DNS-Einträge)',
        head: ['Name', 'Typ', 'Adresse'],
        rows: [
          ['(DNS-Server)', 'A', PUBLIC_DNS],
          ...(this.v6 ? [['(DNS-Server)', 'AAAA', PUBLIC_DNS6]] : []),
          ...this.records()
            .filter((r) => this.v6 || !isValidIp6(r.ip))
            .map((r) => [r.name, isValidIp6(r.ip) ? 'AAAA' : 'A', r.ip]),
        ],
      },
      ...super.status(),
    ];
  }
}

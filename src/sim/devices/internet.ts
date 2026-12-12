// Internet-Wolke: Gateway des Providers mit öffentlichen "virtuellen" Servern (DNS und Webseiten) – IPv4 und IPv6.
import { L3Device } from '../l3';
import type { StatusTable } from '../device';
import type { Frame, IpPacket, Ipv4Packet, Ipv6Packet, TcpSegment, UdpDatagram } from '../../net/packets';
import type { DnsRecord } from '../../model/topology';
import { BROADCAST_IP, isPrivateIp, isValidIp, isValidMask, sameSubnet } from '../../net/addr';
import { eq6, isLinkLocal, isMulticast6, isValidIp6, norm6 } from '../../net/ipv6';
import { escapeHtml, lookupDns, replyDns, serveHttp } from '../services';
import type { RouteResult } from '../l3';
import { t } from '../../i18n';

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
  /**
   * Rückweg für öffentliche IPv4-Kundennetze (z. B. eine DMZ mit eigenen öffentlichen Adressen hinter dem
   * Kunden-Router): Der Provider routet sie zum Kunden zurück. Vereinfacht wie bei IPv6 – gemerkt wird,
   * über welchen Nachbarn eine öffentliche Quelladresse hereinkam. Private Adressen routet er nie.
   */
  private readonly returnPath4 = new Map<string, { mac: string; port: number }>();

  reset(): void {
    super.reset();
    this.returnPath6.clear();
    this.returnPath4.clear();
  }

  private records(): DnsRecord[] {
    return this.cfg.services?.dns.records ?? [];
  }

  isLocalIp(ip: string): boolean {
    return super.isLocalIp(ip) || ip === PUBLIC_DNS || (this.records().some((r) => r.ip === ip) && !this.onCustomerNet(ip));
  }

  /**
   * Liegt die Adresse im Netz des Provider-Anschlusses (z. B. die WAN-Adresse eines Kunden-Routers)?
   * Ein DNS-Eintrag dorthin (z. B. www.firma.example → WAN-Adresse mit Portweiterleitung) ist ein echtes Gerät,
   * kein virtueller Server der Wolke.
   */
  private onCustomerNet(ip: string): boolean {
    const p = this.cfg.ports[0];
    return !!p && isValidIp(p.ip) && isValidMask(p.mask) && sameSubnet(ip, p.ip, p.mask);
  }

  isLocalIp6(ip: string): boolean {
    return super.isLocalIp6(ip) || eq6(ip, PUBLIC_DNS6) || this.records().some((r) => isValidIp6(r.ip) && eq6(r.ip, ip));
  }

  receive(frame: Frame, port: number): void {
    const p = frame.payload;
    if (this.v6 && p.kind === 'IPv6' && !isLinkLocal(p.src) && !isMulticast6(p.dst) && isValidIp6(p.src)) {
      this.returnPath6.set(norm6(p.src), { mac: frame.src, port });
    }
    if (p.kind === 'IPv4' && isValidIp(p.src) && !isPrivateIp(p.src) && !this.onCustomerNet(p.src) && !this.isLocalIp(p.src)) {
      this.returnPath4.set(p.src, { mac: frame.src, port });
    }
    super.receive(frame, port);
  }

  route(dst: string): RouteResult | null {
    const r = super.route(dst);
    if (r) return r;
    const back = this.returnPath4.get(dst);
    if (!back) return null;
    // Nächster Hop = der Kunden-Router; seine MAC ist bekannt → direkt dorthin
    this.arp.set(dst, back);
    return { port: back.port, nextHop: dst };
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
      this.note(t('sim.internet.unreachableNote', { dst: pkt.dst }));
      this.drop(t('sim.internet.noSuchDst', { dst: pkt.dst }));
      return;
    }
    super.handleIp(pkt, port);
  }

  protected handleIp6(pkt: Ipv6Packet, port: number): void {
    if (!this.isLocalIp6(pkt.dst)) {
      this.drop(isMulticast6(pkt.dst) ? t('sim.internet.mcast', { dst: pkt.dst }) : t('sim.internet.noSuchDst', { dst: pkt.dst }));
      return;
    }
    super.handleIp6(pkt, port);
  }

  protected noRoute(dst: string): void {
    if (isValidIp6(dst)) this.note(t('sim.internet.noRouteBack', { dst }));
    else this.note(t('sim.internet.privateNotRouted', { dst }));
  }

  protected onUdp(pkt: IpPacket, udp: UdpDatagram): void {
    const m = udp.payload;
    if (udp.dstPort === 53 && m.kind === 'DNS' && !m.response) {
      const r = lookupDns(this.records(), m.name, m.qtype ?? 'A');
      replyDns(this, pkt, udp, m, r.answer, r.chain);
    }
    else this.drop(t('l3.noUdpService', { port: udp.dstPort }));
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
  <p>${escapeHtml(t('sim.internet.page', { ip, v6: isValidIp6(ip) ? t('sim.internet.viaV6') : '' }))}</p>
</body>
</html>`;
  }

  status(): StatusTable[] {
    return [
      {
        title: t('sim.internet.publicServers'),
        head: [t('sim.common.name'), t('sim.common.type'), t('sim.common.address')],
        rows: [
          [t('sim.common.dnsServerLabel'), 'A', PUBLIC_DNS],
          ...(this.v6 ? [[t('sim.common.dnsServerLabel'), 'AAAA', PUBLIC_DNS6]] : []),
          ...this.records()
            .filter((r) => this.v6 || !isValidIp6(r.ip))
            .map((r) => (r.cname ? [r.name, 'CNAME', r.cname] : [r.name, isValidIp6(r.ip) ? 'AAAA' : 'A', r.ip])),
        ],
      },
      ...super.status(),
    ];
  }
}
